/**
 * Test "Master-Arbeitsschritte nur für Admins anzeigen" (seit 4.3.1) und
 * Master/Slave untereinander im Editor. Dazu "Master Status Verlauf nur für
 * Teamleitung / Admin Level anzeigen" (seit 4.5.4).
 *
 *   npm run test:hide-master
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const dbFunctions = require('../db');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-hide-master-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const outDir = process.env.HIDE_MASTER_TEST_OUT || tmp;
const wait = ms => new Promise(r => setTimeout(r, ms));

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        const db = dbFunctions.initDatabase(path.join(tmp, 'test.sqlite'), 'e'.repeat(64));
        assert.equal(dbFunctions.getHideMasterEntries(db), false, 'Standard aus');
        await dbFunctions.setHideMasterEntries(db, true);
        assert.equal(dbFunctions.getHideMasterEntries(db), true);
        await dbFunctions.setHideMasterEntries(db, false);
        assert.equal(dbFunctions.getHideMasterEntries(db), false);
        console.log('PASS: Einstellung liegt in der Datenbank, Standard aus');

        // --- Master Status Verlauf: Einstellung und Filter ---
        assert.equal(dbFunctions.getHideMasterHistory(db), false, 'Standard aus');
        await dbFunctions.setHideMasterHistory(db, true);
        assert.equal(dbFunctions.getHideMasterHistory(db), true);
        assert.equal(dbFunctions.getHideMasterEntries(db), false, 'unabhaengig von der anderen Einstellung');
        db.prepare("INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld7, feld8, feld9, feld6, feld10) VALUES ('V1', '', '', '', '', '', '', '', '', '', '')").run();
        const addEntry = (title, order, role) => Number(db.prepare("INSERT INTO entries (barcode, title, status, sort_order, role, updated_at) VALUES ('V1', ?, 'Offen', ?, ?, ?)")
            .run(title, order, role, new Date().toISOString()).lastInsertRowid);
        const master = addEntry('Master', 0, 'master'), slave = addEntry('Slave', 1, 'slave'), former = addEntry('Frueher Master', 2, 'master');
        const log = (entryId, fieldName, newValue) => dbFunctions.addStatusHistory(db, { entryId, fieldName, oldValue: 'x', newValue, status: 'Offen', initials: 'eve' });
        await log(former, 'Status', 'Erledigt');
        db.prepare('UPDATE entries SET role = NULL WHERE id = ?').run(former);
        await log(slave, 'Status', 'Erledigt');
        await log(master, 'Titel', 'Master neu');
        await log(master, 'Status', 'Erledigt');
        const rows = async filter => (await dbFunctions.getGlobalActivity(db, undefined, filter)).map(h => `${h.entry_id}:${h.field_name}`).sort();
        const all = [`${master}:Status`, `${master}:Titel`, `${slave}:Status`, `${former}:Status`].sort();
        assert.deepEqual(await rows({}), all);
        assert.deepEqual(await rows({ hideMasterStatus: true }), [`${master}:Titel`, `${slave}:Status`].sort(), 'nur Statuswechsel von Mastern fehlen');
        assert.deepEqual(await rows({ hideMaster: true, hideMasterStatus: true }), [`${slave}:Status`]);
        const latest = async filter => { const h = await dbFunctions.getLatestActivityForBarcode(db, 'V1', filter); return [h.entry_id, h.field_name]; };
        assert.deepEqual(await latest({}), [master, 'Status']);
        assert.deepEqual(await latest({ hideMasterStatus: true }), [master, 'Titel']);
        console.log('PASS: Statuswechsel von Mastern fehlen im Verlauf und in "Zuletzt geaendert"');

        // Echte Funktionen aus main.js: ohne Rechte gefiltert, mit Rechten nicht
        const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
        const handlers = {};
        const context = vm.createContext({ db, dbFunctions, elevated: false, admin: false,
            hasElevatedSession: async () => context.elevated,
            requireAdminSession: async () => { if (!context.admin) throw new Error('Admin Level erforderlich.'); },
            safeDbCall: async fn => { try { return { success: true, data: await fn() }; } catch (error) { return { success: false, error: error.message }; } },
            ipcMain: { handle: (name, fn) => { handlers[name] = fn; } } });
        for (const name of ['readHideMasterEntries', 'readHideMasterHistory', 'getHistoryFilter', 'stripSlaveMinutesUnlessAdmin']) {
            vm.runInContext(main.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0], context);
        }
        for (const channel of ['config:setHideMasterHistory', 'config:getHideMasterHistory', 'db:getGlobalActivity', 'db:getLatestActivityForBarcode']) {
            vm.runInContext(main.match(new RegExp(`ipcMain\\.handle\\('${channel}'[\\s\\S]*?\\n\\}\\);`))[0], context);
        }
        const seen = async () => (await handlers['db:getGlobalActivity']()).data.length;
        assert.equal(await seen(), 2, 'normale Nutzer');
        assert.equal((await handlers['db:getLatestActivityForBarcode']({}, 'V1')).data.field_name, 'Titel');
        assert.equal((await handlers['config:setHideMasterHistory']({}, false)).success, false, 'Umschalten nur als Admin');
        assert.equal((await handlers['config:getHideMasterHistory']()).hideMasterHistory, true);
        context.elevated = true;
        assert.equal(await seen(), 4, 'Teamleitung und Admin sehen alles');
        context.elevated = false; context.admin = true;
        assert.equal((await handlers['config:setHideMasterHistory']({}, false)).success, true);
        assert.equal(await seen(), 4, 'Einstellung aus: alle sehen alles');
        db.close();
        console.log('PASS: main.js filtert nur ohne Teamleitung/Admin Level, Umschalten nur als Admin');

        const win = new BrowserWindow({ width: 1500, height: 900, show: false,
            webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
        await win.loadFile(path.join(root, 'workflow-manager.html'));
        await wait(2500);
        const page = js => win.webContents.executeJavaScript(`(async () => { ${js} })()`);

        const r = await page(`
            const $ = id => document.getElementById(id);
            const stub = window.electronAPI; window.__saved = [];
            let remote = false;
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'setHideMasterEntries'
                ? async v => { window.__saved.push(v); return { success: true }; }
                : p === 'getHideMasterEntries' ? async () => ({ success: true, hideMasterEntries: remote })
                : p === 'db' ? new Proxy({}, { get: (t2, q) => q === 'getEntryById'
                    ? async id => ({ success: true, data: { ...currentDataset.eintraege.find(e => e.id === id) } }) : stub.db[q] })
                : stub[p] });
            hasWriteAccess = true; isAdminLevelActive = true;
            await performLoadDataset('TEST1');
            clearInterval(entriesPollingInterval);
            currentDataset.eintraege = currentDataset.eintraege.slice(0, 5).map((e, i) => ({ ...e, _isNew: false,
                status: 'Offen', role: ['master', 'slave', 'slave', 'master', null][i] }));
            const ids = currentDataset.eintraege.map(e => e.id);
            showStepNumbers = true;
            renderList();
            const list = () => [...document.querySelectorAll('#entriesList [data-entry-id]')].map(li => ids.indexOf(Number(li.dataset.entryId)));
            const kanban = () => { setEntriesViewMode('kanban'); lastKanbanSignature = null; renderKanban();
                const n = [...document.querySelectorAll('#kanbanBoard [data-kanban-dropzone] > div')].map(c => (c.querySelector('.role-dot') || { textContent: '-' }).textContent).join(''); setEntriesViewMode('list'); return n; };
            const open = () => ids.indexOf(parseInt($('currentEntryId').value));
            const out = {};
            $('admin_hide_master_entries').checked = true;
            await toggleHideMasterEntries();
            out.admin = [list(), kanban(), $('entryCount').textContent];

            // Admin Level aus: offener Master schliesst sich, Auswahl wird bereinigt
            await selectEntry(ids[0]);
            multiCopyRequiresAdmin = false;
            selectedEntryIds.add(ids[0]); selectedEntryIds.add(ids[1]);
            onAdminLevelDeactivated();
            out.user = [list(), kanban(), $('entryCount').textContent, open(), !$('noSelectionOverlay').classList.contains('hidden'), [...selectedEntryIds].map(id => ids.indexOf(id))];
            out.number = document.querySelector('#entriesList [data-entry-id="' + ids[1] + '"]').textContent.includes('2.');
            out.order = currentDataset.eintraege.map(e => ids.indexOf(e.id));
            selectedEntryIds.clear();
            await selectEntry(ids[3]); // z.B. aus dem Verlauf
            out.blocked = open();
            await selectEntry(ids[1]);
            out.slave = open();

            // Ungespeicherte Aenderung am offenen Master geht nicht verloren
            onAdminLevelActivated();
            await selectEntry(ids[0]);
            $('edit_text').value = 'ungespeichert';
            onAdminLevelDeactivated();
            out.unsaved = [open(), $('edit_text').value, list()];
            $('edit_text').value = currentDataset.eintraege[0].text || '';
            renderList();
            out.afterDiscard = [open(), list()];

            // Nur Master-Schritte: Hinweis statt leerer Liste
            const all = currentDataset.eintraege;
            currentDataset.eintraege = [all[0]]; renderList();
            out.hint = $('entriesList').textContent;
            currentDataset.eintraege = all;

            // Anderer Admin schaltet aus
            await refreshHideMasterEntries();
            out.live = [list().length, $('admin_hide_master_entries').checked];
            out.saved = window.__saved;

            onAdminLevelActivated();
            await selectEntry(ids[1]);
            const m = $('edit_role_master').getBoundingClientRect(), s = $('edit_role_slave').getBoundingClientRect();
            out.stacked = [Math.abs(m.left - s.left) < 1, s.top >= m.bottom, s.top - m.bottom < 20];
            return out;`);
        assert.deepEqual(r.admin, [[0, 1, 2, 3, 4], 'MSSM-', '0/5']);
        assert.deepEqual(r.user, [[1, 2, 4], 'SS-', '0/3', -1, true, [1]]);
        assert.ok(r.number, 'Nummern bleiben wie beim Admin');
        assert.deepEqual(r.order, [0, 1, 2, 3, 4], 'Daten bleiben vollstaendig');
        assert.equal(r.blocked, -1);
        assert.equal(r.slave, 1);
        console.log('PASS: Nutzer sehen keine Master-Schritte, Admins alle; Kanban zeigt M und S');
        assert.deepEqual(r.unsaved, [0, 'ungespeichert', [0, 1, 2, 4]]);
        assert.deepEqual(r.afterDiscard, [-1, [1, 2, 4]]);
        assert.match(r.hint, /nur Master-Arbeitsschritte/);
        assert.deepEqual(r.live, [5, false]);
        assert.deepEqual(r.saved, [true]);
        console.log('PASS: ungespeicherte Eingaben bleiben, Umschalten kommt live an');
        assert.deepEqual(r.stacked, [true, true, true]);
        console.log('PASS: Master und Slave stehen untereinander');

        const h = await page(`
            const $ = id => document.getElementById(id);
            const before = window.electronAPI; let remote = true; const saved = [];
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'setHideMasterHistory' ? async v => { saved.push(v); remote = v; return { success: true }; }
                : p === 'getHideMasterHistory' ? async () => ({ success: true, hideMasterHistory: remote }) : before[p] });
            const tabs = () => !$('globalActivityTabs').classList.contains('hidden');
            const out = { initial: [tabs(), $('admin_hide_master_history').checked] };
            onAdminLevelActivated();
            $('admin_hide_master_history').checked = true;
            await toggleHideMasterHistory();
            await openGlobalActivityModal();
            setGlobalActivityTab('master');
            out.admin = [tabs(), globalActivityTab];
            onAdminLevelDeactivated();
            out.user = [tabs(), globalActivityTab];
            closeGlobalActivityModal();
            remote = false; // anderer Admin schaltet aus, Verlauf ohne Datensatz geoeffnet
            await openGlobalActivityModal();
            out.live = [tabs(), $('admin_hide_master_history').checked, saved];
            closeGlobalActivityModal();
            const labels = [...document.querySelectorAll('#statusOptionsCardBody > label')].map(l => l.textContent.trim());
            window.electronAPI = before;
            onAdminLevelActivated();
            return { ...out, labels };`);
        assert.deepEqual(h, { initial: [true, false], admin: [true, 'master'], user: [false, 'all'], live: [true, false, [true]], labels: [
            'Master Status nur mit Teamleitung / Admin Level ändern',
            'Master Arbeitsschritte nur mit Teamleitung / Admin Level anzeigen',
            'Master Status Verlauf nur für Teamleitung / Admin Level anzeigen',
            'Fenster „Master Status“ aktivieren'] });
        console.log('PASS: Reiter "Master Status Verlauf" fehlt ohne Teamleitung/Admin Level, Umschalten kommt live an');

        await wait(300);
        fs.writeFileSync(path.join(outDir, 'editor.png'), (await win.webContents.capturePage()).toPNG());
        await page(`setEntriesViewMode('kanban'); currentDataset.eintraege[0].title = 'Sehr langer Titel eines Arbeitsschritts, der nicht in eine Zeile passt'; lastKanbanSignature = null; renderKanban();`);
        await wait(4500); // bis der Hinweis unten rechts weg ist
        fs.writeFileSync(path.join(outDir, 'kanban.png'), (await win.webContents.capturePage()).toPNG());
        await page(`switchView('admin'); if (document.getElementById('statusOptionsCardBody').classList.contains('hidden')) toggleStatusOptionsCard();
            document.getElementById('admin_hide_master_entries').scrollIntoView({ block: 'center' });`);
        await wait(500);
        fs.writeFileSync(path.join(outDir, 'einstellung.png'), (await win.webContents.capturePage()).toPNG());
    } catch (err) { console.error(err); code = 1; }
    app.exit(code);
});
