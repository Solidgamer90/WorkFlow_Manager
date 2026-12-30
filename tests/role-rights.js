/**
 * Test Tabelle "Rechte" (seit 4.5.4): Stufen je Funktion in der Datenbank,
 * Uebernahme der alten Einstellungen, Pruefung in main.js und die Tabelle in
 * der Kachel Nutzerkonten.
 *
 *   npm run test:role-rights
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const dbFunctions = require('../db');
const userRights = require('../userRights');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-role-rights-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const outDir = process.env.ROLE_RIGHTS_TEST_OUT || tmp;
const wait = ms => new Promise(r => setTimeout(r, ms));
const DEFAULTS = { print: 'read', centralPrint: 'read', measureExport: 'lead', masterEntries: 'read', masterHistory: 'write',
    masterStatusWindow: 'lead', masterStatusChange: 'write', multiCopy: 'lead' };

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        // --- Datenbank ---
        const db = dbFunctions.initDatabase(path.join(tmp, 'test.sqlite'), 'e'.repeat(64));
        const setting = (key, value) => db.prepare('INSERT OR REPLACE INTO app_settings (key, value) VALUES (?, ?)').run(key, value);
        const config = { multiCopyRequiresAdmin: true, masterStatusRequiresAdmin: false };
        let configReads = 0;
        const readConfig = () => { configReads++; return config; };
        const rights = () => userRights.getRoleRights(db, readConfig);
        assert.deepEqual(rights(), DEFAULTS, 'neue Installation');
        setting('hide_master_entries', '1');
        setting('report_settings', JSON.stringify({ printWriteOnly: true, centralWriteOnly: true, title: 'T' }));
        Object.assign(config, { multiCopyRequiresAdmin: false, masterStatusRequiresAdmin: true });
        const taken = { ...DEFAULTS, print: 'write', centralPrint: 'write', masterEntries: 'lead', masterStatusChange: 'lead', multiCopy: 'write' };
        assert.deepEqual(rights(), taken, 'bisherige Einstellungen gelten weiter');
        for (const bad of [{ print: 'x' }, { masterHistory: 'read' }, { gibtsNicht: 'read' }, { toString: 'read' }]) {
            assert.throws(() => userRights.saveRoleRights(db, readConfig, bad), /Ungültige/);
        }
        userRights.saveRoleRights(db, readConfig, { print: 'lead' });
        setting('report_settings', '{}'); setting('hide_master_entries', '0'); config.multiCopyRequiresAdmin = true;
        configReads = 0;
        assert.deepEqual(rights(), { ...taken, print: 'lead' }, 'einmal gespeichert zaehlen die alten Angaben nicht mehr');
        assert.equal(configReads, 0, 'config.json wird dann nicht mehr gelesen');
        // Ausgeblendete Master kann niemand umstellen, die eigene Stufe bleibt gespeichert
        const saved = changes => userRights.saveRoleRights(db, readConfig, changes);
        assert.equal(saved({ masterEntries: 'read', masterStatusChange: 'write' }).masterStatusChange, 'write');
        assert.equal(saved({ masterEntries: 'lead' }).masterStatusChange, 'lead');
        assert.equal(saved({ print: 'read' }).masterStatusChange, 'lead');
        assert.equal(rights().masterStatusChange, 'lead');
        assert.equal(saved({ masterEntries: 'write' }).masterStatusChange, 'write', 'Stufe kommt zurueck');
        console.log('PASS: Stufen in der Datenbank, alte Einstellungen uebernommen, ungueltige abgelehnt');

        // --- Hauptprozess: echte Funktionen aus main.js ---
        db.prepare("INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld7, feld8, feld9, feld6, feld10) VALUES ('V1', '', '', '', '', '', '', '', '', '', '')").run();
        const addEntry = (title, order, role, status = 'Offen') => Number(db.prepare("INSERT INTO entries (barcode, title, status, sort_order, role, updated_at) VALUES ('V1', ?, ?, ?, ?, ?)")
            .run(title, status, order, role, new Date().toISOString()).lastInsertRowid);
        const master = addEntry('Master', 0, 'master'), slave = addEntry('Slave', 1, 'slave'), former = addEntry('Frueher Master', 2, 'master');
        const log = (entryId, fieldName, newValue) => dbFunctions.addStatusHistory(db, { entryId, fieldName, oldValue: 'x', newValue, status: 'Offen', initials: 'eve' });
        await log(former, 'Status', 'Erledigt');
        db.prepare('UPDATE entries SET role = NULL WHERE id = ?').run(former);
        await log(slave, 'Status', 'Erledigt'); await log(master, 'Titel', 'Master neu'); await log(master, 'Status', 'Erledigt');

        const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
        const handlers = {};
        const session = { reader: { canWrite: false }, writer: { canWrite: true }, lead: { canWrite: true, elevated: true }, admin: { canWrite: true, elevated: true, admin: true } };
        let me;
        const userError = message => Object.assign(new Error(message), { isUserError: true });
        const context = vm.createContext({ db, dbFunctions, userRights, currentConfig: config, loadConfigReadOnly: () => config,
            createUserError: userError, sessionNewEntryIds: new Set(), DETAIL_COLUMNS: {}, loadDetailFields: async () => ({}), validateEntryRole: r => r || null,
            normalizeReportSettings: s => ({ title: s.title }),
            getOwnAccountRights: async () => ({ canWrite: me.canWrite }), hasElevatedSession: async () => !!me.elevated,
            requireElevatedSession: async () => { if (!me.elevated) throw userError('lead'); },
            requireWriteAccess: async () => { if (!me.canWrite) throw userError('Keine Schreibrechte'); },
            requireAdminSession: async () => { if (!me.admin) throw userError('Admin Level erforderlich.'); },
            safeDbCall: async fn => { try { return { success: true, data: await fn() }; } catch (error) { return { success: false, error: error.message }; } },
            ipcMain: { handle: (name, fn) => { handlers[name] = fn; } } });
        for (const name of ['readLegacyRightsConfig', 'loadRoleRights', 'readRoleRightsForUi', 'hasRight', 'requireRight', 'getHistoryFilter', 'stripSlaveMinutesUnlessAdmin']) {
            vm.runInContext(main.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0], context);
        }
        for (const channel of ['config:getRoleRights', 'config:setRoleRight', 'config:setReportSettings', 'db:getGlobalActivity', 'db:getLatestActivityForBarcode',
            'db:getMasterStatusEntries', 'db:getMeasurementTemplates', 'db:getMeasurementReport', 'db:updateEntry']) {
            const start = main.indexOf(`ipcMain.handle('${channel}'`); assert.ok(start > 0, channel);
            const line = main.slice(start, main.indexOf('\n', start));
            vm.runInContext(line.endsWith(');') ? line : main.slice(start, main.indexOf('\n});', start) + 4), context);
        }
        const as = async (who, fn) => { me = session[who]; return fn(); };
        const set = (key, level) => as('admin', async () => assert.equal((await handlers['config:setRoleRight']({}, key, level)).success, true, key));
        // Jede Stufe gegen jede Rolle
        for (const key of Object.keys(userRights.ROLE_RIGHTS)) {
            await set('masterEntries', 'read');
            for (const level of userRights.ROLE_RIGHTS[key]) {
                await set(key, level);
                const result = [];
                for (const who of ['reader', 'writer', 'lead', 'admin']) result.push(await as(who, () => context.hasRight(key)));
                assert.deepEqual(result, [level === 'read', level !== 'lead', true, true], `${key} ${level}`);
            }
        }
        for (const who of ['reader', 'writer', 'lead']) {
            assert.equal(await as(who, async () => (await handlers['config:setRoleRight']({}, 'print', 'read')).success), false, who + ' darf nichts umstellen');
        }
        assert.equal(await as('admin', async () => (await handlers['config:setRoleRight']({}, 'multiCopy', 'read')).success), false);
        await set('print', 'write');
        await assert.rejects(as('reader', () => context.requireRight('print')), /mindestens Schreibrechte/);
        await set('print', 'lead');
        await assert.rejects(as('writer', () => context.requireRight('print')), /Admin Level oder Teamleitung/);
        console.log('PASS: Jede Stufe wirkt je Rolle, umstellen darf nur der Admin');

        // Alte Druck-Rechte gehen beim ersten Speichern der Ausdruck-Kachel nicht verloren
        db.prepare("DELETE FROM app_settings WHERE key = 'role_rights'").run();
        setting('report_settings', JSON.stringify({ printWriteOnly: true }));
        assert.equal(await as('admin', async () => (await handlers['config:setReportSettings']({}, { title: 'Neu' })).success), true);
        assert.deepEqual(dbFunctions.getReportSettings(db), { title: 'Neu' });
        assert.equal(rights().print, 'write');

        const rows = () => handlers['db:getGlobalActivity']().then(r => r.data.map(h => `${h.entry_id}:${h.field_name}`).sort());
        const all = [`${master}:Status`, `${master}:Titel`, `${slave}:Status`, `${former}:Status`].sort();
        await set('masterEntries', 'read'); await set('masterHistory', 'write');
        assert.deepEqual(await as('writer', rows), all);
        await set('masterHistory', 'lead');
        assert.deepEqual(await as('writer', rows), [`${master}:Titel`, `${slave}:Status`].sort(), 'nur Statuswechsel von Mastern fehlen');
        assert.equal(await as('writer', async () => (await handlers['db:getLatestActivityForBarcode']({}, 'V1')).data.field_name), 'Titel');
        await set('masterEntries', 'lead');
        assert.deepEqual(await as('writer', rows), [`${slave}:Status`]);
        assert.deepEqual(await as('lead', rows), all, 'Teamleitung sieht alles');
        console.log('PASS: Verlauf und "Zuletzt geaendert" folgen den Rechten');

        // Eigener Ausdruck laesst ausgeblendete Master weg, der zentrale ist bei allen gleich
        Object.assign(context, { fs, path, __dirname: root, loggedInUsername: 'eve', loggedInCanWrite: true, adminSessionUnlocked: false, loadReportSettings: () => ({}),
            resolveCentralReport: (settings, options) => ({ settings, options }), resolveStatusColorHex: () => '', loadStammdatenFieldLabels: async () => ({}),
            buildReportFileName: () => '', buildReportHtml: dataset => dataset.eintraege.map(e => e.title).join() });
        for (const name of ['normalizeReportOptions', 'filterEntriesByRole', 'loadReportLogo', 'prepareReportHtml']) {
            vm.runInContext(main.match(new RegExp(`(?:async )?function ${name}\\([^)]*\\) \\{[\\s\\S]*?\\n\\}`))[0], context);
        }
        const printed = (who, options) => as(who, async () => (await context.prepareReportHtml('V1', '', '', options)).html);
        await set('print', 'read'); await set('centralPrint', 'read'); await set('masterEntries', 'lead');
        assert.deepEqual([await printed('reader'), await printed('writer', { roles: ['master'] }), await printed('writer', { roles: ['master', 'slave'] })], ['Slave,Frueher Master', '', 'Slave']);
        assert.equal(await printed('writer', { central: true }), 'Master,Slave,Frueher Master');
        assert.equal(await printed('lead', { roles: ['master'] }), 'Master');
        await set('masterEntries', 'write');
        assert.deepEqual([await printed('reader'), await printed('writer')], ['Slave,Frueher Master', 'Master,Slave,Frueher Master']);
        await set('masterEntries', 'lead');
        console.log('PASS: Ausgeblendete Master fehlen im eigenen Ausdruck, nicht im zentralen');

        // Fenster "Master Status": ohne Zeiten, ausgeblendete Master fehlen
        const done = db.prepare("SELECT id FROM status_options WHERE name = 'Erledigt'").get().id;
        await dbFunctions.setMasterDoneStatus(db, done, true);
        const review = Number(await dbFunctions.addStatusOption(db, { name: 'Freigabe', color: 'bg-purple-100', icon: 'clock', countsAsDone: false, ignoreInProgress: false }));
        await dbFunctions.setStatusShowInMasterHistory(db, review, true);
        addEntry('Fertiger Master', 3, 'master', 'Erledigt'); addEntry('Zur Freigabe', 4, null, 'Freigabe');
        const windowFor = who => as(who, () => handlers['db:getMasterStatusEntries']());
        await set('masterStatusWindow', 'lead');
        assert.equal((await windowFor('writer')).success, false);
        await set('masterStatusWindow', 'write');
        assert.equal((await windowFor('reader')).success, false);
        const titles = r => [r.data.statusName, r.data.entries.map(e => [e.title, e.total_minutes]).sort()];
        assert.deepEqual(titles(await windowFor('lead')), ['Erledigt', [['Fertiger Master', 0], ['Zur Freigabe', 0]]]);
        assert.deepEqual(titles(await windowFor('writer')), [null, [['Zur Freigabe', null]]], 'Master ausgeblendet, keine Zeiten');
        await set('masterEntries', 'read');
        assert.deepEqual(titles(await windowFor('writer')), ['Erledigt', [['Fertiger Master', null], ['Zur Freigabe', null]]]);

        const change = who => as(who, async () => { const e = await dbFunctions.getEntryById(db, master);
            return (await handlers['db:updateEntry']({}, { id: master, title: e.title, text: e.text, role: e.role, status: e.status === 'Offen' ? 'Erledigt' : 'Offen', expectedUpdatedAt: e.updated_at })).success; });
        await set('masterStatusChange', 'lead');
        assert.deepEqual([await change('writer'), await change('lead')], [false, true]);
        await set('masterStatusChange', 'write');
        assert.deepEqual([await change('reader'), await change('writer')], [false, true]);
        await set('masterEntries', 'lead');
        assert.deepEqual([await change('writer'), await change('lead')], [false, true], 'ausgeblendete Master');
        await set('masterEntries', 'read');
        for (const channel of ['db:getMeasurementTemplates', 'db:getMeasurementReport']) {
            const call = who => as(who, async () => (await handlers[channel]({}, { template: 'x', mode: 'all' })).success);
            await set('measureExport', 'lead'); assert.deepEqual([await call('writer'), await call('lead')], [false, true], channel);
            await set('measureExport', 'write'); assert.deepEqual([await call('reader'), await call('writer')], [false, true], channel);
        }
        assert.ok(main.match(/ipcMain\.handle\('db:exportMeasurementsCsv'[\s\S]*?\n\}\);/)[0].includes("requireRight('measureExport')"));
        db.close();
        console.log('PASS: Master Status, Statuswechsel und Messwerte-Export werden im Hauptprozess geprueft');

        // --- Oberflaeche ---
        const win = new BrowserWindow({ width: 1200, height: 1250, show: false,
            webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
        const errors = [];
        win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(root, 'workflow-manager.html'));
        await wait(2500);
        const page = js => win.webContents.executeJavaScript(`(async () => { ${js} })()`);
        const r = await page(`
            const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
            const stub = window.electronAPI, calls = []; let fail = false;
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'setRoleRight'
                ? async (key, level) => { calls.push([key, level]); return fail ? { success: false, error: 'geht nicht' } : stub.setRoleRight(key, level); } : stub[p] });
            const table = () => [...document.querySelectorAll('#roleRightsBody tr')].map(tr => [...tr.querySelectorAll('input')].map(b => (b.checked ? 'x' : '-') + (b.disabled ? '' : '*')).join(' '));
            const click = async (row, col) => { document.querySelectorAll('#roleRightsBody tr')[row].querySelectorAll('input')[col].click(); await sleep(30); };
            const shown = id => !$(id).classList.contains('hidden');
            const out = { old: ['admin_report_write_only', 'admin_central_write_only', 'admin_multicopy_requires_admin', 'admin_master_status_requires_admin',
                'admin_hide_master_entries', 'admin_hide_master_history', 'admin_master_status_window_enabled'].filter(id => $(id)) };
            // Ohne geoeffneten Datensatz: Freigabe und Entzug kommen mit der Verbindungspruefung an
            onAdminLevelDeactivated(); hasWriteAccess = true; applyWriteAccessUI();
            const grant = async level => { await stub.setRoleRight('masterStatusWindow', level); await stub.setRoleRight('measureExport', level); await checkDbHealth(); };
            const idle = () => [!!currentDataset, shown('masterStatusBtn'), shown('measureExportBtn'), shown('masterStatusModal'), shown('measureExportModal')];
            out.idle = [idle()];
            await grant('write'); await openMasterStatusModal(); await openMeasureExportModal(); out.idle.push(idle());
            await grant('lead'); out.idle.push(idle());
            await performLoadDataset('TEST1'); clearInterval(entriesPollingInterval);
            onAdminLevelActivated(); switchView('admin'); toggleUserAccountsCard(); await sleep(200);
            out.start = table();
            await click(0, 1);              // Schreibrechte weg nimmt auch Leserechte weg
            out.up = table()[0];
            await click(0, 0);              // Leserechte dazu setzt auch Schreibrechte
            out.down = table()[0];
            await click(0, 0); out.middle = table()[0];
            await click(2, 1); await click(5, 1); await click(4, 1); await click(7, 1); await click(3, 1);
            out.after = table(); out.calls = calls.map(c => c.join('=')).join(' ');
            // Master ausgeblendet: Ändern gesperrt, beim Einblenden wieder wie vorher
            const notes = () => [4, 5, 6].map(row => document.querySelectorAll('#roleRightsBody tr')[row].querySelector('span').textContent);
            out.hidden = [table()[6], ...notes()]; await click(3, 1); out.visible = [table()[6], ...notes()]; await click(3, 1);
            fail = true; await click(0, 0); out.failed = table()[0]; fail = false;
            // Wirkung fuer normale Nutzer, reine Leserechte und Admin
            switchView('main');
            const look = () => [shown('exportBtn'), shown('measureExportBtn'), shown('masterStatusBtn'), shown('globalActivityTabs'), canUseMultiSelect(), isEntryHidden({ role: 'master' })];
            out.admin = look();
            onAdminLevelDeactivated(); hasWriteAccess = true; applyWriteAccessUI(); out.writer = look();
            hasWriteAccess = false; applyWriteAccessUI(); out.reader = look();
            hasWriteAccess = true; applyWriteAccessUI();
            // Druckdialog: "Nur Master" gibt es nur, wenn Master sichtbar sind
            const dialog = async () => { await openExportOptions(); const o = [shown('exportOptionsModal'), shown('exportRoleMasterRow'), $('exportRoleAllText').textContent]; closeExportOptions(); return o; };
            await stub.setRoleRight('masterEntries', 'lead'); out.dialog = [await dialog()];
            await stub.setRoleRight('masterEntries', 'read'); out.dialog.push(await dialog());
            // Anderer Admin aendert etwas: kommt mit dem naechsten Abgleich an
            await stub.setRoleRight('print', 'lead'); await refreshRoleRights(); out.live = shown('exportBtn');
            await stub.setRoleRight('print', 'read'); await refreshRoleRights();
            onAdminLevelActivated(); switchView('admin'); $('userAccountsCardBody').parentElement.scrollIntoView({ block: 'start' }); window.scrollBy(0, -120);
            return out;`);
        const [open, some, none] = ['x* x* x', '- x* x', '- -* x'];
        assert.deepEqual(r.old, [], 'alte Haken sind weg');
        assert.deepEqual(r.idle, [[false, false, false, false, false], [false, true, true, true, true], [false, false, false, false, false]], 'ohne Datensatz');
        assert.deepEqual(r.start, [open, open, '-* -* x', open, some, none, some, some]);
        assert.deepEqual([r.up, r.down, r.middle], ['-* -* x', open, '-* x* x']);
        assert.deepEqual(r.after, ['-* x* x', open, '-* x* x', '-* -* x', none, some, '- - x', none]);
        const marked = 'Nur Schritte mit dafür markiertem Status, Master sind ausgeblendet';
        assert.deepEqual(r.hidden, ['- - x', marked, marked, 'Geht nur, wenn „Master Arbeitsschritte sehen“ freigegeben ist']);
        assert.equal(r.visible[0], some); assert.ok(r.visible.slice(1).every(text => !/ausgeblendet|Geht nur/.test(text)));
        assert.equal(r.calls, 'print=lead print=read print=write measureExport=write masterStatusWindow=write masterHistory=lead multiCopy=lead masterEntries=lead');
        assert.equal(r.failed, '-* x* x', 'Fehler: Haken springt zurueck');
        assert.deepEqual(r.admin, [true, true, true, true, true, false]);
        assert.deepEqual(r.writer, [true, true, true, false, false, true]);
        assert.deepEqual(r.reader, [false, false, false, false, false, true]);
        assert.deepEqual(r.dialog, [[true, false, 'Alle Arbeitsschritte ohne Master'], [true, true, 'Alle Arbeitsschritte']]);
        assert.equal(r.live, false);
        assert.deepEqual(errors, []);
        await wait(3500); // bis der Hinweis unten rechts weg ist
        fs.writeFileSync(path.join(outDir, 'rechte.png'), (await win.webContents.capturePage()).toPNG());
        console.log('PASS: Tabelle schaltet aufsteigend, Knoepfe folgen je Rolle, Aenderungen kommen live an');
    } catch (err) { console.error(err); code = 1; }
    app.exit(code);
});
