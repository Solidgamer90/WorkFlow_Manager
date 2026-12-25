// Test der Statusauswahl je Art des Arbeitsschrittes (seit 3.44.8):
// 1) Datenbank: Migration (bestehende Status = "alle"), neue Status,
//    setStatusVisibility inkl. Pflicht "mindestens eine Auswahl".
// 2) Oberflaeche mit den Beispieldaten des Vorschau-Werkzeugs
//    ("Freigabe" nur Master, "Rückfrage" Master + Slave): Status-Dropdowns
//    in Liste und Editor, Rollenwechsel im Editor, Kanban-Drop, Admin-Checkboxen.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbFunctions = require('../db');

const ROOT = path.join(__dirname, '..');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-status-visibility-'));
app.setPath('userData', path.join(os.tmpdir(), 'wm-status-visibility-test-userdata'));

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS: ${name}`); };
const KEY = 'b'.repeat(64);

function visibility(db, name) {
    return db.prepare('SELECT visible_for_all AS a, visible_for_master AS m, visible_for_slave AS s, visible_for_normal AS n FROM status_options WHERE name = ?').get(name);
}

app.whenReady().then(async () => {
    let exitCode = 0;
    let db;
    let win;
    try {
        // --- 1) Datenbank ---
        const dbPath = path.join(tmpDir, 'test.sqlite');
        db = dbFunctions.initDatabase(dbPath, KEY);
        assert.deepEqual(visibility(db, 'Offen'), { a: 1, m: 0, s: 0, n: 0 });
        assert.deepEqual(visibility(db, 'Erledigt'), { a: 1, m: 0, s: 0, n: 0 });
        pass('Neue Datenbank: Standard-Status mit "Auswahl für alle"');

        // Bestand vor 3.44.8 nachstellen: Spalten fehlen, dann erneut oeffnen.
        db.exec('ALTER TABLE status_options DROP COLUMN visible_for_all');
        db.exec('ALTER TABLE status_options DROP COLUMN visible_for_master');
        db.exec('ALTER TABLE status_options DROP COLUMN visible_for_slave');
        db.exec('ALTER TABLE status_options DROP COLUMN visible_for_normal');
        db.close();
        db = dbFunctions.initDatabase(dbPath, KEY);
        assert.deepEqual(visibility(db, 'Offen'), { a: 1, m: 0, s: 0, n: 0 });
        assert.deepEqual(visibility(db, 'Erledigt'), { a: 1, m: 0, s: 0, n: 0 });
        pass('Migration: bestehende Status bekommen "Auswahl für alle"');

        // Status wie von einem aelteren Client angelegt (Spalten nicht genannt).
        const newId = await dbFunctions.addStatusOption(db, { name: 'Prüfung', color: 'x', icon: 'circle', countsAsDone: false, ignoreInProgress: false });
        assert.deepEqual(visibility(db, 'Prüfung'), { a: 1, m: 0, s: 0, n: 0 });
        pass('Neuer Status: "Auswahl für alle"');

        await dbFunctions.setStatusVisibility(db, newId, { forMaster: true, forSlave: false, forNormal: false, forAll: false });
        assert.deepEqual(visibility(db, 'Prüfung'), { a: 0, m: 1, s: 0, n: 0 });
        await dbFunctions.setStatusVisibility(db, newId, { forMaster: false, forSlave: false, forNormal: true, forAll: false });
        assert.deepEqual(visibility(db, 'Prüfung'), { a: 0, m: 0, s: 0, n: 1 });
        await dbFunctions.setStatusVisibility(db, newId, { forMaster: true, forSlave: true, forNormal: true, forAll: true });
        assert.deepEqual(visibility(db, 'Prüfung'), { a: 1, m: 1, s: 1, n: 1 });
        await assert.rejects(
            () => dbFunctions.setStatusVisibility(db, newId, { forMaster: false, forSlave: false, forNormal: false, forAll: false }),
            /Mindestens eine Auswahl/
        );
        assert.deepEqual(visibility(db, 'Prüfung'), { a: 1, m: 1, s: 1, n: 1 }, 'abgelehnte Aenderung laesst den Stand unveraendert');
        pass('setStatusVisibility: speichert, lehnt "keine Auswahl" ab');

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
            window.__quick = (id) => [...document.querySelector('select[data-quick-status-id="' + id + '"]').options].map(o => o.value);
            window.__editor = () => [...document.getElementById('edit_status').options].map(o => o.value);
            document.getElementById('barcodeInput').value = 'TEST1';
            await performLoadDataset('TEST1');
            await new Promise(r => setTimeout(r, 300));
            isAdminLevelActive = true; renderList();
            return true;`);

        // Beispieldaten: 100 = Master, 101/102 = Slave, 103.. normal, 109 normal mit Status "Freigabe".
        let r = await page(`return { master: __quick(100), slave: __quick(101), normal: __quick(103), keep: __quick(109) };`);
        assert.ok(r.master.includes('Freigabe') && r.master.includes('Rückfrage'), 'Master: Freigabe + Rückfrage');
        assert.ok(!r.slave.includes('Freigabe') && r.slave.includes('Rückfrage'), 'Slave: nur Rückfrage');
        assert.ok(!r.normal.includes('Freigabe') && !r.normal.includes('Rückfrage'), 'Normal: keines von beiden');
        assert.ok(r.normal.includes('Offen') && r.slave.includes('Offen') && r.master.includes('Offen'), '"alle" ueberall');
        assert.ok(r.keep.includes('Freigabe') && !r.keep.includes('Rückfrage'), 'aktueller Status bleibt sichtbar');
        assert.ok(r.normal.includes('Dokumentation'), 'Normal: Dokumentation');
        assert.ok(!r.master.includes('Dokumentation') && !r.slave.includes('Dokumentation'), 'Master/Slave: ohne Dokumentation');
        pass('Status-Dropdown in der Liste je Rolle gefiltert');

        r = await page(`
            await selectEntry(103);
            await new Promise(r => setTimeout(r, 200));
            const normal = __editor();
            const master = document.getElementById('edit_role_master');
            master.disabled = false;
            master.checked = true; master.onchange();
            const asMaster = __editor();
            document.getElementById('edit_status').value = 'Freigabe';
            master.checked = false; master.onchange();
            return { normal, asMaster, afterBack: __editor(), value: document.getElementById('edit_status').value };`);
        assert.ok(!r.normal.includes('Freigabe'), 'Editor normal ohne Freigabe');
        assert.ok(r.asMaster.includes('Freigabe') && r.asMaster.includes('Rückfrage'), 'Editor nach Rolle Master');
        assert.ok(r.normal.includes('Dokumentation') && !r.asMaster.includes('Dokumentation'), 'Editor: Dokumentation nur ohne Rolle');
        assert.ok(!r.afterBack.includes('Freigabe'), 'Editor nach Ruecknahme der Rolle');
        assert.equal(r.value, 'Erledigt', 'Auswahl faellt auf den gespeicherten Status zurueck');
        pass('Editor: Rollenwechsel filtert das Status-Dropdown neu');

        // Der laengste Status gilt nur fuer normale Schritte: Beim Klick auf
        // Master/Slave faellt er weg, trotzdem darf nichts verrutschen.
        r = await page(`
            const own = statusOptions, $ = id => document.getElementById(id);
            statusOptions = [...own, { ...own[0], id: 99, name: 'Nur normal, sehr langer Status', visible_for_all: 0, visible_for_normal: 1, visible_for_master: 0, visible_for_slave: 0 }];
            renderStatusSelect();
            const spots = () => ['edit_status', 'edit_role_master', 'edit_role_slave', 'saveEntryBtn'].map(id => { const b = $(id).getBoundingClientRect(); return [b.left, b.top, b.width].join(); }).join(' ');
            const master = $('edit_role_master'), slave = $('edit_role_slave');
            master.disabled = slave.disabled = false;
            const seen = [spots()], counts = [$('edit_status').options.length];
            for (const box of [master, slave, slave]) { box.click(); await new Promise(r => setTimeout(r, 100)); seen.push(spots()); counts.push($('edit_status').options.length); }
            statusOptions = own; renderStatusSelect();
            return { different: new Set(seen).size, filtered: counts[1] !== counts[0] || counts[2] !== counts[0], visible: $('edit_status').offsetWidth > 0 };`);
        assert.deepEqual(r, { different: 1, filtered: true, visible: true });
        pass('Editor: Master/Slave anklicken verschiebt nichts');

        r = await page(`
            __toasts.length = 0;
            pendingQuickStatusChange = null;
            handleKanbanStatusChange(103, 'Freigabe');
            return { toast: __toasts.at(-1), pending: pendingQuickStatusChange };`);
        assert.equal(r.toast, 'Der Status "Freigabe" ist für normale Arbeitsschritte nicht freigegeben.');
        assert.equal(r.pending, null);
        pass('Kanban: Drop in nicht freigegebene Spalte wird abgelehnt');

        r = await page(`
            renderStatusAdmin();
            window.__boxes = name => {
                const card = [...document.querySelectorAll('#statusOptionsList > div')]
                    .find(c => c.querySelector('input[type=text]').value === name);
                const all = {};
                card.querySelectorAll('label').forEach(l => { all[l.textContent.trim()] = l.querySelector('input'); });
                return all;
            };
            window.__checked = name => ['Master', 'Slave', 'Normal'].map(k => __boxes(name)[k].checked);
            const boxes = __boxes('Freigabe');
            const before = __checked('Freigabe');
            __toasts.length = 0;
            boxes.Master.checked = false;
            boxes.Master.onchange();
            return { before, still: boxes.Master.checked, toast: __toasts.at(-1), all: __checked('Offen'),
                old: Object.keys(boxes).filter(k => k.includes('alle')) };`);
        assert.deepEqual(r.before, [true, false, false]);
        assert.deepEqual(r.all, [true, true, true], '"alle" zeigt drei Haken');
        assert.deepEqual(r.old, [], 'kein eigener Haken "alle"');
        assert.equal(r.still, true, 'letzte aktive Box bleibt gesetzt');
        assert.equal(r.toast, 'Mindestens eine Auswahl muss aktiv sein.');
        pass('Admin Bereich: drei Checkboxen, letzte aktive laesst sich nicht abwaehlen');

        // Haken wegnehmen schraenkt ein, alle drei Haken = "alle" (aeltere Versionen lesen das)
        r = await page(`
            const sent = [], stub = window.electronAPI;
            const dbStub = new Proxy({}, { get: (t, p) => p === 'setStatusVisibility'
                ? async v => { sent.push([v.forMaster, v.forSlave, v.forNormal, v.forAll]); return { success: true, data: {} }; } : stub.db[p] });
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'db' ? dbStub : stub[p] });
            const offen = __boxes('Offen'), rueck = __boxes('Rückfrage');
            offen.Slave.checked = false; offen.Slave.onchange();
            rueck.Normal.checked = true; rueck.Normal.onchange();
            await new Promise(r => setTimeout(r, 200));
            window.electronAPI = stub;
            return sent;`);
        assert.deepEqual(r, [[true, false, true, false], [true, true, true, true]]);
        pass('Admin Bereich: drei Haken werden als "alle" gespeichert');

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
