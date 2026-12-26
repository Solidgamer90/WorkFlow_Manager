/**
 * Test der Rolle "Teamleitung" (seit 4.4.0): Rechte in der Datenbank, Pruefungen
 * im Hauptprogramm, Kopfzeile, ausgeblendetes Loeschen und "OK"-Bestaetigung.
 *
 *   npm run test:lead-role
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
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-lead-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const wait = ms => new Promise(r => setTimeout(r, ms));

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        // --- Datenbank ---
        const file = path.join(tmp, 'test.sqlite');
        let db = dbFunctions.initDatabase(file, 'e'.repeat(64));
        db.exec('ALTER TABLE account_rights DROP COLUMN is_lead'); // Stand vor 4.4.0
        db.close();
        db = dbFunctions.initDatabase(file, 'e'.repeat(64));
        const account = { username: 'tom', salt: 'a', scrypt_n: 1, scrypt_r: 1, scrypt_p: 1, wrapped_key: 'b', iv: 'c', auth_tag: 'd' };
        const rights = () => userRights.getAccountRights(db, account);
        userRights.setAccountRights(db, account, { isLead: true });
        assert.deepEqual([rights().isLead, rights().canWrite, rights().isAdmin], [true, true, false]);
        userRights.setAccountRights(db, account, { canWrite: false });
        assert.equal(rights().isLead, false, 'ohne Schreibrecht keine Teamleitung');
        userRights.setAccountRights(db, account, { isAdmin: true, canWrite: true });
        assert.throws(() => userRights.setAccountRights(db, account, { isLead: true }), /nicht gleichzeitig/);
        userRights.setAccountRights(db, account, { isAdmin: false, isLead: true });
        userRights.setAccountRights(db, account, { isAdmin: true });
        assert.equal(rights().isLead, false, 'Adminlevel ersetzt die Teamleitung');
        db.close();
        console.log('PASS: Rechte schliessen sich aus, alte Datenbank wird nachgeruestet');

        // --- Hauptprogramm ---
        let isLead = true;
        const context = vm.createContext({ adminSessionUnlocked: false, adminSessionSource: null, leadSessionActive: true,
            getOwnAccountRights: async () => ({ isLead }), createUserError: m => Object.assign(new Error(m), { isUserError: true }) });
        for (const name of ['clearAdminSession', 'requireAdminSession', 'requireElevatedSession', 'hasElevatedSession']) {
            vm.runInContext(main.match(new RegExp(`(?:async )?function ${name}\\(\\) \\{[\\s\\S]*?\\n\\}`))[0], context);
        }
        await context.requireElevatedSession();
        await assert.rejects(() => context.requireAdminSession(), /Admin Level/, 'keine Einstellungen');
        isLead = false;
        await assert.rejects(() => context.requireElevatedSession(), /entfernt/);
        assert.equal(context.leadSessionActive, false);
        assert.equal(await context.hasElevatedSession(), false);
        // Netzstoerung ist kein "keine Rechte"
        context.leadSessionActive = true;
        context.getOwnAccountRights = async () => { throw new Error('disk I/O error'); };
        await assert.rejects(() => context.hasElevatedSession(), /disk I\/O/);
        const channel = name => main.match(new RegExp(`ipcMain\\.handle\\('${name}'[\\s\\S]*?\\n\\}\\)?;`))[0];
        for (const name of ['db:deleteDataset', 'db:deleteEntry', 'trash:restore', 'db:renameBarcode',
            'db:saveStammdaten', 'db:importEntries', 'db:replaceEntriesWithImport',
            'db:getMeasurementTemplates', 'db:getMeasurementReport', 'db:exportMeasurementsCsv', 'config:setBarcodeMirrorField',
            'config:setTimeTrackingManualOnly', 'time:getSummary', 'time:closePeriod', 'time:deletePeriod', 'time:exportCsv']) {
            assert.ok(channel(name).includes('requireElevatedSession'), name);
        }
        for (const name of ['db:setTitleMarker', 'db:updateStammdatenFieldSettings', 'accounts:setIsLead', 'config:setReportSettings', 'backup:runNow', 'config:setTimeTrackingMode', 'chat:clear']) {
            assert.ok(!channel(name).includes('requireElevatedSession'), name + ' bleibt Admins vorbehalten');
        }
        console.log('PASS: Startseite erlaubt, Einstellungen gesperrt, Entzug wirkt sofort');

        // --- Oberflaeche ---
        const win = new BrowserWindow({ width: 1300, height: 900, show: false, webPreferences: {
            preload: path.join(__dirname, 'lead-role-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
        // Genau der Ladeaufruf aus main.js: Die Version muss aus package.json kommen, hell und dunkel.
        const { version } = require('../package.json');
        const load = main.match(/    win\.loadFile\('workflow-manager\.html'.*/)[0];
        for (const dark of [true, false]) {
            let options;
            vm.runInNewContext(load, { win: { loadFile: (file, o) => { options = o; } }, RUNNING_APP_VERSION: version, isDarkModePreferred: () => dark });
            await win.loadFile(path.join(root, 'workflow-manager.html'), { query: { ...options.query } });
            await wait(dark ? 1000 : 2500);
            assert.deepEqual(await win.webContents.executeJavaScript(
                "[document.getElementById('appVersionText').textContent, new URLSearchParams(location.search).get('theme')]"), ['v' + version, dark ? 'dark' : null]);
        }
        console.log('PASS: Versionsnummer kommt aus package.json');
        const state = await win.webContents.executeJavaScript(`(async () => {
            const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
            const shown = id => !$(id).classList.contains('hidden');
            await performLoadDataset((await window.electronAPI.db.getAllBarcodes()).data[0]);
            const look = () => ['leadLevelBtn', 'adminLevelBtn', 'settingsBtn', 'deleteDatasetBtn', 'deleteEntryBtn', 'trashBtn', 'importBtn'].map(shown);
            const on = look();
            switchView('admin');
            const inSettings = shown('view-admin');
            if ($('admin_barcode_mirror_select').disabled) throw new Error('Kennung-Uebernahme fuer die Teamleitung gesperrt');
            promptDeleteDataset();
            const confirm = () => !$('deleteDatasetConfirmBtn').disabled;
            const empty = confirm();
            $('delete_dataset_confirm').value = ' ok '; updateDeleteDatasetState();
            const typed = confirm();
            closeDeleteDatasetModal();
            await toggleLeadLevel(); await sleep(200);
            const off = look();
            promptDeleteDataset();
            const modalWhenOff = shown('deleteDatasetModal');
            // Einstellungen: Zahnrad fragt nach dem Admin-Kennwort, wie bei allen ohne Adminlevel.
            checkAdminAccess();
            const asksPassword = shown('passwordModal');
            $('pw_input').value = 'geheim'; await loginAdmin(); await sleep(200);
            const asAdmin = [shown('view-admin'), ...look().slice(0, 3)];
            await toggleAdminLevel(); await sleep(300);
            const back = [shown('view-admin'), ...look()];
            // Teamleitung sieht Master-Schritte und darf ihren Status aendern
            const master = { role: 'master' };
            const calls = [...window.leadCalls];
            await toggleLeadLevel(); await sleep(200);
            hideMasterEntries = true; masterStatusRequiresAdmin = true;
            if (!isEntryHidden(master) || !isMasterStatusLocked(master)) throw new Error('ohne Teamleitung nicht gesperrt');
            await toggleLeadLevel(); await sleep(200);
            if (isEntryHidden(master) || isMasterStatusLocked(master)) throw new Error('Master-Schritte fuer die Teamleitung gesperrt');
            // Zahnrad im Fenster "Zeiten"
            timeTrackingEnabled = true; applyTimeTrackingUI();
            await openMyTimesModal();
            const gear = shown('timeAdminBtn');
            openTimeAdminModal(); await sleep(300);
            const manage = shown('timeAdminModal') && !!$('adminTimePeriodSelect').options.length;
            closeTimeAdminModal();
            await toggleLeadLevel(); await sleep(200);
            const gearOff = shown('timeAdminBtn');
            const frame = $('leadLevelBtn').classList.contains('bg-slate-700');
            closeMyTimesModal();
            await toggleLeadLevel(); await sleep(200);
            hideMasterEntries = false; masterStatusRequiresAdmin = false;
            const time = [gear, manage, gearOff, frame];
            return { time, on, inSettings, empty, typed, off, modalWhenOff, asksPassword, asAdmin, back, calls };
        })()`);
        assert.deepEqual(state, {
            time: [true, true, false, true],
            on: [true, false, true, true, true, true, true], inSettings: false, empty: false, typed: true,
            off: [true, false, true, false, false, false, false], modalWhenOff: false,
            asksPassword: true, asAdmin: [true, false, true, true], back: [false, true, false, true, true, true, true, true], calls: [false, true]
        });
        console.log('PASS: Kopfzeile, ausgeblendetes Loeschen und OK-Bestaetigung');

        // --- Eigenes Konto umstellen (Einstellungen > Nutzerkonten) ---
        const swap = await win.webContents.executeJavaScript(`(async () => {
            const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
            const shown = id => !$(id).classList.contains('hidden');
            const own = { id: 1, username: 'vorschau', can_write: 1, is_admin: 1, is_lead: 0 };
            const stub = window.electronAPI;
            const accounts = { list: async () => ({ success: true, data: [{ ...own }] }),
                setIsLead: async (u, v) => { own.is_lead = +v; if (v) own.is_admin = 0; return { success: true, data: { currentSessionLocked: v } }; },
                setIsAdmin: async (u, v) => { own.is_admin = +v; if (v) own.is_lead = 0; return { success: true, data: { currentSessionLocked: !v } }; } };
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'accounts' ? accounts : stub[p] });
            const box = role => document.querySelector('#userAccountsList input[data-role="' + role + '"]');
            const settings = async () => { isLeadAccount = false; onAdminLevelActivated(); switchView('admin'); await loadUserAccounts(); await sleep(100); };
            const look = () => [shown('view-main'), shown('view-admin'), shown('leadLevelBtn'), shown('adminLevelBtn'), isAdminLevelActive, isAdminLoggedIn];
            await settings();
            const free = !box('lead').disabled && !box('admin').disabled;
            box('lead').click(); await sleep(200);
            const toLead = [look(), own.is_admin, own.is_lead];
            // Ungespeicherte Einstellungen: erst fragen, nichts umstellen
            own.is_admin = 1; own.is_lead = 0; await settings();
            const realDirty = getDirtySettingsSections; getDirtySettingsSections = () => [{ title: 'Test' }];
            box('lead').click(); await sleep(200);
            const asked = [shown('settingsUnsavedModal'), own.is_lead, box('lead').checked];
            $('settingsUnsavedModal').classList.add('hidden'); getDirtySettingsSections = realDirty;
            box('admin').click(); await sleep(200);
            const toNormal = [look(), own.is_admin];
            return { free, toLead, asked, toNormal };
        })()`);
        assert.deepEqual(swap, {
            free: true, toLead: [[true, false, true, false, true, false], 0, 1],
            asked: [true, 0, false], toNormal: [[true, false, false, true, false, false], 0]
        });
        console.log('PASS: Eigenes Adminlevel direkt gegen Teamleitung tauschen');
    } catch (err) { console.error(err); code = 1; }
    app.exit(code);
});
