// Test: Stammdaten-Felder umbenennen (Anzeigenamen, seit 3.46.0 mit feld1..feld10).
// Echte Datenbank, echte Funktionen aus main.js (per vm), echte Oberflaeche.
// Geprueft wird die ganze Kette: Admin Bereich speichert -> Datenbank ->
// Startseite, Admin-Formular, Tabellenkoepfe, Suche-Tooltip, Barcode-Auswahl,
// Verlauf, Live-Nachziehen bei anderen Sitzungen, Zeiten-Export (CSV),
// Ausdruck, Fehlermeldung "nur mit Admin Level", Zurueck auf Standardnamen und
// Pflichtfelder per Checkbox (Speichern, Import, Polling, Uebernahme alter DBs).
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const dbFunctions = require('../db');

const ROOT = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-field-labels-'));
app.setPath('userData', path.join(os.tmpdir(), 'wm-field-labels-test-userdata'));

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS: ${name}`); };

app.whenReady().then(async () => {
    let exitCode = 0;
    let db;
    let win;
    try {
        db = dbFunctions.initDatabase(path.join(tmpDir, 'test.sqlite'), 'e'.repeat(64));
        db.prepare('DELETE FROM entries').run();
        db.prepare('DELETE FROM datasets').run();
        db.prepare(`INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld6, feld7, feld8, feld9, feld10)
                    VALUES ('L1', 'a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10')`).run();
        db.prepare("INSERT INTO entries (barcode, title, text, status, sort_order, updated_at) VALUES ('L1', 'Schritt', '', 'Offen', 0, ?)")
            .run(new Date().toISOString());

        const settingsRows = () => db.prepare('SELECT * FROM stammdaten_field_settings ORDER BY field_key').all();

        // --- Datenbank-Seite fuer die Oberflaeche (ohne Anmeldung/Sitzung) ---
        ipcMain.handle('test:getStammdatenFieldSettings', async () => ({ success: true, data: await dbFunctions.getStammdatenFieldSettings(db) }));
        ipcMain.handle('test:updateStammdatenFieldSettings', async (e, s) => { await dbFunctions.updateStammdatenFieldSettings(db, s); return { success: true, data: null }; });
        ipcMain.handle('test:getAllDatasets', async () => ({ success: true, data: await dbFunctions.getAllDatasets(db) }));
        ipcMain.handle('test:getDataset', async (e, bc) => ({ success: true, data: await dbFunctions.getDataset(db, bc) }));
        ipcMain.handle('test:saveStammdaten', async (e, p) => { await dbFunctions.upsertStammdaten(db, p); return { success: true, data: null }; });
        ipcMain.handle('test:addStammdatenHistory', async (e, p) => { await dbFunctions.addStammdatenHistory(db, p); return { success: true, data: null }; });
        ipcMain.handle('test:getStammdatenHistory', async (e, bc) => ({ success: true, data: await dbFunctions.getStammdatenHistory(db, bc) }));

        win = new BrowserWindow({ width: 1400, height: 900, show: false,
            webPreferences: { preload: path.join(__dirname, 'field-labels-preload.js'), contextIsolation: false, sandbox: false } });
        const errors = [];
        win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(ROOT, 'workflow-manager.html'));
        await wait(2500);
        const page = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

        // Oberflaeche-Zustand: Admin mit Schreibrechten, Datensatz L1 geladen.
        await page(`
            window.__toasts = [];
            showToast = (m) => window.__toasts.push(m);
            hasWriteAccess = true; isAdminLevelActive = true;
            resolveIdentity = () => 'tst';
            await loadStammdatenFieldSettings();
            document.getElementById('barcodeInput').value = 'L1';
            await performLoadDataset('L1');
            await new Promise(r => setTimeout(r, 300));
            return true;`);

        // Ablesen aller Stellen, an denen ein Feldname erscheint.
        const read = () => page(`
            const t = (id) => document.getElementById(id).textContent;
            const keys = ['feld1','feld2','feld3','feld4','feld5','feld6','feld7','feld8','feld9','feld10'];
            await openAllDatasetsModal();
            const heads = [...document.querySelectorAll('#allDatasetsModal thead th:not(#allDatasetsSelectHeader)')].map(th => th.textContent.trim());
            const settingsRows = [...document.querySelectorAll('#stammdatenFieldSettingsList > div')].map(row => ({
                standard: row.querySelector('span.text-xs.text-gray-400').childNodes[0].textContent.trim(),
                input: row.querySelector('input[type=text]').value
            }));
            return {
                main: keys.map(k => t('label_' + k)),
                admin: keys.map(k => t('label_admin_' + k)),
                dataHeads: [...document.querySelectorAll('[data-field-label]')].map(e => e.textContent),
                allDatasetsHeads: heads.slice(0, 5),
                searchTip: document.getElementById('allDatasetsSearchInput').title,
                mirror: [...document.querySelectorAll('#admin_barcode_mirror_select option')].map(o => o.textContent),
                settingsList: settingsRows
            };`);

        // --- 1) Ausgangslage: neue Datenbank = "Feld 1" .. "Feld 10" ---
        let r = await read();
        assert.deepEqual(r.main, ['Feld 1', 'Feld 2', 'Feld 3', 'Feld 4', 'Feld 5', 'Feld 6', 'Feld 7', 'Feld 8', 'Feld 9', 'Feld 10']);
        assert.deepEqual(r.admin, r.main);
        assert.deepEqual(r.allDatasetsHeads, ['Kennung', 'Feld 1', 'Feld 3', 'Feld 4', 'Feld 7']);
        assert.ok(r.searchTip.startsWith('Durchsucht: Kennung, Feld 1, Feld 2,'), r.searchTip);
        assert.deepEqual(r.settingsList.map(x => x.input), r.main.map(x => x.replace(' *', '')));
        assert.ok(settingsRows().every(row => row.required === 0), 'neue Datenbank: keine Pflichtfelder');
        pass('Ausgangslage: neue Datenbank zeigt ueberall "Feld 1" bis "Feld 10"');

        // Weiter mit den frueheren Pflichtfeldern, wie in bestehenden Datenbanken
        db.prepare("UPDATE stammdaten_field_settings SET required = 1 WHERE field_key IN ('feld1','feld3','feld4','feld5','feld7')").run();
        await page('await loadStammdatenFieldSettings(); return true;');

        // --- 2) Admin Bereich: Namen eintragen und speichern ---
        await page(`
            const set = (key, value) => { document.querySelector('.stammdaten-field-label-input[data-field-key-label="' + key + '"]').value = value; };
            set('feld1', 'Auftrag'); set('feld4', 'Partner'); set('feld7', 'Nr.'); set('feld9', 'Ref');
            await saveStammdatenFieldSettings();
            return true;`);
        const rows = Object.fromEntries(settingsRows().map(x => [x.field_key, x.custom_label]));
        assert.deepEqual([rows.feld1, rows.feld4, rows.feld7, rows.feld9], ['Auftrag', 'Partner', 'Nr.', 'Ref']);
        assert.equal(rows.feld2, null, 'unbenannte Felder bleiben ohne Namen');
        assert.ok((await page('return window.__toasts;')).includes('Einstellungen gespeichert.'));
        pass('Speichern im Admin Bereich schreibt die Namen in die Datenbank');

        // --- 3) Sofort sichtbar, an allen Stellen ---
        r = await read();
        assert.deepEqual(r.main, ['Auftrag *', 'Feld 2', 'Feld 3 *', 'Partner *', 'Feld 5 *', 'Feld 6', 'Nr. *', 'Feld 8', 'Ref', 'Feld 10']);
        assert.deepEqual(r.admin, r.main, 'Admin-Formular wie Startseite');
        assert.deepEqual(r.allDatasetsHeads, ['Kennung', 'Auftrag', 'Feld 3', 'Partner', 'Nr.']);
        assert.ok(r.searchTip.includes('Auftrag') && r.searchTip.includes('Partner') && r.searchTip.includes('Nr.') && r.searchTip.includes('Ref'), r.searchTip);
        assert.ok(!r.searchTip.includes('Feld 1,') && !r.searchTip.includes('Feld 4'), r.searchTip);
        assert.ok(r.mirror.includes('Auftrag') && r.mirror.includes('Nr.') && !r.mirror.includes('Feld 1'), r.mirror.join('|'));
        assert.ok(r.dataHeads.includes('Ref') && r.dataHeads.includes('Auftrag') && r.dataHeads.includes('Nr.') && r.dataHeads.includes('Feld 6'), r.dataHeads.join('|'));
        // Die Liste im Admin Bereich zeigt den Standardnamen (klein) und den eigenen Namen im Feld.
        assert.deepEqual(r.settingsList[0], { standard: 'Feld 1', input: 'Auftrag' });
        assert.deepEqual(r.settingsList[1], { standard: 'Feld 2', input: 'Feld 2' });
        pass('Neue Namen sofort sichtbar: Startseite, Admin-Formular, Tabellenkoepfe, Suche, Barcode-Auswahl, Hinweise');

        // --- 4) Verlauf: Aenderung am Datensatz traegt den neuen Namen ---
        r = await page(`
            document.getElementById('field_feld4').value = 'Partner neu';
            await saveStammdaten();
            await openStammdatenHistoryModal();
            const text = document.getElementById('stammdatenHistoryModal').textContent.replace(/\\s+/g, ' ');
            return { text, toasts: window.__toasts.slice(-1) };`);
        const hist = db.prepare("SELECT field_name, old_value, new_value FROM stammdaten_history WHERE barcode = 'L1'").all();
        assert.deepEqual(hist, [{ field_name: 'Partner', old_value: 'a4', new_value: 'Partner neu' }]);
        const saved = db.prepare("SELECT feld1, feld2, feld3, feld4, feld5, feld6, feld7, feld8, feld9, feld10 FROM datasets WHERE barcode = 'L1'").get();
        assert.deepEqual(saved, { feld1: 'a1', feld2: 'a2', feld3: 'a3', feld4: 'Partner neu', feld5: 'a5', feld6: 'a6', feld7: 'a7', feld8: 'a8', feld9: 'a9', feld10: 'a10' },
            'Speichern auf der Startseite: alle anderen Felder unveraendert');
        assert.ok(r.text.includes('Partner') && r.text.includes('Partner neu'), r.text);
        pass('Speichern: nur das geaenderte Feld aendert sich, Verlauf nennt den neuen Feldnamen');
        await page(`closeStammdatenHistoryModal && closeStammdatenHistoryModal(); return true;`);

        // --- 4b) Admin Bereich: vorhandenen Barcode laden + Vorlage importieren ---
        // Alle Felder kommen ins Formular und wieder zurueck, nur feld6 bekommt
        // (gewollt) den Vorlagennamen.
        r = await page(`
            document.getElementById('admin_barcode').value = 'L1';
            await checkAdminBarcodeExists();
            const form = ['feld1','feld2','feld3','feld4','feld5','feld6','feld7','feld8','feld9','feld10'].map(k => document.getElementById('admin_' + k).value);
            startImportFromText('Neuer Schritt;Text;;10', 'Vorlage X');
            const pending = !!pendingImport;
            await finalizeImportWithSave({ ...pendingImport, continueMode: false });
            return { form, pending };`);
        assert.deepEqual(r.form, ['a1', 'a2', 'a3', 'Partner neu', 'a5', 'a6', 'a7', 'a8', 'a9', 'a10'], 'Admin-Formular mit allen Werten');
        assert.equal(r.pending, true);
        const afterImport = db.prepare("SELECT feld1, feld2, feld3, feld4, feld5, feld6, feld7, feld8, feld9, feld10 FROM datasets WHERE barcode = 'L1'").get();
        assert.deepEqual(afterImport, { feld1: 'a1', feld2: 'a2', feld3: 'a3', feld4: 'Partner neu', feld5: 'a5', feld6: 'Vorlage X', feld7: 'a7', feld8: 'a8', feld9: 'a9', feld10: 'a10' });
        pass('Admin Bereich: Barcode laden + Vorlage importieren behaelt alle Felder, nur feld6 = Vorlagenname');

        // --- 5) Andere laufende Sitzung: Aenderung kommt per Polling an ---
        db.prepare("UPDATE stammdaten_field_settings SET custom_label = 'Kennung' WHERE field_key = 'feld1'").run();
        r = await page(`
            await refreshStammdatenFieldSettingsLive();
            return { main: document.getElementById('label_feld1').textContent, admin: document.getElementById('label_admin_feld1').textContent,
                     head: [...document.querySelectorAll('[data-field-label="feld1"]')].map(e => e.textContent) };`);
        assert.deepEqual(r, { main: 'Kennung *', admin: 'Kennung *', head: ['Kennung'] });
        pass('Namensaenderung eines anderen Admins erscheint per Polling ohne Neustart');

        // --- 6) Backend: Zeiten-Export, Ausdruck, Fehlermeldung ---
        const state = { admin: false, unlocked: false };
        const context = vm.createContext({
            db, dbFunctions, ipcMain, console, fs, path, __dirname: ROOT,
            requireWriteAccess: async () => {},
            requireAdminSession: async () => { if (!state.admin) throw new Error('Admin Level erforderlich.'); },
            requireElevatedSession: async () => { if (!state.admin) throw new Error('Admin Level erforderlich.'); },
            hasElevatedSession: async () => state.unlocked,
            safeDbCall: async (fn) => { try { return { success: true, data: await fn() }; } catch (error) { return { success: false, error: error.message }; } },
            createUserError: (m) => new Error(m),
            get adminSessionUnlocked() { return state.unlocked; },
            escapeHtml: (v) => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
            STATUS_COLOR_HEX: { gray: { bg: '#eee', text: '#333', border: '#ccc' } }
        });
        const grab = (re) => vm.runInContext(main.match(re)[0], context);
        grab(/const DEFAULT_STAMMDATEN_FIELD_LABELS = \{[\s\S]*?\n\};/);
        grab(/async function loadStammdatenFieldLabels\(\) \{[\s\S]*?\n\}/);
        const labels = await vm.runInContext('loadStammdatenFieldLabels()', context);
        assert.deepEqual([labels.feld1, labels.feld4, labels.feld7, labels.feld9, labels.feld2], ['Kennung', 'Partner', 'Nr.', 'Ref', 'Feld 2']);
        pass('Backend laedt eigene Namen, sonst "Feld N"');

        grab(/function normalizeReportOptions\([\s\S]*?\n\}\n/);
        grab(/function filterEntriesByRole\([\s\S]*?\n\}\n/);
        grab(/const DEFAULT_REPORT_SETTINGS = [\s\S]*?\n\};/);
        grab(/function normalizeReportSettings\([\s\S]*?\n\}\n/);
        grab(/function buildReportFileName\([\s\S]*?\n\}\n/);
        grab(/function cssString\([\s\S]*?\n\}\n/);
        grab(/function buildReportHtml\([\s\S]*?\n\}\n/);
        const html = vm.runInContext(
            `buildReportHtml(${JSON.stringify({ barcode: 'L1', feld1: 'a1', feld2: 'a2', feld3: 'a3', feld4: 'a4', feld5: 'a5', feld6: 'a6', feld7: 'a7', feld8: 'a8', feld9: 'a9', feld10: 'a10', eintraege: [] })}, {}, null, '3.46.0', 'XY', ${JSON.stringify(labels)})`,
            context);
        ['Kennung', 'Feld 2', 'Partner', 'Nr.', 'Ref', 'Feld 10'].forEach(l => assert.ok(html.includes(`>${l}<`), `Ausdruck ohne "${l}"`));
        assert.ok(!html.includes('>Feld 1<') && !html.includes('>Feld 4<'), 'Ausdruck zeigt noch Standardnamen');
        pass('Ausdruck/Bericht zeigt die eigenen Feldnamen');

        grab(/async function assertNotRenamed\([\s\S]*?\n\}/);
        grab(/ipcMain\.handle\('db:saveStammdaten'[\s\S]*?\n\}\);/);
        const handlers = {};
        context.ipcMain = { handle: (ch, fn) => { handlers[ch] = fn; } };
        vm.runInContext(main.match(/ipcMain\.handle\('db:saveStammdaten'[\s\S]*?\n\}\);/)[0], context);
        db.prepare("UPDATE stammdaten_field_settings SET requires_admin = 1 WHERE field_key = 'feld4'").run();
        const payload = { barcode: 'L1', ...db.prepare("SELECT feld1, feld2, feld3, feld4, feld5, feld6, feld7, feld8, feld9, feld10 FROM datasets WHERE barcode = 'L1'").get(), feld4: 'verboten' };
        const denied = await handlers['db:saveStammdaten']({}, payload);
        assert.equal(denied.success, false);
        assert.equal(denied.error, 'Das Feld "Partner" darf nur mit aktivem Admin Level oder als Teamleitung geändert werden.');
        state.unlocked = true;
        assert.equal((await handlers['db:saveStammdaten']({}, payload)).success, true, 'mit Admin Level erlaubt');
        pass('Fehlermeldung "nur mit Admin Level" nennt den Anzeigenamen statt "feld4"');

        // --- 7) Zurueck auf Standardnamen: leere Eingabe ---
        r = await page(`
            await loadStammdatenFieldSettings();
            document.querySelectorAll('.stammdaten-field-label-input').forEach(i => { i.value = ''; });
            await saveStammdatenFieldSettings();
            const keys = ['feld1','feld4','feld7','feld9'];
            return { main: keys.map(k => document.getElementById('label_' + k).textContent),
                     heads: [...document.querySelectorAll('[data-field-label]')].map(e => e.textContent).filter((v, i, a) => a.indexOf(v) === i) };`);
        assert.deepEqual(r.main, ['Feld 1 *', 'Feld 4 *', 'Feld 7 *', 'Feld 9']);
        assert.ok(r.heads.every(h => /^Feld \d+$/.test(h)), r.heads.join('|'));
        assert.ok(settingsRows().every(x => x.custom_label === null));
        pass('Leere Eingabe: zurueck auf "Feld N" ueberall, Datenbank ohne Namen');

        // --- 7b) Pflichtfelder per Checkbox (seit 3.47.0) ---
        const requiredInDb = () => Object.fromEntries(settingsRows().map(x => [x.field_key, x.required]));
        r = await page(`
            const boxes = [...document.querySelectorAll('.stammdaten-field-required-checkbox')];
            return boxes.map(b => ({ key: b.dataset.fieldKeyRequired, checked: b.checked, disabled: b.disabled }));`);
        assert.deepEqual(r.filter(b => b.checked).map(b => b.key).sort(), ['feld1', 'feld3', 'feld4', 'feld5', 'feld7']);
        assert.deepEqual(r.filter(b => b.disabled), [], 'kein Feld ist gesperrt');
        pass('Pflichtfelder: neue Datenbank ohne, alle Felder abwaehlbar');

        r = await page(`
            const box = (key) => document.querySelector('.stammdaten-field-required-checkbox[data-field-key-required="' + key + '"]');
            box('feld3').checked = false; box('feld2').checked = true; box('feld9').checked = true;
            box('feld1').checked = false;
            await saveStammdatenFieldSettings();
            const keys = ['feld1','feld2','feld3','feld9'];
            return { main: keys.map(k => document.getElementById('label_' + k).textContent),
                     admin: keys.map(k => document.getElementById('label_admin_' + k).textContent) };`);
        assert.deepEqual(requiredInDb(), { feld1: 0, feld10: 0, feld2: 1, feld3: 0, feld4: 1, feld5: 1, feld6: 0, feld7: 1, feld8: 0, feld9: 1 });
        assert.deepEqual(r.main, ['Feld 1', 'Feld 2 *', 'Feld 3', 'Feld 9 *']);
        assert.deepEqual(r.admin, r.main);
        pass('Pflichtfelder umstellen: Datenbank und Sternchen an Startseite und Admin-Formular');

        // Startseite: leeres Pflichtfeld blockiert, leeres Nicht-Pflichtfeld nicht.
        r = await page(`
            await performLoadDataset('L1');
            await new Promise(res => setTimeout(res, 200));
            window.__toasts = [];
            document.getElementById('field_feld2').value = '';
            document.getElementById('field_feld9').value = '';
            await saveStammdaten();
            const blocked = window.__toasts.slice();
            window.__toasts = [];
            document.getElementById('field_feld2').value = 'b2';
            document.getElementById('field_feld9').value = 'b9';
            document.getElementById('field_feld3').value = '';
            await saveStammdaten();
            return { blocked, after: window.__toasts.slice() };`);
        assert.equal(r.blocked.length, 1);
        assert.ok(r.blocked[0].startsWith('Bitte alle Pflichtfelder') && r.blocked[0].endsWith(': Feld 2, Feld 9'), r.blocked[0]);
        const afterRequiredSave = db.prepare("SELECT feld2, feld3, feld9 FROM datasets WHERE barcode = 'L1'").get();
        assert.deepEqual(afterRequiredSave, { feld2: 'b2', feld3: '', feld9: 'b9' }, 'Feld 3 ist kein Pflichtfeld mehr und darf leer sein');
        pass('Startseite: Speichern nennt fehlende Pflichtfelder, Nicht-Pflichtfelder duerfen leer bleiben');

        // Admin Bereich: Vorlagen-Import erst frei, wenn alle Pflichtfelder gefuellt
        // sind; Feld 6 (Vorlagenname) zaehlt dort nie als fehlend.
        r = await page(`
            const box = (key) => document.querySelector('.stammdaten-field-required-checkbox[data-field-key-required="' + key + '"]');
            box('feld6').checked = true;
            await saveStammdatenFieldSettings();
            document.getElementById('admin_barcode').value = 'NEU1';
            ['feld1','feld2','feld3','feld4','feld5','feld6','feld7','feld8','feld9','feld10'].forEach(k => { document.getElementById('admin_' + k).value = ''; });
            const locked = () => document.getElementById('admin_import_section').classList.contains('pointer-events-none');
            const fill = (k, v) => { const el = document.getElementById('admin_' + k); el.value = v; el.dispatchEvent(new Event('input')); };
            ['feld1','feld2','feld4','feld5','feld7'].forEach(k => fill(k, 'x'));
            const lockedWithoutFeld9 = locked();
            fill('feld9', 'x');
            const lockedAfterFeld9 = locked();
            window.__toasts = [];
            pendingImport = null;
            startImportFromText('Schritt;Text;;5', 'Vorlage Y.txt');
            return { lockedWithoutFeld9, lockedAfterFeld9, pending: !!pendingImport, toasts: window.__toasts.slice() };`);
        assert.deepEqual(r, { lockedWithoutFeld9: true, lockedAfterFeld9: false, pending: true, toasts: [] });
        pass('Admin Bereich: Import erst mit allen Pflichtfeldern frei (auch Feld 9 nach Eingabe), Feld 6 kommt aus der Vorlage');

        // Backend: auch Feld 1 ist abwaehlbar; ein aelteres Programm ohne "required"
        // im Speicherauftrag aendert die Pflichtfelder nicht.
        await dbFunctions.updateStammdatenFieldSettings(db, [{ field_key: 'feld1', requires_admin: 1, custom_label: '', required: 0 }]);
        await dbFunctions.updateStammdatenFieldSettings(db, [{ field_key: 'feld2', requires_admin: 0, custom_label: 'Alt' }]);
        const req = requiredInDb();
        assert.equal(req.feld1, 0, 'Feld 1 ist abwaehlbar');
        assert.equal(req.feld2, 1, 'Speichern ohne required laesst den Wert stehen');
        db.prepare("UPDATE stammdaten_field_settings SET custom_label = NULL WHERE field_key = 'feld2'").run();
        pass('Backend: Feld 1 abwaehlbar, Speichern ohne Pflicht-Angabe (aelteres Programm) aendert nichts');

        // Andere Sitzung: Aenderung der Pflichtfelder kommt per Polling an.
        db.prepare("UPDATE stammdaten_field_settings SET required = 1 WHERE field_key = 'feld10'").run();
        r = await page(`
            await refreshStammdatenFieldSettingsLive();
            return [document.getElementById('label_feld10').textContent, document.getElementById('label_feld2').textContent];`);
        assert.deepEqual(r, ['Feld 10 *', 'Feld 2 *']);
        pass('Pflichtfeld-Aenderung eines anderen Admins erscheint per Polling ohne Neustart');

        // Bestehende Datenbank ohne Spalte "required": einmalig die bisherigen
        // Pflichtfelder uebernehmen, eigene Namen und Admin-Level bleiben.
        const oldPath = path.join(tmpDir, 'old.sqlite');
        let oldDb = dbFunctions.initDatabase(oldPath, 'f'.repeat(64));
        oldDb.prepare("UPDATE stammdaten_field_settings SET custom_label = 'Mein Name', requires_admin = 0 WHERE field_key = 'feld8'").run();
        oldDb.exec('ALTER TABLE stammdaten_field_settings DROP COLUMN required');
        oldDb.close();
        oldDb = dbFunctions.initDatabase(oldPath, 'f'.repeat(64));
        const oldRows = Object.fromEntries(oldDb.prepare('SELECT * FROM stammdaten_field_settings').all().map(x => [x.field_key, x]));
        assert.deepEqual(Object.keys(oldRows).filter(k => oldRows[k].required === 1).sort(), ['feld1', 'feld3', 'feld4', 'feld5', 'feld7']);
        assert.equal(oldRows.feld8.custom_label, 'Mein Name');
        assert.equal(oldRows.feld8.requires_admin, 0);
        oldDb.prepare("UPDATE stammdaten_field_settings SET required = 0 WHERE field_key = 'feld3'").run();
        oldDb.close();
        oldDb = dbFunctions.initDatabase(oldPath, 'f'.repeat(64));
        assert.equal(oldDb.prepare("SELECT required FROM stammdaten_field_settings WHERE field_key = 'feld3'").get().required, 0,
            'zweiter Start setzt die Standardwerte nicht erneut');
        oldDb.close();
        pass('Bestehende Datenbank: bisherige Pflichtfelder einmalig uebernommen, eigene Einstellungen bleiben');

        // Fuer die folgenden Pruefungen wieder der Standard.
        db.prepare('UPDATE stammdaten_field_settings SET required = 0').run();
        db.prepare("UPDATE stammdaten_field_settings SET required = 1 WHERE field_key IN ('feld1','feld3','feld4','feld5','feld7')").run();
        await page('await loadStammdatenFieldSettings(); return true;');

        // --- 8) Besondere Zeichen werden nicht als HTML gedeutet ---
        r = await page(`
            document.querySelector('.stammdaten-field-label-input[data-field-key-label="feld2"]').value = '<b>X</b> "Q" & Co';
            await saveStammdatenFieldSettings();
            await openAllDatasetsModal();
            return { label: document.getElementById('label_feld2').textContent,
                     listInput: document.querySelector('.stammdaten-field-label-input[data-field-key-label="feld2"]').value,
                     bold: document.querySelectorAll('#label_feld2 b, #stammdatenFieldSettingsList b').length };`);
        assert.deepEqual(r, { label: '<b>X</b> "Q" & Co', listInput: '<b>X</b> "Q" & Co', bold: 0 });
        pass('Sonderzeichen im Namen werden als Text angezeigt (kein HTML)');

        assert.deepEqual(errors, [], 'keine Konsolenfehler');
        console.log(`\n${passed} Pruefungen bestanden.`);
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    } finally {
        try { if (win) win.destroy(); } catch (e) { /* egal */ }
        try { if (db) db.close(); } catch (e) { /* egal */ }
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* egal */ }
        // app.exit statt app.quit: Electron ueberschreibt process.exitCode beim Beenden mit 0.
        app.exit(exitCode);
    }
});
