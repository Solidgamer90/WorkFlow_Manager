// Messwerte je Arbeitsschritt (seit 4.4.0): Datenbank und Regeln im Hauptprozess,
// Vorlagen-Editor, Dateiformat und Detailansicht mit Ersatz-API.
// Aufruf: npm run test:measurements
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const db_ = require('../db');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'wm-measure-ui-')));

app.whenReady().then(async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-measure-'));
    let db;
    let exitCode = 0;
    try {
        db = await db_.initDatabase(path.join(tmp, 'test.sqlite'), crypto.randomBytes(32).toString('hex'));
        const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
        const handlers = {};
        const createUserError = message => Object.assign(new Error(message), { isUserError: true });
        const context = vm.createContext({
            db, dbFunctions: db_, createUserError, console,
            ipcMain: { handle: (name, fn) => { handlers[name] = fn; } },
            sessionNewEntryIds: new Set(),
            requireWriteAccess: async () => {}, requireElevatedSession: async () => {}, requireAdminSession: async () => {},
            hasElevatedSession: async () => true, assertNotRenamed: async () => {}, validateEntryRole: role => role || null,
            safeDbCall: async fn => { try { return { success: true, data: await fn() }; } catch (err) { return { success: false, error: err.message }; } }
        });
        vm.runInContext(main.slice(main.indexOf('const DEFAULT_DETAIL_NAMES'), main.indexOf('// Entfernt Zeitangaben (Slave-Zeitsumme')), context);

        await db_.upsertStammdaten(db, { barcode: '1', ...Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`feld${i + 1}`, ''])) });
        const limits = { name: 'Druck', unit: 'bar', min: '5.5', max: '6,5' };
        const entry = (await db_.importEntries(db, '1', [{ title: 'a', measurements: [limits] }])).entries[0];
        assert.deepEqual(JSON.parse(entry.measurements), [{ name: 'Druck', unit: 'bar', min: '5,5', max: '6,5', value: '' }]);
        const update = async change => {
            const current = await db_.getEntryById(db, Number(entry.id));
            return handlers['db:updateEntry']({}, { id: current.id, title: current.title, text: current.text, status: current.status, role: null, expectedUpdatedAt: current.updated_at, ...change });
        };
        const stored = async () => JSON.parse((await db_.getEntryById(db, Number(entry.id))).measurements);
        const withValue = value => JSON.stringify([{ name: 'Druck', unit: 'bar', min: '5,5', max: '6,5', value }]);
        assert.equal((await update({ measurements: withValue('6.1') })).success, true);
        assert.equal((await stored())[0].value, '6,1');
        // Statuswechsel ohne Angabe laesst die Werte stehen
        assert.equal((await update({ status: 'Erledigt' })).success, true);
        assert.equal((await stored())[0].value, '6,1');
        assert.match((await update({ measurements: withValue('viel') })).error, /keine Zahl/);
        for (const bad of [withValue('6').replace('6,5', '99'), '', JSON.stringify([...await stored(), { name: 'neu' }])]) {
            assert.match((await update({ measurements: bad })).error, /nur über Vorlagen/);
        }
        assert.throws(() => db_.normalizeMeasurements(Array(7).fill(limits)), /Höchstens 6/);
        assert.ok((await db_.getAllDataForExport(db)).entries.some(e => e.measurements));
        const { trashId } = await db_.deleteEntry(db, Number(entry.id), { deletedBy: 'test' });
        await db_.restoreTrash(db, trashId, { restoredBy: 'test' });
        assert.equal((await stored())[0].value, '6,1');
        console.log('PASS: Speichern, Schutz der Vorgaben, Papierkorb');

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
            let saved, sent; const history = []; const stub = window.electronAPI;
            const templates = new Proxy({}, { get: (t, p) => p === 'save' ? async v => { saved = v; return { success: true, data: { id: 1 } }; } : stub.templates[p] });
            const dbApi = new Proxy({}, { get: (t, p) => p === 'updateEntry' ? async v => { sent = v; return { success: true, data: { conflict: false, entry: { ...v, updated_at: '2' } } }; }
                : p === 'addStatusHistory' ? async v => { history.push(v); return { success: true }; } : stub.db[p] });
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'templates' ? templates : (p === 'db' ? dbApi : stub[p]) });
            hasWriteAccess = true; onAdminLevelActivated(); openImportModal(); openTemplateEditor(); await wait();

            // Vorlagen-Editor
            const row = (i, values) => [...$('tpl_measure_list').children[i].querySelectorAll('input')].forEach((input, n) => { input.value = values[n]; });
            for (let i = 0; i < 8; i++) $('tpl_measure_add').click();
            o.zeilen = [$('tpl_measure_list').children.length, $('tpl_measure_add').classList.contains('hidden')];
            fillTemplateMeasures('');
            $('tpl_name').value = 'M'; $('tpl_title').value = 'Prüfen';
            $('tpl_measure_add').click(); row(0, ['', 'bar', '', '']); $('tpl_add_btn').click(); o.ohneName = toasts.at(-1);
            row(0, ['Druck', 'bar', '7', '6']); $('tpl_add_btn').click(); o.verdreht = toasts.at(-1);
            row(0, ['Druck', 'bar', '5.5', '6,5']); $('tpl_measure_add').click(); row(1, ['Temp; innen', '°C', '', '60']); $('tpl_measure_add').click();
            updateTemplateDirtyMarks(); o.orange = $('tpl_measure_box').classList.contains('field-changed');
            $('tpl_add_btn').click();
            const pending = saveTemplate(); await wait(); $('templateConfirmCancel').click(); await pending;
            o.datei = parseTemplateText(saved.content)[0].measurements;
            emptyTemplateEditor(); templateSteps = [{ title: 'x', text: '', extra: '', status: 'Offen', minutes: 0, role: '', measures: o.datei }]; renderTemplateSteps(); editTemplateStep(0);
            o.geladen = [readTemplateMeasures() === o.datei, hasPendingTemplateInput()];
            o.langerName = JSON.parse(parseTemplateText(saved.content.replace('Druck', 'Druck'.repeat(20)))[0].measurements)[0].name;
            o.alt = parseTemplateText('@M;Text;;\\nA').map(e => [e.title, e.measurements]);
            emptyTemplateEditor(); closeImportModal();

            // Detailansicht
            const measurements = o.datei;
            currentBarcode = '1'; currentDataset = { barcode: '1', eintraege: [{ id: 5, title: 't', text: 'x', extra_text: 'h', measurements, status: 'Offen', updated_at: '1', role: null }] };
            $('currentEntryId').value = 5; $('edit_title').value = 't'; $('edit_text').value = 'x'; $('edit_extra').value = 'h'; renderStatusSelect('Offen'); renderEditMeasures(measurements);
            const inputs = () => [...document.querySelectorAll('#edit_measure_list input')];
            const type = (i, v) => { inputs()[i].value = v; inputs()[i].dispatchEvent(new Event('input', { bubbles: true })); };
            const look = () => inputs().map(i => i.classList.contains('measure-ok') ? 'ok' : (i.classList.contains('measure-bad') ? 'bad' : ''));
            o.leisteFest = !$('saveEntryBtn').closest('.overflow-y-auto') && !$('edit_status').closest('.overflow-y-auto');
            o.sichtbar = [!$('edit_measure_box').classList.contains('hidden'), inputs().length, hasUnsavedEntryChanges()];
            o.tooltip = inputs()[0].closest('[title]').title;
            type(0, '5,5'); type(1, '61'); o.farben = look(); type(0, '6.6'); type(1, ''); o.farben2 = look();
            o.ungespeichert = hasUnsavedEntryChanges();
            refreshDirtyIndicators(); o.rahmen = [inputs()[0].classList.contains('field-changed'), !!document.querySelector('#edit_measure_list .dirty-pill'), $('detailRow').classList.contains('with-measures')];
            type(0, 'abc'); o.text = [look()[0], await saveCurrentEntry(), toasts.at(-1), !sent];
            // Auf erledigt mit Abweichung: erst Rueckfrage
            type(0, '7'); statusOptions = [{ name: 'Offen', color: 'red', counts_as_done: 0 }, { name: 'Erledigt', color: 'green', counts_as_done: 1 }]; renderStatusSelect('Offen'); $('edit_status').value = 'Erledigt';
            let save = saveCurrentEntry(); await wait(); o.frage = $('templateConfirmText').textContent; $('templateConfirmCancel').click(); o.abgebrochen = [await save, !sent];
            // Waehrend der Rueckfrage verschwindet ein Schritt davor aus der Liste (Polling)
            currentDataset.eintraege = [{ ...currentDataset.eintraege[0], id: 4 }, ...currentDataset.eintraege, { ...currentDataset.eintraege[0], id: 6 }];
            save = saveCurrentEntry(); await wait(); currentDataset.eintraege = currentDataset.eintraege.slice(1); $('templateConfirmOk').click(); await save;
            o.liste = currentDataset.eintraege.map(e => e.id);
            o.ebene = +$('templateConfirmModal').style.zIndex > +$('updateAvailableModal').style.zIndex;
            o.gesendet = JSON.parse(sent.measurements).map(m => m.value);
            o.verlauf = history.filter(h => h.fieldName === 'Messwert').map(h => h.newValue);
            o.warnung = hasBadMeasure(sent.measurements);
            hasWriteAccess = false; isAdminLevelActive = false; renderEditMeasures(sent.measurements); o.nurLesen = inputs().every(i => i.readOnly);
            renderEditMeasures(''); o.ohne = $('edit_measure_box').classList.contains('hidden');
            return o;
        })()`);
        assert.deepEqual(r.zeilen, [6, true]);
        assert.match(r.ohneName, /Bezeichnung/);
        assert.match(r.verdreht, /Min ist größer/);
        assert.equal(r.orange, true);
        assert.deepEqual(JSON.parse(r.datei), [{ name: 'Druck', unit: 'bar', min: '5,5', max: '6,5', value: '' }, { name: 'Temp, innen', unit: '°C', min: '', max: '60', value: '' }]);
        assert.deepEqual(r.geladen, [true, false]);
        assert.equal(r.langerName, 'Druck'.repeat(20), 'Messwert-Namen werden beim Einlesen nicht gekuerzt');
        // Alte Datei ohne Kennzeichnung: "@M" bleibt ein gewoehnlicher Schritt
        assert.deepEqual(r.alt.map(a => a[0]), ['@M', 'A']);
        assert.equal(r.leisteFest, true, 'Status und Speichern scrollen nicht mit');
        assert.deepEqual(r.sichtbar, [true, 2, false]);
        assert.equal(r.tooltip, 'Druck\n5,5 – 6,5 bar');
        assert.deepEqual(r.farben, ['ok', 'bad']);
        assert.deepEqual(r.farben2, ['bad', '']);
        assert.equal(r.ungespeichert, true);
        assert.deepEqual(r.rahmen, [true, false, true]);
        assert.deepEqual([r.text[0], r.text[1], r.text[3]], ['bad', false, true]);
        assert.match(r.text[2], /keine Zahl/);
        assert.match(r.frage, /Ohne Wert: Temp, innen[\s\S]*Außerhalb der Grenzen: Druck/);
        assert.deepEqual(r.abgebrochen, [false, true]);
        assert.deepEqual(r.gesendet, ['7', '']);
        assert.deepEqual(r.liste, [5, 6]);
        assert.equal(r.ebene, true, 'Rueckfrage liegt ueber dem Update-Fenster');
        assert.deepEqual(r.verlauf, ['Druck: (leer) → 7 bar']);
        assert.equal(r.warnung, true);
        assert.equal(r.nurLesen, true);
        assert.equal(r.ohne, true);
        assert.deepEqual(errors, []);
        console.log('PASS: Vorlage, Datei und Detailansicht');
        console.log('Alle Messwert-Tests bestanden.');
    } catch (err) {
        console.error('FAIL:', err && err.stack || err);
        exitCode = 1;
    } finally {
        if (db) db.close();
        fs.rmSync(tmp, { recursive: true, force: true });
    }
    app.exit(exitCode);
});
