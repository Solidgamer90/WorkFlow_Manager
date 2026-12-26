/**
 * Tests fuer den Vorlagen-Ordner (Arbeitsschritte-Import, seit 3.37.0).
 * Fuehrt den ECHTEN Abschnitt aus main.js in einer vm-Sandbox aus (wie
 * tests/admin-times.js) - ohne Electron, mit einem temporaeren Ordner.
 * Aufruf: npm run test:templates
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
const start = main.indexOf('const TEMPLATE_EXTENSIONS');
const end = main.indexOf('// Erlaubt es, den Datenordner nachträglich zu ändern');
assert.ok(start > 0 && end > start, 'Vorlagen-Abschnitt in main.js gefunden');
const section = main.slice(start, end);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-templates-'));
const templatesDir = path.join(tmp, 'vorlagen');
fs.mkdirSync(templatesDir);
fs.writeFileSync(path.join(templatesDir, 'Vorlage 100.txt'), '﻿Schritt 1;Text;Offen;30\nSchritt 2');
fs.writeFileSync(path.join(templatesDir, 'Vorlage 20.csv'), 'A;B');
fs.writeFileSync(path.join(templatesDir, 'Vorlage 3.TXT'), 'C');
fs.writeFileSync(path.join(templatesDir, 'notizen.docx'), 'kein Import');
fs.mkdirSync(path.join(templatesDir, 'unterordner.txt'));
fs.writeFileSync(path.join(tmp, 'geheim.txt'), 'ausserhalb');

let adminUnlocked = true;
let config = { templatesDir };
let dialogResult = { canceled: true, filePaths: [] };
const handlers = {};
const context = vm.createContext({
    fs, path, console, TextDecoder,
    ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
    dialog: { showOpenDialog: async () => dialogResult },
    BrowserWindow: { getFocusedWindow: () => null },
    currentConfig: null,
    loadConfigReadOnly: () => config,
    createUserError: (message) => Object.assign(new Error(message), { isUserError: true }),
    requireElevatedSession: async () => context.requireAdminSession(),
    requireAdminSession: async () => {
        if (!adminUnlocked) throw new Error('Für diese Aktion ist ein aktives Admin Level erforderlich.');
    },
    updateConfigAsAdmin: async (mutator) => {
        if (!adminUnlocked) return { success: false, error: 'Admin Level erforderlich' };
        const next = { ...config };
        mutator(next);
        config = next;
        return { success: true };
    }
});
vm.runInContext(section, context);

(async () => {
    try {
        // 1. Liste: nur .txt/.csv (Endung unabhaengig von Gross-/Kleinschreibung),
        //    keine Ordner, natuerlich sortiert (3 < 20 < 100).
        const list = await handlers['templates:list']();
        assert.equal(list.success, true);
        assert.deepEqual(list.data.templates.map(t => t.name), ['Vorlage 3.TXT', 'Vorlage 20.csv', 'Vorlage 100.txt']);
        console.log('PASS: Liste filtert und sortiert Vorlagen');

        // 2. Lesen per Dateiname liefert den Inhalt.
        const read = await handlers['templates:read']({}, 'Vorlage 100.txt');
        assert.equal(read.success, true);
        assert.ok(read.data.content.includes('Schritt 1;Text;Offen;30'));
        console.log('PASS: Vorlage wird gelesen');

        // 3. Keine Pfade ausserhalb des Ordners / keine unbekannten Dateien.
        for (const bad of ['../geheim.txt', path.join(tmp, 'geheim.txt'), 'notizen.docx', 'gibtsnicht.txt', 'unterordner.txt', '']) {
            const res = await handlers['templates:read']({}, bad);
            assert.equal(res.success, false, `abgelehnt: ${bad}`);
        }
        console.log('PASS: Pfade ausserhalb, fremde Endungen und Ordner werden abgelehnt');

        // 4. Ohne Admin Level: weder Liste noch Lesen noch Ordnerwahl.
        adminUnlocked = false;
        assert.equal((await handlers['templates:list']()).success, false);
        assert.equal((await handlers['templates:read']({}, 'Vorlage 100.txt')).success, false);
        assert.equal((await handlers['templates:chooseDir']()).success, false);
        assert.equal((await handlers['templates:clearDir']()).success, false);
        adminUnlocked = true;
        console.log('PASS: Ohne Admin Level kein Zugriff');

        // 5. Ordnerwahl speichert in der Konfiguration, Abbrechen aendert nichts.
        const other = path.join(tmp, 'andere');
        fs.mkdirSync(other);
        dialogResult = { canceled: true, filePaths: [] };
        assert.equal((await handlers['templates:chooseDir']()).canceled, true);
        assert.equal(config.templatesDir, templatesDir);
        dialogResult = { canceled: false, filePaths: [other] };
        const chosen = await handlers['templates:chooseDir']();
        assert.equal(chosen.success, true);
        assert.equal(config.templatesDir, other);
        assert.deepEqual((await handlers['templates:list']()).data.templates, []);
        console.log('PASS: Ordnerwahl wird gespeichert');

        // Speichern aus dem Vorlagen-Editor: Ort kommt aus dem Dialog
        const target = path.join(tmp, 'neu.txt');
        let suggested;
        context.dialog.showSaveDialog = async (win, options) => { suggested = options.defaultPath; return { canceled: false, filePath: target }; };
        context.Buffer = Buffer;
        assert.equal((await handlers['templates:save']({}, { name: '..\\a/b: c. ', content: 'X;;Offen;;' })).success, true);
        assert.equal(fs.readFileSync(target, 'utf8'), 'X;;Offen;;');
        assert.equal(path.dirname(suggested), other);
        assert.equal(path.basename(suggested), '.._a_b_ c.txt');
        context.dialog.showSaveDialog = async () => ({ canceled: true });
        assert.equal((await handlers['templates:save']({}, { name: 'x', content: 'y' })).canceled, true);
        adminUnlocked = false;
        assert.equal((await handlers['templates:save']({}, { name: 'x', content: 'y' })).success, false);
        adminUnlocked = true;
        console.log('PASS: Vorlage speichern');

        // Oeffnen fuer den Editor: Dialog startet im Vorlagen-Ordner, alte Windows-Umlaute bleiben
        fs.writeFileSync(target, Buffer.from('Prüfen;Öl', 'latin1'));
        context.dialog.showOpenDialog = async (win, options) => { suggested = options.defaultPath; return { canceled: false, filePaths: [target] }; };
        const opened = await handlers['templates:open']();
        assert.equal(suggested, other);
        assert.deepEqual({ ...opened.data }, { name: 'neu.txt', content: 'Prüfen;Öl' });
        context.dialog.showOpenDialog = async () => ({ canceled: true, filePaths: [] });
        assert.equal((await handlers['templates:open']()).canceled, true);
        adminUnlocked = false;
        assert.equal((await handlers['templates:open']()).success, false);
        adminUnlocked = true;
        // Der direkte Import liest solche Dateien genauso
        fs.writeFileSync(path.join(other, 'Alt.txt'), Buffer.from('Prüfen;Öl', 'latin1'));
        assert.equal((await handlers['templates:read']({}, 'Alt.txt')).data.content, 'Prüfen;Öl');
        // Windows-1252: Gedankenstrich, Euro und deutsche Anfuehrungszeichen (0x96, 0x80, 0x84, 0x93)
        fs.writeFileSync(path.join(other, 'Alt.txt'), Buffer.from([0x50, 0x72, 0xfc, 0x66, 0x20, 0x96, 0x20, 0x35, 0x20, 0x80, 0x20, 0x84, 0x61, 0x93]));
        assert.equal((await handlers['templates:read']({}, 'Alt.txt')).data.content, 'Prüf – 5 € „a“');
        fs.unlinkSync(path.join(other, 'Alt.txt'));
        console.log('PASS: Vorlage oeffnen');

        // 6. Ordner entfernen / nicht erreichbar.
        assert.equal((await handlers['templates:clearDir']()).success, true);
        const empty = await handlers['templates:list']();
        assert.equal(empty.success, true);
        assert.equal(empty.data.dir, '');
        config.templatesDir = path.join(tmp, 'weg');
        const missing = await handlers['templates:list']();
        assert.equal(missing.success, false);
        assert.match(missing.error, /nicht erreichbar/);
        console.log('PASS: Kein Ordner / nicht erreichbarer Ordner');

        console.log('Alle Vorlagen-Tests bestanden.');
    } finally {
        fs.rmSync(tmp, { recursive: true, force: true });
    }
})().catch(err => { console.error(err); process.exit(1); });
