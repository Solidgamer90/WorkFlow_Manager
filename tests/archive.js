/**
 * Test "Datensaetze archivieren" (seit 4.4.0): Kennzeichen in der Datenbank und
 * Bedienung im Fenster "Alle Datensaetze".
 *
 *   npm run test:archive
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbFunctions = require('../db');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-archive-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const outDir = process.env.ARCHIVE_TEST_OUT || tmp;
const wait = ms => new Promise(r => setTimeout(r, ms));

async function testDatabase() {
    const file = path.join(tmp, 'test.sqlite');
    const key = 'e'.repeat(64);
    let db = dbFunctions.initDatabase(file, key);
    db.exec('ALTER TABLE datasets DROP COLUMN archived'); // Stand vor 4.4.0
    db.prepare("INSERT INTO datasets (barcode, feld1) VALUES ('ALT', 'x')").run();
    db.close();
    db = dbFunctions.initDatabase(file, key);
    const flag = barcode => db.prepare('SELECT archived FROM datasets WHERE barcode = ?').get(barcode).archived;
    assert.equal(flag('ALT'), 0, 'bestehende Datensaetze bleiben aktiv');

    for (const barcode of ['A', 'B']) {
        await dbFunctions.upsertStammdaten(db, { barcode });
        await dbFunctions.addEntry(db, { barcode, title: 'Schritt', status: 'Offen' });
    }
    assert.deepEqual(await dbFunctions.setDatasetsArchived(db, ['A', 'A', 'FEHLT'], true, 'anna'), ['A']);
    assert.deepEqual(await dbFunctions.setDatasetsArchived(db, ['A'], true, 'anna'), [], 'schon archiviert');
    await assert.rejects(dbFunctions.setDatasetsArchived(db, [], true, 'anna'), err => err.isUserError === true);
    const history = (await dbFunctions.getStammdatenHistory(db, 'A')).filter(h => h.field_name === 'Archiv');
    assert.deepEqual(history.map(h => [h.old_value, h.new_value, h.initials]), [['Aktiv', 'Archiviert', 'anna']]);
    assert.deepEqual((await dbFunctions.getAllBarcodes(db)).filter(b => b.length === 1).sort(), ['A', 'B']);
    assert.ok(!(await dbFunctions.getAllBarcodes(db, { activeOnly: true })).includes('A'));
    assert.equal((await dbFunctions.getAllDatasets(db)).find(d => d.barcode === 'A').archived, 1);
    console.log('PASS: Nachruesten, Archivieren, Verlauf und Navigation');

    // Kennzeichen uebersteht Speichern, Umbenennen und Papierkorb
    await dbFunctions.upsertStammdaten(db, { barcode: 'A', feld1: 'neu' });
    assert.equal(flag('A'), 1);
    await dbFunctions.renameBarcode(db, 'A', 'A2', {});
    assert.equal(flag('A2'), 1);
    const { trashId } = await dbFunctions.deleteDataset(db, 'A2', 'anna');
    await dbFunctions.restoreTrash(db, trashId, {});
    assert.equal(flag('A2'), 1);

    // Fenster "Master Status" ohne archivierte Datensaetze
    const status = db.prepare("SELECT name FROM status_options WHERE name <> 'Offen' LIMIT 1").get().name;
    db.prepare('UPDATE status_options SET show_in_master_history = 1 WHERE name = ?').run(status);
    db.prepare('UPDATE entries SET status = ?').run(status);
    const masterBarcodes = async () => (await dbFunctions.getMasterStatusEntries(db)).entries.map(e => e.barcode);
    const before = await masterBarcodes();
    assert.ok(before.includes('B') && !before.includes('A2'), String(before));
    assert.deepEqual(await dbFunctions.setDatasetsArchived(db, ['A2'], false, 'anna'), ['A2']);
    assert.ok((await masterBarcodes()).includes('A2'));
    db.close();
    console.log('PASS: Kennzeichen uebersteht Umbenennen und Papierkorb, Master Status blendet Archiviertes aus');
}

async function testUi() {
    const win = new BrowserWindow({ width: 1400, height: 900, show: false,
        webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
    const errors = [];
    win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
    await win.loadFile(path.join(root, 'workflow-manager.html'));
    await wait(2000);
    const page = js => win.webContents.executeJavaScript(`(async () => { ${js} })()`);
    const shot = async name => { await wait(300); fs.writeFileSync(path.join(outDir, name), (await win.webContents.capturePage()).toPNG()); };
    await page(`
        const $ = id => document.getElementById(id);
        window.T = {
            rows: () => [...document.querySelectorAll('#allDatasetsTableBody tr')].map(tr => tr.querySelector('.font-mono.text-indigo-600').textContent.trim()),
            box: b => [...document.querySelectorAll('#allDatasetsTableBody tr')].find(tr => tr.textContent.includes(b)).querySelector('.dataset-select'),
            visible: id => !$(id).classList.contains('hidden') && $(id).style.visibility !== 'hidden',
            top: () => $('allDatasetsTableBody').getBoundingClientRect().top,
            tick: () => new Promise(r => setTimeout(r, 60)),
            search: q => { $('allDatasetsSearchInput').value = q; filterAllDatasetsList(); }
        };`);

    // Ohne Admin Level: Archiv ansehen ja, markieren nein
    let r = await page(`isAdminLevelActive = false; hasWriteAccess = true; await openAllDatasetsModal();
        return { boxes: document.querySelectorAll('.dataset-select').length, head: T.visible('allDatasetsSelectHeader'), tab: T.visible('allDatasetsTabArchive'), rows: T.rows().length };`);
    assert.deepEqual(r, { boxes: 0, head: false, tab: true, rows: 12 });

    r = await page(`isAdminLevelActive = true; await performLoadDataset('BC-1001'); await openAllDatasetsModal();
        const out = { btn0: T.visible('allDatasetsArchiveBtn') };
        const top = T.top();
        T.box('BC-1001').click(); out.moved = T.top() - top; T.box('BC-1004').parentElement.click();
        T.search('BC-1002'); T.box('BC-1002').click(); T.search('');
        out.open = T.visible('allDatasetsModal');
        out.label = document.getElementById('allDatasetsArchiveBtnLabel').textContent;
        out.half = document.getElementById('allDatasetsSelectAll').indeterminate;
        return out;`);
    assert.deepEqual(r, { btn0: false, moved: 0, open: true, label: 'Archivieren (3)', half: true });
    await shot('archiv-markiert.png');
    console.log('PASS: Markieren oeffnet den Datensatz nicht, bleibt beim Suchen erhalten, nur mit Rechten');

    const dialog = `({ title: document.getElementById('archiveConfirmTitle').textContent, text: document.getElementById('archiveConfirmText').textContent,
        ok: document.getElementById('archiveConfirmOk').textContent, items: [...document.querySelectorAll('#archiveConfirmList li')].map(li => li.textContent) })`;
    // Abbrechen in der ersten und in der zweiten Abfrage aendert nichts
    r = await page(`archiveSelectedDatasets(); await T.tick(); const first = ${dialog};
        answerArchiveConfirm(false); await T.tick();
        const rows1 = T.rows().length;
        archiveSelectedDatasets(); await T.tick(); answerArchiveConfirm(true); await T.tick(); const second = ${dialog};
        answerArchiveConfirm(false); await T.tick();
        return { first, rows1, second, rows2: T.rows().length, closed: !T.visible('archiveConfirmModal') };`);
    assert.equal(r.first.title, 'Nicht alles erledigt');
    assert.equal(r.first.ok, 'Trotzdem archivieren');
    // BC-1004 ist komplett erledigt und fehlt deshalb in der Warnung
    assert.ok(r.first.items.length === 2 && !r.first.items.some(i => i.includes('BC-1004')), String(r.first.items));
    assert.equal(r.second.title, '3 Datensätze archivieren?');
    assert.match(r.second.text, /^Du findest sie /, 'Mehrzahl');
    assert.deepEqual(r.second.items.sort(), ['BC-1001', 'BC-1002', 'BC-1004']);
    assert.deepEqual([r.rows1, r.rows2, r.closed], [12, 12, true]);

    r = await page(`archiveSelectedDatasets(); await T.tick(); answerArchiveConfirm(true); await T.tick(); answerArchiveConfirm(true); await T.tick(); await T.tick();
        const out = { rows: T.rows().length, badge: T.visible('datasetArchivedBadge'), btn: T.visible('allDatasetsArchiveBtn') };
        T.search('BC-1002'); out.hint = document.getElementById('allDatasetsEmptyMsg').textContent; T.search('');
        allDatasetsHideCompleted = true; setAllDatasetsArchiveView(true);
        out.archive = T.rows().sort(); out.filter = T.visible('allDatasetsHideCompletedRow');
        out.tabs = ['allDatasetsTabActive', 'allDatasetsTabArchive'].map(id => document.getElementById(id).textContent);
        allDatasetsHideCompleted = false;
        return out;`);
    assert.deepEqual(r, { rows: 9, badge: true, btn: false, hint: 'Keine Treffer hier, aber 1 im Archiv.',
        archive: ['BC-1001', 'BC-1002', 'BC-1004'], filter: false, tabs: ['Aktive (9)', 'Archiv (3)'] });
    console.log('PASS: Warnung bei offenen Schritten, danach allgemeine Abfrage, Abbrechen aendert nichts');

    // Nur Fertiges: keine Warnung, nur die allgemeine Abfrage
    r = await page(`setAllDatasetsArchiveView(false); T.box('BC-1008').click(); archiveSelectedDatasets(); await T.tick();
        const d = ${dialog}; answerArchiveConfirm(false); await T.tick(); return d;`);
    assert.equal(r.title, 'Datensatz archivieren?');
    assert.match(r.text, /^Du findest ihn .* kannst ihn /, 'Einzahl');

    // Dearchivieren ohne Rueckfrage
    r = await page(`setAllDatasetsArchiveView(true); toggleAllDatasetsSelection(true);
        return document.getElementById('allDatasetsArchiveBtnLabel').textContent;`);
    assert.equal(r, 'Dearchivieren (3)');
    await shot('archiv-ansicht.png');
    r = await page(`await archiveSelectedDatasets();
        const empty = document.getElementById('allDatasetsEmptyMsg').textContent;
        setAllDatasetsArchiveView(false);
        return { empty, rows: T.rows().length, badge: T.visible('datasetArchivedBadge'), dialog: T.visible('archiveConfirmModal') };`);
    assert.deepEqual(r, { empty: 'Das Archiv ist leer.', rows: 12, badge: false, dialog: false });
    console.log('PASS: Dearchivieren');

    // Kollege archiviert den offenen Datensatz bzw. holt ihn zurueck: Hinweis und Pfeile ziehen nach
    r = await page(`closeAllDatasetsModal(); document.getElementById('barcodeInput').value = 'BC-1001'; await performLoadDataset('BC-1001'); await T.tick();
        const state = () => [T.visible('datasetArchivedBadge'), document.getElementById('nextBarcodeBtn').disabled];
        const out = [state()];
        for (const archived of [true, false]) {
            await window.electronAPI.db.setDatasetsArchived(['BC-1001'], archived);
            await refreshEntriesList(); await T.tick();
            out.push(state());
        }
        return out;`);
    assert.deepEqual(r, [[false, false], [true, true], [false, false]]);

    // Kollege ist waehrend der Rueckfrage schneller: keine Meldung "0 Datensaetze"
    r = await page(`const toasts = []; const original = showToast; showToast = m => toasts.push(m);
        await openAllDatasetsModal(); T.box('BC-1008').click(); const done = archiveSelectedDatasets(); await T.tick();
        await window.electronAPI.db.setDatasetsArchived(['BC-1008'], true);
        answerArchiveConfirm(true); await done; showToast = original;
        return { toasts, rows: T.rows().length };`);
    assert.deepEqual(r, { toasts: ['Nichts geändert: inzwischen schon archiviert oder gelöscht.'], rows: 11 });
    assert.deepEqual(errors, [], 'keine Konsolenfehler');
    win.destroy();
    console.log('PASS: Aenderungen durch Kollegen');
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        await testDatabase();
        await testUi();
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        code = 1;
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows haelt userData noch fest */ }
        app.exit(code);
    }
});
