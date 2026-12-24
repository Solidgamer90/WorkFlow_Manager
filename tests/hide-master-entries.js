/**
 * Test "Master-Arbeitsschritte nur für Admins anzeigen" (seit 4.3.1) und
 * Master/Slave untereinander im Editor.
 *
 *   npm run test:hide-master
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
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
        db.close();
        console.log('PASS: Einstellung liegt in der Datenbank, Standard aus');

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
