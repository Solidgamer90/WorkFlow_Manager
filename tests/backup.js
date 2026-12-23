// Backup: Aufbewahrung nach Anzahl und redundanter Pfad - der echte Code aus
// main.js auf echten Ordnern und einer verschluesselten Testdatenbank.
const { app } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const db_ = require('../db');

let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS: ${name}`); };

app.whenReady().then(async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-backup-test-'));
    let db;
    let extraDbs = [];
    let exitCode = 0;
    try {
        const dataDir = path.join(root, 'daten');
        const attachments = path.join(dataDir, 'attachments');
        const second = path.join(root, 'zweit');
        fs.mkdirSync(attachments, { recursive: true });
        fs.mkdirSync(second);
        const key = crypto.randomBytes(32).toString('hex');
        db = await db_.initDatabase(path.join(dataDir, 'Workflow Manager.sqlite'), key);

        const config = { backupEnabled: true, backupIntervalDays: 1, backupRetentionDays: 14 };
        const handlers = {};
        let admin = true;
        let dialogResult = { canceled: true, filePaths: [] };
        const context = vm.createContext({
            fs, path, os, crypto, console, process, setTimeout, clearTimeout, setInterval, clearInterval, Date,
            dataDir, ATTACHMENTS_DIR: attachments, databaseKey: key, db, chatDb: null, usersDb: null, accountsDb: null,
            dbFunctions: db_, DEFAULT_CONFIG: { backupRetentionDays: 14, backupIntervalDays: 1 }, currentConfig: config,
            loadConfigReadOnly: () => config,
            ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } },
            dialog: { showOpenDialog: async () => dialogResult }, BrowserWindow: { fromWebContents: () => null },
            createUserError: (message) => new Error(message),
            requireAdminSession: async () => { if (!admin) throw new Error('Admin Level erforderlich'); },
            updateConfigAsAdmin: async (fn) => {
                if (!admin) return { success: false, error: 'Admin Level erforderlich' };
                fn(config);
                return { success: true };
            },
            safeDbCall: async (fn) => { try { return { success: true, data: await fn() }; } catch (e) { return { success: false, error: e.message }; } }
        });
        const source = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
        const start = source.indexOf('const BACKUP_CHECK_INTERVAL_MS');
        const end = source.indexOf('// Beim App-Start vom Hauptfenster abgefragt');
        assert.ok(start > 0 && end > start);
        vm.runInContext(source.slice(start, end), context);
        for (const channel of ['list', 'runNow', 'redundantStatus', 'setRedundantEnabled', 'chooseRedundantPath']) {
            const match = source.match(new RegExp(`ipcMain\\.handle\\('backup:${channel}'[\\s\\S]*?\\n\\}\\);`));
            assert.ok(match, `Handler backup:${channel} nicht gefunden`);
            vm.runInContext(match[0], context);
        }
        const run = (code) => vm.runInContext(code, context);

        const backups = path.join(dataDir, 'backups');
        const mirror = path.join(second, 'WorkflowManager-Backups');
        const days = (dir) => fs.existsSync(dir) ? fs.readdirSync(dir).filter(n => /^\d{4}-\d{2}-\d{2}$/.test(n)).sort() : [];
        const fake = (dir, day, complete = true) => {
            fs.mkdirSync(path.join(dir, day), { recursive: true });
            if (complete) fs.writeFileSync(path.join(dir, day, '.complete'), `${day}T10:00:00.000Z`);
        };
        const reset = () => { for (const dir of [backups, mirror]) fs.rmSync(dir, { recursive: true, force: true }); };
        const date = (i) => `2024-01-${String(i).padStart(2, '0')}`;

        await test('Jahre alte Backups bleiben, solange es nicht mehr als die Anzahl sind', async () => {
            reset();
            for (let i = 1; i <= 14; i++) fake(backups, date(i));
            fake(backups, '2023-12-01', false);
            await run('cleanupOldBackups()');
            assert.equal(days(backups).length, 15);
        });

        await test('Darueber hinaus faellt nur das Aelteste weg; anderes bleibt unberuehrt', async () => {
            fake(backups, date(20));
            fake(backups, date(21));
            fs.mkdirSync(path.join(backups, 'attachments'), { recursive: true });
            fs.mkdirSync(path.join(backups, 'encryption-migration-2023'), { recursive: true });
            await run('cleanupOldBackups()');
            assert.deepEqual(days(backups), [...Array.from({ length: 12 }, (_, i) => date(i + 3)), date(20), date(21)]);
            assert.ok(fs.existsSync(path.join(backups, 'attachments')));
            assert.ok(fs.existsSync(path.join(backups, 'encryption-migration-2023')));
        });

        await test('Unvollstaendige Ordner zaehlen nicht mit', async () => {
            reset();
            for (let i = 1; i <= 14; i++) fake(backups, date(i));
            fake(backups, date(15), false);
            fake(backups, date(16), false);
            await run('cleanupOldBackups()');
            assert.equal(days(backups).length, 16);
        });

        await test('Ohne redundanten Pfad wird nichts gespiegelt', async () => {
            reset();
            const result = await run('performBackupIfNeeded(true)');
            assert.equal(result.ran, true);
            assert.equal(result.redundant.status, 'off');
            assert.ok(!fs.existsSync(mirror));
        });

        await test('Ordnerauswahl: nur mit Admin, nicht im Datenordner', async () => {
            const choose = () => handlers['backup:chooseRedundantPath']({ sender: null });
            assert.equal((await choose()).canceled, true);
            dialogResult = { canceled: false, filePaths: [path.join(dataDir, 'backups')] };
            assert.match((await choose()).error, /außerhalb/);
            dialogResult = { canceled: false, filePaths: [dataDir] };
            assert.match((await choose()).error, /außerhalb/);
            dialogResult = { canceled: false, filePaths: [second] };
            admin = false;
            assert.equal((await choose()).success, false);
            assert.equal((await handlers['backup:setRedundantEnabled'](null, true)).success, false);
            assert.ok(!config.backupRedundantPath);
            admin = true;
            assert.equal((await choose()).success, true);
            assert.equal((await handlers['backup:setRedundantEnabled'](null, true)).success, true);
            assert.equal(config.backupRedundantPath, second);
        });

        await test('Vorhandenes Backup wird nachgeholt, samt Anhaengen und lesbarer Datenbank', async () => {
            assert.match((await handlers['backup:redundantStatus']()).data.warning, /noch nicht/);
            fs.writeFileSync(path.join(attachments, 'a.txt'), 'Anhang A');
            await run('syncAttachmentsArchive()');
            await run('runBackupCheck()');
            assert.equal(days(mirror).length, 1);
            const day = days(mirror)[0];
            assert.equal(fs.readFileSync(path.join(mirror, 'attachments', 'a.txt'), 'utf8'), 'Anhang A');
            assert.equal(db_.verifyEncryptedDatabase(path.join(mirror, day, 'Workflow Manager.sqlite'), key).success, true);
            assert.equal((await handlers['backup:redundantStatus']()).data.warning, '');
        });

        await test('Jetzt sichern aktualisiert auch die zweite Kopie', async () => {
            fs.writeFileSync(path.join(attachments, 'b.txt'), 'Anhang B');
            const result = await handlers['backup:runNow']();
            assert.equal(result.data.redundant.status, 'ok');
            const day = days(mirror)[0];
            assert.equal(fs.readFileSync(path.join(mirror, day, '.complete'), 'utf8'), fs.readFileSync(path.join(backups, day, '.complete'), 'utf8'));
            assert.ok(fs.existsSync(path.join(mirror, 'attachments', 'b.txt')));
            assert.deepEqual(fs.readdirSync(mirror).filter(n => n.startsWith('.')), []);
        });

        await test('Zweiter Pfad weg: Backup gelingt trotzdem und wird spaeter nachgeholt', async () => {
            config.backupRedundantPath = path.join(root, 'fehlt');
            const result = await run('performBackupIfNeeded(true)');
            assert.equal(result.ran, true);
            assert.equal(result.redundant.status, 'failed');
            assert.match(result.redundant.error, /nicht erreichbar/);
            assert.ok(!fs.existsSync(config.backupRedundantPath), 'fehlenden Ordner nicht selbst anlegen');
            assert.match((await handlers['backup:redundantStatus']()).data.warning, /nicht erreichbar/);
            config.backupRedundantPath = second;
            await run('runBackupCheck()');
            assert.equal((await handlers['backup:redundantStatus']()).data.warning, '');
        });

        await test('Anzahl gilt auch im zweiten Pfad, fremde Ordner daneben bleiben', async () => {
            for (let i = 1; i <= 20; i++) fake(mirror, date(i));
            fake(second, '2020-01-01');
            await run('cleanupOldBackups()');
            assert.equal(days(mirror).length, 14);
            assert.deepEqual(days(second), ['2020-01-01']);
        });

        const chatDb = db_.initChatDatabase(path.join(dataDir,'Chat.sqlite'), key);
        const usersDb = db_.initUsersDatabase(path.join(dataDir,'USERS.sqlite'), key);
        const accountsDb = db_.initAccountsDatabase(path.join(dataDir,'accounts.sqlite'));
        extraDbs = [await chatDb, await usersDb, await accountsDb];
        Object.assign(context, { chatDb: extraDbs[0], usersDb: extraDbs[1], accountsDb: extraDbs[2] });
        reset();
        const list = async()=>{const r=await handlers['backup:list']();assert.ok(r.success,r.error);return r.data;};
        const mark = d=>fs.readFileSync(path.join(d,'.complete'),'utf8');
        const today = run('todayDateString()');
        config.backupRedundantEnabled=true; config.backupRedundantPath=second;
        db.exec("CREATE TABLE pruefung(x TEXT); INSERT INTO pruefung VALUES('vorher')");
        fs.writeFileSync(path.join(attachments,'plan.pdf'),'PDF');

        await test('Alle vier Datenbanken in beiden Pfaden, Dateien identisch', async()=>{
            const r=await run('performBackupIfNeeded(true)'); assert.equal(r.redundant.status,'ok',r.redundant.error);
            const names=['.complete','Chat.sqlite','USERS.sqlite','Workflow Manager.sqlite','accounts.sqlite'];
            for(const d of [backups,mirror]) assert.deepEqual(fs.readdirSync(path.join(d,today)).sort(),names);
            for(const n of names) assert.ok(fs.readFileSync(path.join(backups,today,n)).equals(fs.readFileSync(path.join(mirror,today,n))),n);
        });
        await test('Wiederherstellung aus dem zweiten Pfad liefert den Stand der Sicherung', async()=>{
            db.exec("UPDATE pruefung SET x='nachher'");
            const rest=path.join(root,'restore'); fs.mkdirSync(rest);
            for(const n of ['Workflow Manager.sqlite','Chat.sqlite','USERS.sqlite','accounts.sqlite']) fs.copyFileSync(path.join(mirror,today,n),path.join(rest,n));
            const r=await db_.initDatabase(path.join(rest,'Workflow Manager.sqlite'),key);
            try{assert.equal(r.prepare('SELECT x FROM pruefung').get().x,'vorher');}finally{r.close();}
            for(const [f,n] of [['initChatDatabase','Chat.sqlite'],['initUsersDatabase','USERS.sqlite']]) (await db_[f](path.join(rest,n),key)).close();
            (await db_.initAccountsDatabase(path.join(rest,'accounts.sqlite'))).close();
        });
        await test('Liste: beide Haken; aeltere Kopie, fehlender Pfad = nicht gesichert; aus = keine Spalte', async()=>{
            let l=await list(); assert.equal(l.length,1); assert.equal(l[0].complete,true); assert.equal(l[0].redundantComplete,true); assert.ok(l[0].sizeBytes>0&&l[0].completedAt);
            const m=path.join(mirror,today,'.complete'), old=mark(path.join(mirror,today));
            fs.writeFileSync(m,'2020-01-01T00:00:00.000Z'); assert.equal((await list())[0].redundantComplete,false); fs.writeFileSync(m,old);
            config.backupRedundantPath=path.join(root,'fehlt'); assert.equal((await list())[0].redundantComplete,false); config.backupRedundantPath=second;
            config.backupRedundantEnabled=false; assert.ok(!('redundantComplete' in (await list())[0])); config.backupRedundantEnabled=true;
        });
        await test('Liste nur mit Admin', async()=>{admin=false; const r=await handlers['backup:list'](); const n=await handlers['backup:runNow'](); admin=true; assert.equal(r.success,false);assert.equal(n.success,false);});
        await test('Zwei gleichzeitige Sicherungen: eine laeuft, eine wird abgewiesen', async()=>{
            const r=await Promise.all([run('performBackupIfNeeded(true)'),run('performBackupIfNeeded(true)')]);
            assert.deepEqual(r.map(x=>x.ran).sort(),[false,true]); assert.equal(mark(path.join(mirror,today)),mark(path.join(backups,today)));
        });
        const lock=path.join(mirror,'.lock-'+today);
        await test('Frische fremde Sperre im zweiten Pfad: Meldung, alte Kopie bleibt; danach nachgeholt', async()=>{
            const before=mark(path.join(mirror,today)); fs.writeFileSync(lock,'1');
            const r=await run('performBackupIfNeeded(true)'); assert.equal(r.redundant.status,'busy'); assert.ok(fs.existsSync(lock)); assert.equal(mark(path.join(mirror,today)),before);
            fs.unlinkSync(lock); await run('runBackupCheck()'); assert.equal((await list())[0].redundantComplete,true);
        });
        await test('Verwaiste Sperre (>30 Min) wird uebernommen', async()=>{
            fs.writeFileSync(lock,'1'); const t=new Date(Date.now()-31*60000); fs.utimesSync(lock,t,t);
            assert.equal((await run('performBackupIfNeeded(true)')).redundant.status,'ok'); assert.ok(!fs.existsSync(lock));
        });
        await test('Abgebrochene Kopie von heute wird ersetzt', async()=>{
            const t=path.join(mirror,'.tmp-'+today); fs.mkdirSync(t); fs.writeFileSync(path.join(t,'halb.sqlite'),'x');
            fs.rmSync(path.join(mirror,today),{recursive:true}); await run('runBackupCheck()');
            assert.ok(!fs.existsSync(t)); assert.ok(!fs.existsSync(path.join(mirror,today,'halb.sqlite'))); assert.equal((await list())[0].redundantComplete,true);
        });
        await test('Halber Anhang im zweiten Pfad wird repariert', async()=>{
            fs.writeFileSync(path.join(mirror,'attachments','plan.pdf'),'P'); await run('performBackupIfNeeded(true)');
            assert.equal(fs.readFileSync(path.join(mirror,'attachments','plan.pdf'),'utf8'),'PDF');
        });
        await test('Kopierfehler beim Spiegeln: Fehler gemeldet, alte Kopie bleibt', async()=>{
            const before=mark(path.join(mirror,today)), cp=fs.promises.cp; fs.promises.cp=async()=>{throw new Error('ENOSPC')};
            let r; try{r=await run('performBackupIfNeeded(true)');}finally{fs.promises.cp=cp;}
            assert.equal(r.ran,true); assert.equal(r.redundant.status,'failed'); assert.equal(mark(path.join(mirror,today)),before); assert.ok(!fs.existsSync(lock));
            await run('runBackupCheck()'); assert.equal((await list())[0].redundantComplete,true);
        });
        await test('Automatik: Intervall, Aus-Schalter', async()=>{
            const m=mark(path.join(backups,today)); assert.equal((await run('performBackupIfNeeded()')).ran,false);
            fs.renameSync(path.join(backups,today),path.join(backups,'2024-05-01')); config.backupEnabled=false;
            assert.equal((await run('performBackupIfNeeded()')).ran,false); config.backupEnabled=true;
            const r=await run('performBackupIfNeeded()'); assert.equal(r.ran,true); assert.notEqual(mark(path.join(backups,today)),m);
        });
        await test('Reste abgebrochener Sicherungen frueherer Tage werden in beiden Pfaden aufgeraeumt', async () => {
            const old = new Date(Date.now() - 31 * 60000);
            for (const dir of [backups, mirror]) {
                for (const day of ['2024-03-01', '2024-03-02', '2024-03-03']) fs.mkdirSync(path.join(dir, `.tmp-${day}`));
                fs.writeFileSync(path.join(dir, '.lock-2024-03-02'), 'alt');
                fs.utimesSync(path.join(dir, '.lock-2024-03-02'), old, old);
                fs.writeFileSync(path.join(dir, '.lock-2024-03-03'), 'laeuft');
            }
            await run('runBackupCheck()');
            for (const dir of [backups, mirror]) {
                assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith('.')).sort(), ['.lock-2024-03-03', '.tmp-2024-03-03']);
            }
        });

        await test('Lange Kopie haelt ihre Sperre frisch und loescht keine fremde', async () => {
            const cp = fs.promises.cp;
            let tick;
            let cleared = false;
            context.setInterval = (fn) => { tick = fn; return 1; };
            context.clearInterval = () => { cleared = true; };
            fs.promises.cp = async (...args) => {
                const old = new Date(Date.now() - 31 * 60000);
                fs.utimesSync(lock, old, old);
                await tick();
                assert.ok(Date.now() - fs.statSync(lock).mtimeMs < 60000, 'Sperre nicht erneuert');
                fs.writeFileSync(lock, 'fremd');
                return cp(...args);
            };
            try {
                const result = await run(`mirrorBackupToRedundant('${today}')`);
                assert.equal(result.status, 'ok', result.error);
            } finally {
                fs.promises.cp = cp;
                Object.assign(context, { setInterval, clearInterval });
            }
            assert.ok(cleared);
            assert.equal(fs.readFileSync(lock, 'utf8'), 'fremd');
            fs.unlinkSync(lock);
        });

        console.log(`${passed} Tests bestanden`);
    } catch (err) {
        console.error('FAIL:', err);
        exitCode = 1;
    } finally {
        for (const d of [db, ...extraDbs]) if (d) d.close();
        fs.rmSync(root, { recursive: true, force: true });
        app.exit(exitCode);
    }
});
