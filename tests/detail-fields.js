// Textfelder der Detailansicht (seit 4.4.0): Regeln im Hauptprozess gegen eine
// echte Datenbank und die Oberflaeche mit Ersatz-API.
// Aufruf: npm run test:detail-fields
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const db_ = require('../db');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'wm-detail-ui-')));

app.whenReady().then(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-detail-'));
    let db;
    let exitCode = 0;
    try {
        // ---------- Hauptprozess ----------
        db = await db_.initDatabase(path.join(tmp, 'test.sqlite'), crypto.randomBytes(32).toString('hex'));
        const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
        const start = main.indexOf('const DEFAULT_DETAIL_NAMES');
        const end = main.indexOf('// Entfernt Zeitangaben (Slave-Zeitsumme');
        assert.ok(start > 0 && end > start);
        let elevated = false, admin = true;
        const handlers = {};
        const createUserError = message => Object.assign(new Error(message), { isUserError: true });
        const context = vm.createContext({
            db, dbFunctions: db_, createUserError, console,
            ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
            sessionNewEntryIds: new Set(),
            requireWriteAccess: async () => {},
            requireElevatedSession: async () => { if (!elevated) throw createUserError('Admin Level'); },
            requireAdminSession: async () => { if (!admin) throw createUserError('Admin Level'); },
            hasElevatedSession: async () => elevated,
            assertNotRenamed: async () => {},
            validateEntryRole: role => role || null,
            safeDbCall: async fn => { try { return { success: true, data: await fn() }; } catch (err) { return { success: false, error: err.message }; } }
        });
        vm.runInContext(main.slice(start, end), context);
        const call = (name, arg) => handlers[`db:${name}`]({}, arg);

        const defaults = (await call('getDetailFields')).data;
        assert.equal(defaults.title.admin, true);
        assert.equal(defaults.text.admin, false);
        assert.equal(defaults.extra.enabled, false);

        await db_.upsertStammdaten(db, { barcode: '1', ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`feld${i + 1}`, ''])) });
        let entry = (await db_.importEntries(db, '1', [{ title: 'a', text: 'b' }])).entries[0];
        const update = async change => {
            const current = await db_.getEntryById(db, Number(entry.id));
            return call('updateEntry', { id: current.id, title: current.title, text: current.text, status: current.status, role: null, expectedUpdatedAt: current.updated_at, ...change });
        };
        assert.match((await update({ title: 'neu' })).error, /Titel \/ Kurzbeschreibung.*Admin Level/);
        assert.equal((await update({ extra_text: 'Zeile 1\nZeile 2' })).success, true);
        // Ohne extra_text (Statuswechsel, aelteres Programm) bleibt der Inhalt stehen
        assert.equal((await update({ text: 'c' })).success, true);
        assert.equal((await db_.getEntryById(db, Number(entry.id))).extra_text, 'Zeile 1\nZeile 2');

        admin = false;
        assert.equal((await call('updateDetailFields', {})).success, false);
        admin = true;
        await call('updateDetailFields', {
            title: { label: ' Aufgabe ', admin: false, required: false },
            text: { admin: true, required: false },
            extra: { enabled: true, label: 'Hinweise', admin: false, required: true }
        });
        assert.equal((await call('getDetailFields')).data.title.label, 'Aufgabe');
        assert.equal((await update({ title: 'neu' })).success, true);
        assert.match((await update({ text: 'd' })).error, /Zusatzfeld 2.*Admin Level/);
        assert.match((await update({ extra_text: ' ' })).error, /Hinweise.*Pflichtfeld/);
        elevated = true;
        assert.equal((await update({ text: 'd' })).success, true);
        console.log('PASS: Schutz, Pflichtfeld und Zusatzfeld im Hauptprozess');

        // Kopie, Export und Papierkorb behalten das Zusatzfeld
        const copy = await db_.addEntry(db, { barcode: '1', title: 'k', extra_text: 'mit', status: 'Offen' });
        assert.equal(copy.extra_text, 'mit');
        assert.ok((await db_.getAllDataForExport(db)).entries.some(e => e.extra_text === 'mit'));
        const { trashId } = await db_.deleteEntry(db, Number(copy.id), { deletedBy: 'test' });
        await db_.restoreTrash(db, trashId, { restoredBy: 'test' });
        assert.equal((await db_.getEntryById(db, Number(copy.id))).extra_text, 'mit');
        const fromTemplate = await db_.importEntries(db, '1', [{ title: 'v', extra_text: 'aus Vorlage' }]);
        assert.equal((await db_.getEntryById(db, Number(fromTemplate.entries[0].id))).extra_text, 'aus Vorlage');
        console.log('PASS: Kopie, Export und Papierkorb behalten das Zusatzfeld');

        // ---------- Oberflaeche ----------
        const win = new BrowserWindow({
            width: 1280, height: 900, show: false,
            webPreferences: { preload: path.join(__dirname, '..', 'tools', 'preview', 'stub-preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false }
        });
        const errors = [];
        win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(__dirname, '..', 'workflow-manager.html'));
        await new Promise(r => setTimeout(r, 1500));
        const r = await win.webContents.executeJavaScript(`(async () => {
            const $ = id => document.getElementById(id), wait = () => new Promise(r => setTimeout(r, 200)), o = {};
            const toasts = []; showToast = t => toasts.push(t);
            let settings = { title: { label: '', admin: true, required: false }, text: { label: '', admin: false, required: false }, extra: { label: '', admin: false, required: false, enabled: false } };
            let sent; const stub = window.electronAPI;
            const dbApi = new Proxy({}, { get: (t, p) => p === 'getDetailFields' ? async () => ({ success: true, data: settings })
                : p === 'updateDetailFields' ? async v => { settings = v; return { success: true }; }
                : p === 'updateEntry' ? async v => { sent = v; return { success: true, data: { conflict: false, entry: { ...v, updated_at: '2' } } }; } : stub.db[p] });
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'db' ? dbApi : stub[p] });
            hasWriteAccess = true; isAdminLevelActive = true;
            await loadDetailFields();
            o.vorher = $('edit_extra_box').classList.contains('hidden');
            // Einstellungen: aktivieren, umbenennen, zur Pflicht machen
            switchView('admin'); await wait();
            const q = s => document.querySelector('#detailFieldsList ' + s);
            q('[data-detail-enabled="extra"]').click(); q('[data-detail-required="extra"]').click();
            q('[data-detail-name="extra"]').value = 'Hinweise'; q('[data-detail-name="title"]').value = 'Aufgabe';
            refreshDirtyIndicators();
            o.orange = [q('[data-detail-name="extra"]').classList.contains('field-changed'), q('[data-detail-name="text"]').classList.contains('field-changed'), $('stammdatenFieldSettingsCard').classList.contains('settings-dirty')];
            await saveStammdatenFieldSettings(); await wait();
            o.gespeichert = [settings.extra.enabled, settings.extra.required, settings.extra.label, settings.title.label, settings.text.label, $('stammdatenFieldSettingsCard').classList.contains('settings-dirty')];
            o.anzeige = [$('edit_extra_box').classList.contains('hidden'), document.querySelector('#detailColumn [data-detail-label="extra"]').textContent, document.querySelector('#detailColumn [data-detail-label="title"]').textContent];
            o.reihenfolge = !!($('edit_extra').compareDocumentPosition($('edit_text')) & Node.DOCUMENT_POSITION_FOLLOWING);
            // Detailansicht: Pflichtfeld leer verhindert das Speichern
            switchView('main');
            currentBarcode = '1'; currentDataset = { barcode: '1', eintraege: [{ id: 5, title: 't', text: 'x', extra_text: '', status: 'Offen', updated_at: '1', role: null }] };
            $('currentEntryId').value = 5; $('edit_title').value = 't'; $('edit_text').value = 'x'; $('edit_extra').value = ''; renderStatusSelect('Offen');
            o.leer = [await saveCurrentEntry(), toasts.at(-1), !sent];
            $('edit_extra').value = 'Hinweis 1'; o.ungespeichert = hasUnsavedEntryChanges();
            await saveCurrentEntry(); o.gesendet = sent && sent.extra_text;
            // Auch im niedrigen Fenster bleibt der detaillierte Text benutzbar und ueberdeckt nichts
            $('noSelectionOverlay').classList.add('hidden'); $('stammdatenBody').closest('.hidden')?.classList.remove('hidden');
            $('edit_text').scrollIntoView(); await wait();
            o.hoehe = [$('edit_text').offsetHeight, $('edit_text').getBoundingClientRect().bottom <= $('edit_status').getBoundingClientRect().top];
            // Ohne Admin Level: nur geschuetzte Felder gesperrt
            isAdminLevelActive = false; applyTitleFieldLock(currentDataset.eintraege[0]);
            o.gesperrt = [$('edit_title').disabled, $('edit_extra').disabled, $('edit_text').disabled];
            return o;
        })()`);
        assert.equal(r.vorher, true);
        assert.deepEqual(r.orange, [true, false, true]);
        assert.deepEqual(r.gespeichert, [true, true, 'Hinweise', 'Aufgabe', '', false]);
        assert.deepEqual(r.anzeige, [false, 'Hinweise *', 'Aufgabe']);
        assert.equal(r.reihenfolge, true);
        assert.equal(r.leer[0], false);
        assert.match(r.leer[1], /Hinweise/);
        assert.equal(r.leer[2], true);
        assert.equal(r.ungespeichert, true);
        assert.equal(r.gesendet, 'Hinweis 1');
        assert.ok(r.hoehe[0] === 0 || (r.hoehe[0] >= 90 && r.hoehe[1]), `Textfeld zusammengedrueckt: ${r.hoehe}`);
        assert.deepEqual(r.gesperrt, [true, false, false]);
        assert.deepEqual(errors, []);
        console.log('PASS: Einstellungen und Detailansicht');
        console.log('Alle Tests zur Detailansicht bestanden.');
    } catch (err) {
        console.error('FAIL:', err && err.stack || err);
        exitCode = 1;
    } finally {
        if (db) db.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    app.exit(exitCode);
});
