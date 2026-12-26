// Vorlagen (seit 4.4.0 in der Datenbank): der ECHTE Abschnitt aus main.js laeuft
// in einer vm-Sandbox gegen db.js und eine verschluesselte Testdatenbank.
// Aufruf: npm run test:templates
const { app } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const db_ = require('../db');

app.whenReady().then(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-templates-'));
    let db;
    let exitCode = 0;
    try {
        db = await db_.initDatabase(path.join(tmp, 'test.sqlite'), crypto.randomBytes(32).toString('hex'));

        const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
        const start = main.indexOf('const TEMPLATE_MAX_BYTES');
        const end = main.indexOf('// Erlaubt es, den Datenordner nachträglich zu ändern');
        assert.ok(start > 0 && end > start, 'Vorlagen-Abschnitt in main.js gefunden');

        let elevated = true, writable = true, openResult = { canceled: true }, saveResult = { canceled: true }, dialogOptions;
        const handlers = {};
        const createUserError = message => Object.assign(new Error(message), { isUserError: true });
        const context = vm.createContext({
            fs, path, console, TextDecoder, Buffer, db, dbFunctions: db_, createUserError,
            ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
            dialog: {
                showOpenDialog: async (win, options) => { dialogOptions = options; return openResult; },
                showSaveDialog: async (win, options) => { dialogOptions = options; return saveResult; }
            },
            BrowserWindow: { getFocusedWindow: () => null },
            currentConfig: null,
            loadConfigReadOnly: () => ({ templatesDir: tmp }),
            requireElevatedSession: async () => { if (!elevated) throw createUserError('Admin Level erforderlich'); },
            requireWriteAccess: async () => { if (!writable) throw createUserError('Keine Schreibrechte'); },
            safeDbCall: async fn => { try { return { success: true, data: await fn() }; } catch (err) { return { success: false, error: err.message }; } }
        });
        vm.runInContext(main.slice(start, end), context);
        const call = async (name, arg) => handlers[`templates:${name}`]({}, arg);
        const names = async () => (await call('list')).data.map(t => t.name);

        // 1. Speichern, natuerlich sortierte Liste, Lesen
        for (const name of ['Vorlage 100', 'Vorlage 3', 'Vorlage 20']) {
            assert.equal((await call('save', { name, content: `Schritt von ${name}` })).success, true);
        }
        assert.deepEqual(await names(), ['Vorlage 3', 'Vorlage 20', 'Vorlage 100']);
        const first = (await call('list')).data[0];
        assert.equal((await call('read', first.id)).data.content, 'Schritt von Vorlage 3');
        assert.equal((await call('read', 999)).success, false);
        console.log('PASS: Speichern, Liste, Lesen');

        // 2. Vorhandener Name wird nur mit overwrite ersetzt, auch bei Umlauten
        await call('save', { name: 'Öl wechseln', content: 'alt' });
        const taken = await call('save', { name: ' öl wechseln ', content: 'neu' });
        assert.equal(taken.data.exists, true);
        assert.equal(taken.data.name, 'Öl wechseln');
        assert.equal((await call('read', taken.data.id)).data.content, 'alt');
        const replaced = await call('save', { name: 'öl wechseln', content: 'neu', overwrite: true });
        assert.equal(replaced.data.id, taken.data.id);
        assert.equal((await call('read', taken.data.id)).data.content, 'neu');
        assert.equal((await names()).length, 4);
        console.log('PASS: Ueberschreiben nur auf Nachfrage');

        // 3. Pruefungen und Rechte
        for (const bad of [{ name: '', content: 'x' }, { name: 'x'.repeat(101), content: 'x' }, { name: 'x', content: 'x'.repeat(2 * 1024 * 1024 + 1) }]) {
            assert.equal((await call('save', bad)).success, false);
        }
        writable = false;
        assert.equal((await call('save', { name: 'neu', content: 'x' })).success, false);
        assert.equal((await call('delete', first.id)).success, false);
        writable = true;
        elevated = false;
        for (const name of ['list', 'read', 'save', 'delete', 'pickFiles', 'export']) {
            assert.equal((await call(name, name === 'save' || name === 'export' ? { name: 'n', content: 'c' } : first.id)).success, false, name);
        }
        elevated = true;
        console.log('PASS: Ungueltiges und fehlende Rechte werden abgelehnt');

        // 4. Loeschen
        assert.equal((await call('delete', first.id)).data.deleted, true);
        assert.equal((await names()).includes('Vorlage 3'), false);
        console.log('PASS: Loeschen');

        // 5. Alte Dateien einlesen: Name ohne Endung, altes Windows-Format, Fehler einzeln
        const file = (name, data) => { const p = path.join(tmp, name); fs.writeFileSync(p, data); return p; };
        openResult = { canceled: false, filePaths: [
            file('Typ 1.5.txt', '\uFEFFPrüfen;Text'),
            // Windows-1252: Umlaut, Gedankenstrich und Euro
            file('Alt.csv', Buffer.from([0x50, 0x72, 0xfc, 0x66, 0x20, 0x96, 0x20, 0x80])),
            path.join(tmp, 'gibtsnicht.txt')
        ] };
        const picked = await call('pickFiles');
        assert.equal(dialogOptions.defaultPath, tmp);
        assert.deepEqual([...picked.data.files.map(f => f.name)], ['Typ 1.5', 'Alt']);
        assert.equal(picked.data.files[1].content, 'Prüf – €');
        assert.deepEqual([...picked.data.failed], ['gibtsnicht.txt']);
        openResult = { canceled: true };
        assert.equal((await call('pickFiles')).canceled, true);
        console.log('PASS: Dateien einlesen');

        // 6. Export
        const target = path.join(tmp, 'export.txt');
        saveResult = { canceled: false, filePath: target };
        assert.equal((await call('export', { name: '..\\a/b: c. ', content: 'X;;Offen;;' })).success, true);
        assert.equal(dialogOptions.defaultPath, '.._a_b_ c.txt');
        assert.equal(fs.readFileSync(target, 'utf8'), 'X;;Offen;;');
        saveResult = { canceled: true };
        assert.equal((await call('export', { name: 'x', content: 'y' })).canceled, true);
        console.log('PASS: Export');

        console.log('Alle Vorlagen-Tests bestanden.');
    } catch (err) {
        console.error('FAIL:', err && err.stack || err);
        exitCode = 1;
    } finally {
        if (db) db.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    app.exit(exitCode);
});
