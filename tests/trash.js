// Papierkorb und Barcode-Aenderung (trash.js ueber db.js) auf einer echten,
// verschluesselten Testdatenbank: loeschen, wiederherstellen, umbenennen.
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
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-trash-test-'));
    let db;
    let exitCode = 0;
    const key = crypto.randomBytes(32).toString('hex');
    try {
        db = await db_.initDatabase(path.join(dir, 'test.sqlite'), key);

        const count = (sql, ...args) => db.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).get(...args).n;
        const titles = async (barcode) => (await db_.getDataset(db, barcode)).eintraege.map(e => e.title);
        const create = async (barcode, rows, fields = {}) => {
            await db_.upsertStammdaten(db, { barcode, feld1: 'A-1', feld7: '', ...Object.fromEntries(
                ['feld2', 'feld3', 'feld4', 'feld5', 'feld6', 'feld8', 'feld9', 'feld10'].map(k => [k, ''])), ...fields });
            return (await db_.importEntries(db, barcode, rows.map(title => ({ title })))).entries.map(e => Number(e.id));
        };
        const restore = (id, extra = {}) => db_.restoreTrash(db, id, { restoredBy: 'test', ...extra });

        await test('Arbeitsschritt kommt mit Verlauf, Anhang und Position zurueck', async () => {
            const [, b] = await create('100', ['a', 'b', 'c']);
            await db_.addStatusHistory(db, { entryId: b, fieldName: 'Status', oldValue: 'Offen', newValue: 'Erledigt', status: 'Erledigt', initials: 'xy' });
            await db_.addAttachment(db, { entryId: b, originalName: 'f.txt', storedName: 'stored-b.txt', mimeType: 'text/plain', size: 1 });
            const { trashId } = await db_.deleteEntry(db, b, { deletedBy: 'test' });
            assert.deepEqual(await titles('100'), ['a', 'c']);
            assert.equal(count('attachments'), 0);
            assert.deepEqual([...await db_.getTrashStoredNames(db)], ['stored-b.txt']);
            await restore(trashId);
            assert.deepEqual(await titles('100'), ['a', 'b', 'c']);
            assert.equal(count('status_history WHERE entry_id = ?', b), 1);
            assert.equal(count('attachments WHERE entry_id = ?', b), 1);
            assert.equal(await db_.countTrash(db), 0);
        });

        await test('Position bleibt auch nach Umsortieren beim alten Vorgaenger', async () => {
            const [a, b, c] = await create('101', ['a', 'b', 'c']);
            const { trashId } = await db_.deleteEntry(db, b, { deletedBy: 'test' });
            await db_.reorderEntries(db, [c, a]);
            await restore(trashId);
            assert.deepEqual(await titles('101'), ['c', 'a', 'b']);
        });

        await test('Mehrere Schritte: Reihenfolge stimmt bei jeder Loesch- und Rueckhol-Folge', async () => {
            const perms = (a) => a.length < 2 ? [a] : a.flatMap((x, i) => perms(a.filter((_, j) => j !== i)).map(p => [x, ...p]));
            const all = ['a', 'b', 'c', 'd'];
            const deletions = [1, 2, 3].flatMap(k => [...new Set(perms(all).map(p => p.slice(0, k).join('')))]);
            let n = 0;
            for (const deleted of deletions) {
                for (const back of perms([...deleted])) {
                    const barcode = `P${++n}`;
                    const ids = await create(barcode, all);
                    const packages = {};
                    for (const t of deleted) packages[t] = (await db_.deleteEntry(db, ids[all.indexOf(t)], { deletedBy: 'test' })).trashId;
                    for (const t of back) await restore(packages[t]);
                    assert.deepEqual(await titles(barcode), all, `geloescht ${deleted}, zurueck ${back.join('')}`);
                }
            }
        });

        await test('Verworfene Neuanlage landet nicht im Papierkorb', async () => {
            const [a] = await create('102', ['a']);
            await db_.deleteEntry(db, a, { discard: true });
            assert.equal(await db_.countTrash(db), 0);
        });

        await test('Datensatz komplett wiederherstellen, frueher geloeschter Schritt folgt ihm', async () => {
            const [a] = await create('200', ['a', 'b']);
            await db_.addStammdatenHistory(db, { barcode: '200', changes: [{ fieldName: 'Feld 1', oldValue: '', newValue: 'A-1' }], initials: 'xy' });
            const step = (await db_.deleteEntry(db, a, { deletedBy: 'test' })).trashId;
            const whole = (await db_.deleteDataset(db, '200', 'test')).trashId;
            assert.equal(await db_.getDataset(db, '200'), null);
            await assert.rejects(async () => await restore(step), /zuerst den Datensatz/);
            assert.equal((await db_.findTrashedDatasets(db, '200')).length, 1);
            const result = await restore(whole);
            assert.equal(result.renamed, false);
            assert.deepEqual(await titles('200'), ['b']);
            assert.equal((await db_.getStammdatenHistory(db, '200')).length, 1);
            await restore(step);
            assert.deepEqual(await titles('200'), ['a', 'b']);
        });

        await test('Belegter Barcode wird zu _restored, dann _restored2', async () => {
            const [old] = await create('300', ['alt'], { feld7: '300' });
            await db_.setTimeEntry(db, { entryId: old, username: 'xy', minutes: 30 });
            const first = (await db_.deleteDataset(db, '300', 'test')).trashId;
            await create('300', ['neu'], { feld7: '300' });
            const result = await restore(first, { mirrorField: 'feld7' });
            assert.equal(result.barcode, '300_restored');
            assert.equal(result.renamed, true);
            assert.deepEqual(await titles('300_restored'), ['alt']);
            assert.deepEqual(await titles('300'), ['neu']);
            assert.equal((await db_.getDataset(db, '300_restored')).feld7, '300_restored');
            assert.equal(db.prepare('SELECT barcode_snapshot AS b FROM time_entries WHERE entry_id = ?').get(old).b, '300_restored');

            const second = (await db_.deleteDataset(db, '300', 'test')).trashId;
            await create('300', ['noch neuer']);
            assert.equal((await restore(second)).barcode, '300_restored2');
        });

        await test('Barcode aendern nimmt alles mit und sperrt vergebene Barcodes', async () => {
            const [a, b] = await create('400', ['a', 'b'], { feld7: '400' });
            await create('401', ['x']);
            await db_.setTimeEntry(db, { entryId: a, username: 'xy', minutes: 15 });
            await db_.addAttachment(db, { entryId: a, originalName: 'f', storedName: 'stored-a', mimeType: '', size: 1 });
            const step = (await db_.deleteEntry(db, b, { deletedBy: 'test' })).trashId;
            await assert.rejects(async () => await db_.renameBarcode(db, '400', '401'), /bereits vergeben/);
            await assert.rejects(async () => await db_.renameBarcode(db, '400', '400'), /identisch/);
            await db_.renameBarcode(db, '400', '402', { changedBy: 'test', mirrorField: 'feld7' });
            assert.equal(await db_.getDataset(db, '400'), null);
            assert.deepEqual(await titles('402'), ['a']);
            assert.equal((await db_.getDataset(db, '402')).feld7, '402');
            assert.equal(count('attachments WHERE entry_id = ?', a), 1);
            assert.equal(db.prepare('SELECT barcode_snapshot AS s FROM time_entries WHERE entry_id = ?').get(a).s, '402');
            const history = (await db_.getStammdatenHistory(db, '402'))[0];
            assert.deepEqual([history.field_name, history.old_value, history.new_value], ['Barcode', '400', '402']);
            await restore(step);
            assert.deepEqual(await titles('402'), ['a', 'b']);
            await assert.rejects(async () => await db_.addEntry(db, { barcode: '400', title: 'z' }), /gelöscht oder umbenannt/);
        });

        await test('Umbenennung laesst sich verfolgen, auch wenn der alte Barcode neu vergeben ist', async () => {
            await create('420', ['a']);
            const marker = (await db_.getDataset(db, '420')).rename_marker;
            assert.equal(await db_.followRename(db, '420', marker), null);
            await db_.renameBarcode(db, '420', '421');
            await db_.renameBarcode(db, '421', '422');
            await create('420', ['neu']);
            assert.equal((await db_.followRename(db, '420', marker)).barcode, '422');
            const fresh = (await db_.getDataset(db, '420')).rename_marker;
            assert.equal(await db_.followRename(db, '420', fresh), null);
        });

        await test('Umbenennen laesst Zeiten eines geloeschten Namensvetters stehen', async () => {
            const [old] = await create('410', ['alt']);
            await db_.setTimeEntry(db, { entryId: old, username: 'xy', minutes: 5 });
            await db_.deleteDataset(db, '410', 'test');
            await create('410', ['neu']);
            await db_.renameBarcode(db, '410', '411');
            assert.equal(db.prepare('SELECT barcode_snapshot AS s FROM time_entries WHERE entry_id = ?').get(old).s, '410');
        });

        await test('Das gilt auch, wenn der Namensvetter endgueltig geloescht ist', async () => {
            const [step, old] = await create('412', ['einzeln', 'alt']);
            for (const entryId of [step, old]) await db_.setTimeEntry(db, { entryId, username: 'xy', minutes: 5 });
            await db_.deleteEntry(db, step, { deletedBy: 'test' });
            await db_.purgeTrash(db, (await db_.deleteDataset(db, '412', 'test')).trashId);
            const [own] = await create('412', ['neu']);
            await db_.setTimeEntry(db, { entryId: own, username: 'xy', minutes: 5 });
            await db_.purgeTrash(db, (await db_.deleteEntry(db, own, { deletedBy: 'test' })).trashId);
            await db_.renameBarcode(db, '412', '413');
            const snapshot = (id) => db.prepare('SELECT barcode_snapshot AS s FROM time_entries WHERE entry_id = ?').get(id).s;
            assert.deepEqual([step, old, own].map(snapshot), ['412', '412', '413']);
        });

        await test('Ersetzter Arbeitsplan laesst sich tauschen', async () => {
            await create('500', ['a', 'b']);
            await db_.replaceEntriesWithImport(db, '500', await db_.getDataset(db, '500'), [{ title: 'n' }], 'test');
            assert.deepEqual(await titles('500'), ['n']);
            const plan = (await db_.listTrash(db))[0];
            assert.equal(plan.kind, 'plan');
            assert.equal(plan.entry_count, 2);
            await restore(plan.id);
            assert.deepEqual(await titles('500'), ['a', 'b']);
            assert.equal((await db_.listTrash(db))[0].entry_count, 1);
        });

        await test('Offener Slave unter erledigtem Master gibt einen Hinweis', async () => {
            const done = db.prepare("SELECT id FROM status_options WHERE name = 'Erledigt'").get().id;
            await db_.setMasterDoneStatus(db, done, true);
            await create('600', []);
            const rows = (await db_.importEntries(db, '600', [
                { title: 'm', role: 'master' }, { title: 's1', role: 'slave', status: 'Erledigt' }, { title: 's2', role: 'slave' }
            ])).entries;
            const { trashId } = await db_.deleteEntry(db, Number(rows[2].id), { deletedBy: 'test' });
            assert.equal((await db_.getDataset(db, '600')).eintraege[0].status, 'Erledigt');
            assert.match((await restore(trashId)).warning, /Slave ist noch offen/);
        });

        await test('Status umbenennen erreicht auch den Papierkorb', async () => {
            await create('700', []);
            const id = (await db_.importEntries(db, '700', [{ title: 'a', status: 'Offen' }])).entries[0].id;
            const { trashId } = await db_.deleteEntry(db, Number(id), { deletedBy: 'test' });
            const open = db.prepare("SELECT id FROM status_options WHERE name = 'Offen'").get().id;
            await db_.renameStatusOption(db, open, 'Neu');
            await restore(trashId);
            assert.equal((await db_.getDataset(db, '700')).eintraege[0].status, 'Neu');
        });

        await test('Inzwischen geloeschter Status gibt einen Hinweis', async () => {
            const statusId = Number(db.prepare("INSERT INTO status_options (name, color, icon, sort_order) VALUES ('Weg', '', '', 99)").run().lastInsertRowid);
            await create('710', []);
            const rows = (await db_.importEntries(db, '710', [{ title: 'a', status: 'Weg' }, { title: 'b', status: 'NEUANLAGE' }])).entries;
            const packages = [];
            for (const row of rows) packages.push((await db_.deleteEntry(db, Number(row.id), { deletedBy: 'test' })).trashId);
            await db_.deleteStatusOption(db, statusId);
            assert.match((await restore(packages[0])).warning, /gibt es nicht mehr: "Weg"/);
            assert.equal((await restore(packages[1])).warning, '');
            const { trashId } = await db_.deleteDataset(db, '710', 'test');
            assert.match((await restore(trashId)).warning, /"Weg"/);
        });

        await test('Endgueltig loeschen und Ablauf nach 30 Tagen geben die Anhaenge frei', async () => {
            const [a] = await create('800', ['a', 'b']);
            await db_.addAttachment(db, { entryId: a, originalName: 'f', storedName: 'stored-800', mimeType: '', size: 1 });
            await db_.deleteEntry(db, a, { deletedBy: 'test' });
            const whole = (await db_.deleteDataset(db, '800', 'test')).trashId;
            const before = await db_.countTrash(db);
            assert.deepEqual((await db_.purgeTrash(db, whole)).map(r => r.stored_name), ['stored-800']);
            assert.equal(await db_.countTrash(db), before - 2);

            assert.deepEqual(await db_.purgeExpiredTrash(db), []);
            db.prepare('UPDATE trash SET deleted_at = ?').run(new Date(Date.now() - 31 * 86400000).toISOString());
            await db_.purgeExpiredTrash(db);
            assert.equal(await db_.countTrash(db), 0);
        });

        await test('Programmstart loescht Abgelaufenes samt Anhangdatei, auch ohne Admin Level', async () => {
            const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
            const files = path.join(dir, 'attachments');
            fs.mkdirSync(files);
            const errors = [];
            const context = vm.createContext({ db, dbFunctions: db_, fs, path, dataDir: dir, ATTACHMENTS_DIR: files, console: { error: (...args) => errors.push(args) } });
            for (const name of ['getAttachmentStoredPath', 'unlinkAttachmentFiles', 'purgeExpiredTrashEntries', 'syncTrashClock', 'cleanupTrashAtStartup']) {
                vm.runInContext(main.match(new RegExp(`(async )?function ${name}\\([\\s\\S]*?\\n\\}`))[0], context);
            }
            assert.match(main, /closeStartupWindow\(\);[^}]*cleanupTrashAtStartup\(\)\.then\(runBackupCheck\);/);

            const ids = await create('900', ['alt', 'frisch', 'aktiv']);
            const names = ['alt.txt', 'frisch.txt', 'aktiv.txt'];
            for (let i = 0; i < 3; i++) {
                fs.writeFileSync(path.join(files, names[i]), 'x');
                await db_.addAttachment(db, { entryId: ids[i], originalName: names[i], storedName: names[i], mimeType: 'text/plain', size: 1 });
            }
            const packages = [];
            for (const id of ids.slice(0, 2)) packages.push((await db_.deleteEntry(db, id, { deletedBy: 'test' })).trashId);
            [31, 29].forEach((days, i) => db.prepare('UPDATE trash SET deleted_at = ? WHERE id = ?')
                .run(new Date(Date.now() - days * 86400000).toISOString(), packages[i]));

            await context.cleanupTrashAtStartup();
            for (let i = 0; i < 40 && fs.existsSync(path.join(files, 'alt.txt')); i++) await new Promise(r => setTimeout(r, 50));
            assert.deepEqual(fs.readdirSync(files).sort(), ['aktiv.txt', 'frisch.txt']);
            assert.deepEqual((await db_.listTrash(db)).map(row => row.id), [packages[1]]);
            assert.equal(errors.length, 0);

            context.db = null; // Datenbankfehler: wird nur protokolliert
            await context.cleanupTrashAtStartup();
            assert.equal(errors.length, 1);
        });

        await test('Falsche PC-Uhr loescht nichts, Loeschzeit kommt vom Dateiserver', async () => {
            const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
            const context = vm.createContext({ db, dbFunctions: db_, fs, path, dataDir: dir, ATTACHMENTS_DIR: dir, console });
            for (const name of ['getAttachmentStoredPath', 'unlinkAttachmentFiles', 'purgeExpiredTrashEntries', 'syncTrashClock', 'cleanupTrashAtStartup']) {
                vm.runInContext(main.match(new RegExp(`(async )?function ${name}\\([\\s\\S]*?\\n\\}`))[0], context);
            }
            const realNow = Date.now;
            const [a, b] = await create('910', ['a', 'b']);
            const first = (await db_.deleteEntry(db, a, { deletedBy: 'test' })).trashId;
            try {
                for (const days of [40, -40]) {
                    Date.now = () => realNow() + days * 86400000;
                    await context.cleanupTrashAtStartup();
                    const row = (await db_.listTrash(db)).find(r => r.id === first);
                    assert.ok(row, `Uhr ${days} Tage falsch: Paket wurde geloescht`);
                    assert.equal(row.days_left, 30);
                }
                // PC-Uhr 40 Tage zurueck: trotzdem die richtige Loeschzeit
                const second = (await db_.deleteEntry(db, b, { deletedBy: 'test' })).trashId;
                const stamp = Date.parse(db.prepare('SELECT deleted_at AS d FROM trash WHERE id = ?').get(second).d);
                assert.ok(Math.abs(stamp - realNow()) < 60000);
            } finally {
                Date.now = realNow;
                db_.setTrashServerTime(realNow());
            }
            assert.deepEqual(fs.readdirSync(dir).filter(n => n.startsWith('.clock-')), []);
        });

        await test('Gesperrte Datenbank haelt den Start nicht auf', async () => {
            const other = await db_.initDatabase(path.join(dir, 'test.sqlite'), key);
            try {
                db.prepare('UPDATE trash SET deleted_at = ?').run(new Date(Date.now() - 31 * 86400000).toISOString());
                const before = await db_.countTrash(db);
                const timeout = db.pragma('busy_timeout', { simple: true });
                other.exec('BEGIN IMMEDIATE');
                const started = Date.now();
                await assert.rejects(() => db_.purgeExpiredTrash(db, { quick: true }), /locked|busy/i);
                assert.ok(Date.now() - started < 2000, `${Date.now() - started} ms`);
                other.exec('COMMIT');
                assert.equal(db.pragma('busy_timeout', { simple: true }), timeout);
                assert.equal(await db_.countTrash(db), before);
                await db_.purgeExpiredTrash(db, { quick: true });
                assert.equal(await db_.countTrash(db), 0);
            } finally {
                other.close();
            }
        });

        console.log(`\n${passed} Tests bestanden.`);
    } catch (err) {
        console.error(err);
        exitCode = 1;
    } finally {
        try { db && db.close(); } catch (e) { /* egal */ }
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* egal */ }
        app.exit(exitCode);
    }
});
