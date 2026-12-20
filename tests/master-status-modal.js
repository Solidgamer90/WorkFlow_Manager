// Test des Fensters "Master Status" (seit 3.45.0):
// 1) Datenbank: getMasterStatusEntries liefert ueber alle Barcodes die Master
//    im Master-Ziel-Status (automatisch = set_by leer, oder von Hand) sowie
//    Schritte in Status mit "Im Master Status Verlauf anzeigen", zuletzt
//    gesetzte zuerst.
// 2) Oberflaeche mit den Beispieldaten des Vorschau-Werkzeugs: Button nur mit
//    Admin Level, Liste, Statuswechsel, "Arbeitsschritt öffnen".
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbFunctions = require('../db');

const ROOT = path.join(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-master-status-'));
app.setPath('userData', path.join(os.tmpdir(), 'wm-master-status-test-userdata'));

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS: ${name}`); };

app.whenReady().then(async () => {
    let exitCode = 0;
    let db;
    let win;
    try {
        // --- 1) Datenbank ---
        db = dbFunctions.initDatabase(path.join(tmpDir, 'test.sqlite'), 'c'.repeat(64));
        const erledigtId = db.prepare("SELECT id FROM status_options WHERE name = 'Erledigt'").get().id;
        const insertDataset = db.prepare(`INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld7, feld8, feld9, feld6, feld10)
                                          VALUES (?, '', '', ?, ?, '', '', '', '', '', '')`);
        insertDataset.run('B1', 'Typ 1', 'Firma A');
        insertDataset.run('B2', '', 'Firma B');
        insertDataset.run('B3', '', 'Firma C');
        const t0 = new Date(Date.now() - 60000).toISOString();
        const insertEntry = db.prepare('INSERT INTO entries (barcode, title, status, sort_order, role, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        const add = (...args) => Number(insertEntry.run(...args).lastInsertRowid);
        const M = add('B1', 'Master 1', 'Offen', 0, 'master', t0);
        const S = add('B1', 'Slave 1', 'Offen', 1, 'slave', t0);
        const N = add('B2', 'Normal', 'Offen', 0, null, t0);
        const O = add('B2', 'Bleibt offen', 'Offen', 1, null, t0);
        const F = add('B2', 'Zur Freigabe', 'Offen', 2, null, t0);
        const M2 = add('B3', 'Master ohne Slaves', 'Offen', 0, 'master', t0);
        const ALL = [M, S, N, O, F, M2];
        const mine = (rows) => rows.map(e => e.id).filter(id => ALL.includes(id));

        let r = await dbFunctions.getMasterStatusEntries(db);
        assert.deepEqual(r, { statusName: null, historyStatusNames: [], entries: [] }, 'ohne Master-Ziel-Status und ohne Verlaufs-Status leer');
        pass('Ohne Master-Ziel-Status und ohne "Im Master Status Verlauf anzeigen": keine Liste');

        await dbFunctions.setMasterDoneStatus(db, erledigtId, true);
        const freigabeId = Number(await dbFunctions.addStatusOption(db, { name: 'Freigabe', color: 'bg-purple-100', icon: 'clock', countsAsDone: false, ignoreInProgress: false }));
        await dbFunctions.setStatusShowInMasterHistory(db, freigabeId, true);
        // Slave erledigt -> Master springt automatisch auf "Erledigt" (Verlauf ohne Namen).
        const slaveResult = await dbFunctions.updateEntry(db, { id: S, title: 'Slave 1', text: '', status: 'Erledigt', role: 'slave', expectedUpdatedAt: t0 });
        assert.equal(slaveResult.autoCompletedMasters.length, 1);
        await wait(20);
        // Normaler Schritt von Hand auf "Erledigt": ist kein Master -> gehoert NICHT in die Liste.
        await dbFunctions.updateEntry(db, { id: N, title: 'Normal', text: '', status: 'Erledigt', role: null, expectedUpdatedAt: t0 });
        await dbFunctions.addStatusHistory(db, { entryId: N, fieldName: 'Status', oldValue: 'Offen', newValue: 'Erledigt', status: 'Erledigt', initials: 'eve' });
        await wait(20);
        // Normaler Schritt von Hand auf "Freigabe" (Im Master Status Verlauf anzeigen) -> in der Liste.
        await dbFunctions.updateEntry(db, { id: F, title: 'Zur Freigabe', text: '', status: 'Freigabe', role: null, expectedUpdatedAt: t0 });
        await dbFunctions.addStatusHistory(db, { entryId: F, fieldName: 'Status', oldValue: 'Offen', newValue: 'Freigabe', status: 'Freigabe', initials: 'eve' });
        await wait(20);
        // Master von Hand auf den Master-Ziel-Status -> in der Liste.
        await dbFunctions.updateEntry(db, { id: M2, title: 'Master ohne Slaves', text: '', status: 'Erledigt', role: 'master', expectedUpdatedAt: t0 });
        await dbFunctions.addStatusHistory(db, { entryId: M2, fieldName: 'Status', oldValue: 'Offen', newValue: 'Erledigt', status: 'Erledigt', initials: 'bob' });

        // Zeiten: Master 10 Min, Slave 25 + 5 Min (zwei Nutzer), Freigabe-Schritt 40 Min.
        const period = await dbFunctions.getOrCreateOpenPeriod(db);
        const book = db.prepare('INSERT INTO time_entries (entry_id, username, period_id, minutes, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        book.run(M, 'eve', period.id, 10, t0, t0);
        book.run(S, 'eve', period.id, 25, t0, t0);
        book.run(S, 'bob', period.id, 5, t0, t0);
        book.run(F, 'eve', period.id, 40, t0, t0);
        db.prepare("UPDATE datasets SET feld9 = 'P-1' WHERE barcode = 'B1'").run();

        r = await dbFunctions.getMasterStatusEntries(db);
        assert.equal(r.statusName, 'Erledigt');
        assert.deepEqual(r.historyStatusNames, ['Freigabe']);
        assert.deepEqual(mine(r.entries), [M2, F, M], 'nur Master im Ziel-Status + Verlaufs-Status, zuletzt gesetzte zuerst');
        const byId = Object.fromEntries(r.entries.map(e => [e.id, e]));
        assert.equal(byId[M2].set_by, 'bob', 'Master von Hand gesetzt');
        assert.equal(byId[F].set_by, 'eve');
        assert.equal(byId[F].feld4, 'Firma B');
        assert.equal(byId[M].set_by, '', 'automatisch gesetzt');
        assert.ok(byId[M].set_at);
        assert.equal(byId[M].feld3, 'Typ 1');
        assert.deepEqual([byId[M].total_minutes, byId[M].slave_minutes, byId[M].slave_count], [10, 30, 1], 'Master: eigene Zeit + Slave-Summe');
        assert.deepEqual([byId[F].total_minutes, byId[F].slave_minutes], [40, null], 'Normal: nur eigene Zeit');
        assert.deepEqual([byId[M2].slave_count, byId[M2].slave_minutes], [0, null], 'Master ohne Slaves');
        assert.equal(byId[M].feld9, 'P-1');
        assert.ok(!r.entries.some(e => [S, N, O].includes(e.id)), 'Slave/normaler Schritt im Master-Ziel-Status und offene Schritte fehlen');
        pass('Liste: nur Master im Ziel-Status (automatisch/von Hand) + Status "Im Master Status Verlauf anzeigen", Stammdaten, Zeiten');

        // Ohne Master-Ziel-Status bleiben die Verlaufs-Status in der Liste.
        await dbFunctions.setMasterDoneStatus(db, erledigtId, false);
        r = await dbFunctions.getMasterStatusEntries(db);
        assert.equal(r.statusName, null);
        assert.deepEqual(mine(r.entries), [F]);
        await dbFunctions.setMasterDoneStatus(db, erledigtId, true);
        pass('Ohne Master-Ziel-Status: nur Status mit "Im Master Status Verlauf anzeigen"');

        // Status geaendert -> faellt aus der Liste.
        const fresh = await dbFunctions.getEntryById(db, F);
        await dbFunctions.updateEntry(db, { id: F, title: 'Zur Freigabe', text: '', status: 'Offen', role: null, expectedUpdatedAt: fresh.updated_at });
        r = await dbFunctions.getMasterStatusEntries(db);
        assert.deepEqual(mine(r.entries), [M2, M]);
        // Flag am Status abgeschaltet -> Schritte in diesem Status fallen ebenfalls heraus.
        const fresh2 = await dbFunctions.getEntryById(db, O);
        await dbFunctions.updateEntry(db, { id: O, title: 'Bleibt offen', text: '', status: 'Freigabe', role: null, expectedUpdatedAt: fresh2.updated_at });
        assert.deepEqual(mine((await dbFunctions.getMasterStatusEntries(db)).entries).includes(O), true);
        await dbFunctions.setStatusShowInMasterHistory(db, freigabeId, false);
        assert.deepEqual(mine((await dbFunctions.getMasterStatusEntries(db)).entries), [M2, M]);
        pass('Statuswechsel bzw. Flag aus: Arbeitsschritt verschwindet aus der Liste');

        // --- 2) Oberflaeche ---
        win = new BrowserWindow({ width: 1400, height: 900, show: false,
            webPreferences: { preload: path.join(ROOT, 'tools', 'preview', 'stub-preload.js'), contextIsolation: false, sandbox: false } });
        const errors = [];
        win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(ROOT, 'workflow-manager.html'));
        await wait(2500);
        const page = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
        await page(`
            window.__toasts = [];
            showToast = (m) => window.__toasts.push(m);
            hasWriteAccess = true;
            timeTrackingEnabled = true; timeTrackingManualOnly = false;
            return true;`);

        r = await page(`
            isAdminLevelActive = false; updateAdminLevelUI();
            const hiddenWithout = document.getElementById('masterStatusBtn').classList.contains('hidden');
            isAdminLevelActive = true; updateAdminLevelUI();
            const hiddenWith = document.getElementById('masterStatusBtn').classList.contains('hidden');
            const verlaufBtn = [...document.querySelectorAll('button')].find(b => b.getAttribute('onclick') === 'openGlobalActivityModal()');
            return { hiddenWithout, hiddenWith, verlauf: verlaufBtn.textContent.trim() };`);
        assert.deepEqual(r, { hiddenWithout: true, hiddenWith: false, verlauf: 'Verlauf' });
        pass('Button "Verlauf" umbenannt, "Master Status" nur mit Admin Level');

        r = await page(`
            await openMasterStatusModal();
            const items = [...document.querySelectorAll('#masterStatusList > li')];
            return {
                open: !document.getElementById('masterStatusModal').classList.contains('hidden'),
                count: items.length,
                badge: document.getElementById('masterStatusCountBadge').textContent,
                description: document.getElementById('masterStatusDescription').textContent,
                first: items[0].textContent.replace(/\\s+/g, ' '),
                second: items[1].textContent.replace(/\\s+/g, ' '),
                third: items[2].textContent.replace(/\\s+/g, ' '),
                selects: items.map(li => li.querySelector('select').value),
                buttons: items.map(li => li.querySelector('button[data-master-status-open]').textContent.trim())
            };`);
        assert.equal(r.open, true);
        assert.equal(r.count, 3);
        assert.equal(r.badge, '(3)');
        assert.ok(r.description.startsWith('Master-Arbeitsschritte im Status „Erledigt“ (automatisch oder von Hand gesetzt) sowie Arbeitsschritte im Status „Prüfung“, „Freigabe“'), r.description);
        assert.ok(r.first.includes('TEST1') && r.first.includes('Beispiel GmbH · Typ 3 · Feld 9: P-555') && r.first.includes('30 Min') && r.first.includes('Slaves: 2 Std 15 Min') && r.first.includes('P-555 M ') && r.first.includes('Automatisch gesetzt am'), r.first);
        assert.ok(r.second.includes('Gesetzt von vorschau am') && r.second.includes('Zeit') && r.second.includes('Slaves: –'), r.second);
        assert.ok(!r.third.includes('gesetzt am'), 'ohne Verlaufseintrag keine Angabe');
        assert.ok(r.third.includes('45 Min') && !r.third.includes('Slaves') && !r.third.includes('Feld 9'), r.third);
        assert.deepEqual(r.selects, ['Erledigt', 'Erledigt', 'Prüfung']);
        assert.deepEqual(r.buttons, ['Arbeitsschritt öffnen', 'Arbeitsschritt öffnen', 'Arbeitsschritt öffnen']);
        pass('Fenster: Liste mit Barcode, Stammdaten, Feld 9, Rolle, Zeiten, gesetzt von/automatisch, Status, Öffnen-Button');

        r = await page(`
            let opened = null;
            const originalOpen = openAdminTimeEntryModal;
            openAdminTimeEntryModal = async (id) => { opened = id; };
            await document.querySelector('#masterStatusList button[data-master-status-time="900"]').onclick();
            openAdminTimeEntryModal = originalOpen;
            return { opened, title: document.getElementById('timeEntryAdminTitle').textContent };`);
        assert.deepEqual(r, { opened: 900, title: 'Hauptschritt' });
        pass('Zeit-Button öffnet die Zeitverwaltung des Arbeitsschritts');

        r = await page(`
            const calls = [];
            const db = window.electronAPI.db;
            const original = { updateEntry: db.updateEntry, addStatusHistory: db.addStatusHistory };
            window.electronAPI = new Proxy(window.electronAPI, { get(t, p) {
                if (p !== 'db') return t[p];
                return new Proxy(t.db, { get(d, q) {
                    if (q === 'updateEntry') return async (payload) => { calls.push(['update', payload.id, payload.status]); return { success: true, data: { conflict: false, entry: {}, autoCompletedMasters: [] } }; };
                    if (q === 'addStatusHistory') return async (payload) => { calls.push(['history', payload.entryId, payload.newValue]); return { success: true }; };
                    return d[q];
                } });
            } });
            const select = document.querySelector('#masterStatusList select[data-master-status-select="902"]');
            select.value = 'In Arbeit';
            await select.onchange();
            return { calls, toast: __toasts.at(-1) };`);
        assert.deepEqual(r.calls, [['update', 902, 'In Arbeit'], ['history', 902, 'In Arbeit']]);
        assert.equal(r.toast, 'Status gespeichert!');
        pass('Statuswechsel im Fenster speichert Status und Verlaufseintrag');

        r = await page(`
            let target = null;
            const originalSelect = selectDatasetFromActivity;
            selectDatasetFromActivity = (barcode, id) => { target = [barcode, id]; };
            document.querySelector('#masterStatusList button[data-master-status-open="901"]').click();
            selectDatasetFromActivity = originalSelect;
            return { target, closed: document.getElementById('masterStatusModal').classList.contains('hidden') };`);
        assert.deepEqual(r, { target: ['TEST4', 901], closed: true });
        pass('"Arbeitsschritt öffnen" schliesst das Fenster und springt zum Schritt');

        r = await page(`
            await openMasterStatusModal();
            isAdminLevelActive = false; updateAdminLevelUI();
            return { closed: document.getElementById('masterStatusModal').classList.contains('hidden'),
                     hidden: document.getElementById('masterStatusBtn').classList.contains('hidden') };`);
        assert.deepEqual(r, { closed: true, hidden: true });
        pass('Admin Level aus: Fenster schliesst, Button verschwindet');

        r = await page(`
            isAdminLevelActive = true; updateAdminLevelUI();
            const checkbox = document.getElementById('admin_master_status_window_enabled');
            const initiallyChecked = checkbox.checked;
            let saved = null;
            const api = window.electronAPI;
            window.electronAPI = new Proxy(api, { get(t, p) {
                if (p === 'setMasterStatusWindowEnabled') return async (v) => { saved = v; return { success: true }; };
                return t[p];
            } });
            await openMasterStatusModal();
            const openBefore = !document.getElementById('masterStatusModal').classList.contains('hidden');
            checkbox.checked = false;
            await toggleMasterStatusWindowEnabled();
            const afterOff = {
                saved,
                btnHidden: document.getElementById('masterStatusBtn').classList.contains('hidden'),
                modalClosed: document.getElementById('masterStatusModal').classList.contains('hidden')
            };
            __toasts.length = 0;
            await openMasterStatusModal();
            const blocked = { stillClosed: document.getElementById('masterStatusModal').classList.contains('hidden'), toast: __toasts.at(-1) };
            checkbox.checked = true;
            await toggleMasterStatusWindowEnabled();
            const afterOn = { saved, btnHidden: document.getElementById('masterStatusBtn').classList.contains('hidden') };
            window.electronAPI = api;
            return { initiallyChecked, openBefore, afterOff, blocked, afterOn };`);
        assert.deepEqual(r, {
            initiallyChecked: true,
            openBefore: true,
            afterOff: { saved: false, btnHidden: true, modalClosed: true },
            blocked: { stillClosed: true, toast: 'Das Fenster "Master Status" ist in den Einstellungen deaktiviert.' },
            afterOn: { saved: true, btnHidden: false }
        });
        pass('Status-Optionen: Checkbox schaltet das Fenster "Master Status" ab und wieder an');

        assert.deepEqual(errors, [], 'keine Konsolenfehler');
        console.log(`\n${passed} Pruefungen bestanden.`);
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    } finally {
        try { if (win) win.destroy(); } catch (e) { /* egal */ }
        try { if (db) db.close(); } catch (e) { /* egal */ }
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* egal */ }
        app.exit(exitCode); // nicht app.quit(): Electron setzt process.exitCode dabei auf 0
    }
});
