const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Database = require('better-sqlite3-multiple-ciphers');
const dbFunctions = require('../db');

const html = fs.readFileSync(path.join(__dirname, '../workflow-manager.html'), 'utf8');
const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8');
function rendererFunction(name) {
    const match = html.match(new RegExp(`        (?:async )?function ${name}\\(`));
    assert.ok(match, name);
    const end = html.indexOf('\n        }', match.index);
    return html.slice(match.index, end + '\n        }'.length);
}

app.whenReady().then(async () => {
    const db = new Database(':memory:');
    let win;
    try {
        // Production schema, isolated in memory: no application data or login used.
        const schema = fs.readFileSync(path.join(__dirname, '../db.js'), 'utf8');
        for (const table of ['time_periods', 'time_entries', 'time_bookings']) {
            db.exec(schema.match(new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\([\\s\\S]*?\\);`))[0]);
        }
        db.exec(`INSERT INTO time_periods (id, name, started_at, closed_at) VALUES
            (1, 'Alt', '2026-08-01', '2026-09-01'), (2, 'Aktuell', '2026-09-01', NULL);
            INSERT INTO time_entries (id, entry_id, username, period_id, minutes, created_at, updated_at) VALUES
            (1, 10, 'alice', 1, 60, '2026-08-10', '2026-08-10'),
            (2, 10, 'alice', 2, 20, '2026-09-02', '2026-09-02'),
            (3, 10, 'bob', 2, 35, '2026-09-03', '2026-09-03'),
            (4, 11, 'bob', 2, 7, '2026-09-03', '2026-09-03');`);
        assert.deepEqual((await dbFunctions.getTotalTimeForEntries(db, [10, 10, 11, 12])).rows,
            [{ entry_id: 10, total_minutes: 115 }, { entry_id: 11, total_minutes: 7 }]);
        assert.deepEqual((await dbFunctions.getTotalTimeForEntries(db, [])).rows, []);
        assert.equal((await dbFunctions.getEntryTimeBookings(db, 10)).totalMinutes, 115);
        assert.equal((await dbFunctions.getEntryTimeBookings(db, 10, 2)).totalMinutes, 55);
        assert.equal((await dbFunctions.getEntryTimeBookings(db, 12)).rows.length, 0);
        await assert.rejects(dbFunctions.updateTimeEntryById(db, 1, 99), /abgeschlossen/);
        await assert.rejects(dbFunctions.deleteTimeEntryById(db, 1), /abgeschlossen/);
        await dbFunctions.updateTimeEntryById(db, 2, 25);
        assert.equal((await dbFunctions.getEntryTimeBookings(db, 10)).totalMinutes, 120);
        await dbFunctions.deleteTimeEntryById(db, 3);
        assert.equal((await dbFunctions.getEntryTimeBookings(db, 10)).totalMinutes, 85);
        await assert.rejects(dbFunctions.deleteTimeEntryById(db, 999), /nicht gefunden/);
        console.log('PASS: database totals, filters, corrections, deletion and closed periods');

        // "Meine Zeiten" nach Kalenderzeitraum: ueber Abrechnungszeitraeume
        // hinweg, nur eigene Buchungen, Grenze [von, bis) auf updated_at.
        db.exec('CREATE TABLE IF NOT EXISTS entries (id INTEGER PRIMARY KEY, barcode TEXT, title TEXT)');
        db.exec(`INSERT INTO time_entries (id, entry_id, username, period_id, minutes, created_at, updated_at) VALUES
            (20, 30, 'carol', 1, 40, '2026-08-30T08:00:00.000Z', '2026-08-31T22:59:59.999Z'),
            (21, 31, 'carol', 2, 15, '2026-09-01T06:00:00.000Z', '2026-09-01T06:00:00.000Z'),
            (22, 32, 'carol', 2, 5, '2026-09-02T10:00:00.000Z', '2026-09-02T10:00:00.000Z'),
            (23, 30, 'dave', 2, 99, '2026-09-01T07:00:00.000Z', '2026-09-01T07:00:00.000Z');`);
        const range = await dbFunctions.getOwnTimeEntriesInRange(db, 'carol', '2026-08-31T22:00:00.000Z', '2026-09-01T22:00:00.000Z');
        assert.deepEqual(range.rows.map(r => r.id), [21, 20]);
        assert.equal(range.totalMinutes, 55);
        assert.deepEqual(range.rows.map(r => [r.period_name, r.period_open]), [['Aktuell', 1], ['Alt', 0]]);
        assert.equal(range.rows[1].created_at, '2026-08-30T08:00:00.000Z');
        assert.equal((await dbFunctions.getOwnTimeEntriesInRange(db, 'carol', '2026-09-02T10:00:00.000Z', '2026-09-03T00:00:00.000Z')).totalMinutes, 5);
        assert.equal((await dbFunctions.getOwnTimeEntriesInRange(db, 'carol', '2026-09-01T00:00:00.000Z', '2026-09-02T10:00:00.000Z')).totalMinutes, 15);
        await assert.rejects(dbFunctions.getOwnTimeEntriesInRange(db, 'carol', '2026-09-02', '2026-09-03T00:00:00.000Z'), /Ungültiger Kalenderzeitraum/);
        await assert.rejects(dbFunctions.getOwnTimeEntriesInRange(db, 'carol', '2026-09-03T00:00:00.000Z', '2026-09-02T00:00:00.000Z'), /Startdatum/);
        assert.ok((await dbFunctions.getOwnTimeEntries(db, 'carol', 2)).rows.every(r => r.created_at && r.updated_at));
        console.log('PASS: own times by calendar range across billing periods');

        // Einzelbuchungen: Summe in time_entries bleibt synchron, Abgleich mit
        // direkt geaenderten Summen (Admin/aeltere Version), Zeitstempel.
        db.exec(`INSERT INTO entries (id, barcode, title) VALUES (40, 'B40', 'Schritt'), (41, 'B41', 'Anderer')`);
        const agg = (entryId, periodId = 2) => db.prepare("SELECT id, minutes FROM time_entries WHERE entry_id = ? AND username = 'eve' AND period_id = ?").get(entryId, periodId);
        const b1 = await dbFunctions.addOwnTimeBooking(db, { entryId: 40, username: 'Eve', minutes: 30 });
        const b2 = await dbFunctions.addOwnTimeBooking(db, { entryId: 40, username: 'eve', minutes: 15, workAt: '2026-09-05T08:00:00.000Z' });
        assert.equal(agg(40).minutes, 45);
        let own = await dbFunctions.getOwnEntryBookings(db, 40, 'eve');
        assert.deepEqual(own.rows.map(r => [r.id, r.minutes, r.source]), [[b1.id, 30, 'booking'], [b2.id, 15, 'booking']]);
        assert.equal(own.rows[1].work_at, '2026-09-05T08:00:00.000Z');
        assert.ok(own.rows[1].created_at > own.rows[1].work_at, 'Erfassungszeitpunkt muss unabhaengig vom gewaehlten Zeitstempel gespeichert werden.');
        assert.equal(own.totalMinutes, 45);
        assert.equal(own.openPeriodMinutes, 45);
        await assert.rejects(dbFunctions.addOwnTimeBooking(db, { entryId: 40, username: 'eve', minutes: 5, workAt: new Date(Date.now() + 86400000).toISOString() }), /Zukunft/);
        await assert.rejects(dbFunctions.addOwnTimeBooking(db, { entryId: 40, username: 'eve', minutes: 5, workAt: '2026-09-05' }), /Ungültiger Zeitstempel/);
        await assert.rejects(dbFunctions.addOwnTimeBooking(db, { entryId: 40, username: 'eve', minutes: 0 }), /mindestens 1 Minute/);
        await assert.rejects(dbFunctions.addOwnTimeBooking(db, { entryId: 999, username: 'eve', minutes: 5 }), /nicht gefunden/);
        await dbFunctions.updateOwnTimeBooking(db, { id: b2.id, username: 'eve', minutes: 20 });
        assert.equal(agg(40).minutes, 50);
        assert.equal((await dbFunctions.getOwnEntryBookings(db, 40, 'eve')).rows[1].work_at, '2026-09-05T08:00:00.000Z', 'Zeitstempel darf ohne Angabe nicht veraendert werden.');
        await assert.rejects(dbFunctions.updateOwnTimeBooking(db, { id: b2.id, username: 'frank', minutes: 1 }), /anderen Nutzer/);
        await assert.rejects(dbFunctions.deleteOwnTimeBooking(db, { id: b2.id, username: 'frank' }), /anderen Nutzer/);
        // Aeltere App-Version aendert nur die Summe -> Ausgleichsbuchung.
        db.prepare('UPDATE time_entries SET minutes = 80 WHERE id = ?').run(agg(40).id);
        own = await dbFunctions.getOwnEntryBookings(db, 40, 'eve');
        assert.equal(own.totalMinutes, 80);
        assert.ok(own.rows.some(r => r.source === 'correction' && r.minutes === 30));
        // Admin-Korrektur der Summe -> negative Ausgleichsbuchung, Summe stimmt.
        await dbFunctions.updateTimeEntryById(db, agg(40).id, 60);
        own = await dbFunctions.getOwnEntryBookings(db, 40, 'eve');
        assert.equal(own.totalMinutes, 60);
        assert.ok(own.rows.some(r => r.source === 'correction' && r.minutes === -20));
        await dbFunctions.deleteOwnTimeBooking(db, { id: b1.id, username: 'eve' });
        assert.equal(agg(40).minutes, 30);
        // Kalenderzeitraum nach Zeitstempel der Buchung.
        const rangeB = await dbFunctions.getOwnTimeBookingsInRange(db, 'eve', '2026-09-05T00:00:00.000Z', '2026-09-06T00:00:00.000Z');
        assert.deepEqual(rangeB.rows.map(r => [r.id, r.minutes, r.barcode, r.period_open]), [[b2.id, 20, 'B40', 1]]);
        // Der Zeitstempel bestimmt den Abrechnungszeitraum: in abgeschlossene
        // Zeitraeume (oder davor) kann nicht gebucht werden.
        await assert.rejects(dbFunctions.addOwnTimeBooking(db, { entryId: 40, username: 'eve', minutes: 5, workAt: '2026-08-15T08:00:00.000Z' }), /abgeschlossenen Abrechnungszeitraum „Alt“/);
        await assert.rejects(dbFunctions.addOwnTimeBooking(db, { entryId: 40, username: 'eve', minutes: 5, workAt: '2026-07-01T08:00:00.000Z' }), /vor dem laufenden Abrechnungszeitraum/);
        await assert.rejects(dbFunctions.updateOwnTimeBooking(db, { id: b2.id, username: 'eve', minutes: 20, workAt: '2026-08-20T08:00:00.000Z' }), /abgeschlossenen/);
        assert.equal((await dbFunctions.getOwnEntryBookings(db, 40, 'eve')).bookableFrom, '2026-09-01');
        const byPeriod = await dbFunctions.getOwnTimeBookingsForPeriod(db, 'eve', 2);
        assert.ok(byPeriod.rows.length > 0 && byPeriod.rows.every(r => r.period_id === 2 && r.work_at && r.created_at));
        assert.equal(byPeriod.totalMinutes, agg(40).minutes);
        assert.equal(byPeriod.editable, true);
        assert.equal((await dbFunctions.getOwnTimeBookingsForPeriod(db, 'eve', 1)).editable, false);
        assert.equal(agg(40).minutes, 30, 'abgelehnte Buchungen nicht gespeichert');
        // Summe ohne Einzelbuchungen (bisherige Erfassung) -> 'legacy'.
        db.exec(`INSERT INTO time_entries (entry_id, username, period_id, minutes, created_at, updated_at) VALUES
            (41, 'eve', 2, 12, '2026-09-04T09:00:00.000Z', '2026-09-04T09:00:00.000Z'),
            (40, 'eve', 1, 9, '2026-08-20T09:00:00.000Z', '2026-08-20T09:00:00.000Z')`);
        const legacy = await dbFunctions.getOwnEntryBookings(db, 41, 'eve');
        assert.deepEqual(legacy.rows.map(r => [r.minutes, r.source, r.work_at]), [[12, 'legacy', '2026-09-04T09:00:00.000Z']]);
        own = await dbFunctions.getOwnEntryBookings(db, 40, 'eve');
        assert.equal(own.totalMinutes, 39);
        assert.equal(own.openPeriodMinutes, 30);
        const closedBooking = own.rows.find(r => r.period_id === 1);
        assert.equal(closedBooking.period_open, 0);
        await assert.rejects(dbFunctions.updateOwnTimeBooking(db, { id: closedBooking.id, username: 'eve', minutes: 1 }), /abgeschlossen/);
        await assert.rejects(dbFunctions.deleteOwnTimeBooking(db, { id: closedBooking.id, username: 'eve' }), /abgeschlossen/);
        // Summe entfernt (z.B. aeltere Version setzt 0) -> Einzelbuchungen weg.
        db.prepare('DELETE FROM time_entries WHERE id = ?').run(agg(41).id);
        assert.equal((await dbFunctions.getOwnEntryBookings(db, 41, 'eve')).rows.length, 0);
        // Alle Buchungen entfernt -> Summe entfernt; negative Summe abgelehnt.
        const rest = (await dbFunctions.getOwnEntryBookings(db, 40, 'eve')).rows.filter(r => r.period_id === 2);
        // 20 + 30 - 20: ohne die 20er-Buchung bleiben 10, ohne zusaetzlich die
        // +30-Korrektur waeren es -20 -> abgelehnt.
        await dbFunctions.deleteOwnTimeBooking(db, { id: b2.id, username: 'eve' });
        assert.equal(agg(40).minutes, 10);
        await assert.rejects(dbFunctions.deleteOwnTimeBooking(db, { id: rest.find(r => r.minutes === 30 && r.source === 'correction').id, username: 'eve' }), /negativ/);
        assert.equal(agg(40).minutes, 10, 'Abgelehnte Aenderung muss vollstaendig zurueckgerollt werden.');
        await dbFunctions.updateTimeEntryById(db, agg(40).id, 0);
        assert.equal(agg(40), undefined);
        assert.equal((await dbFunctions.getOwnEntryBookings(db, 40, 'eve')).openPeriodMinutes, 0);
        console.log('PASS: single bookings with timestamps stay in sync with totals');

        const handlers = {};
        let currentAccount = { username: 'alice', is_admin: 1 };
        let accountLookupError = null;
        const testDbFunctions = {
            ...dbFunctions,
            getAccount: async () => {
                if (accountLookupError) throw accountLookupError;
                return currentAccount;
            },
            setAccountIsAdmin: async (_accountsDb, username, isAdmin) => {
                currentAccount = { username, is_admin: isAdmin ? 1 : 0 };
            }
        };
        // Rechte kommen aus userRights.js (siehe account-rights.js), hier nur nachgestellt.
        const rightsOf = account => ({ isAdmin: !!(account && account.is_admin), canWrite: true, confirmed: !!account });
        const context = vm.createContext({ db, dbFunctions: testDbFunctions, accountsDb: {},
            getOwnAccountRights: async () => rightsOf(await testDbFunctions.getAccount()),
            requireAccount: async () => currentAccount,
            assertNotLastAdmin: async () => {},
            saveAccountRights: async () => {},
            loggedInUsername: 'alice', loggedInIsAdminAccount: true,
            adminSessionUnlocked: false, adminSessionSource: null, leadSessionActive: false,
            createUserError: message => new Error(message),
            safeDbCall: async fn => { try { return { success: true, data: await fn() }; }
                catch (error) { return { success: false, error: error.message }; } },
            ipcMain: { handle: (name, fn) => { handlers[name] = fn; } } });
        for (const name of ['clearAdminSession', 'refreshLoggedInAdminAccountStatus', 'requireAdminSession', 'requireElevatedSession', 'hasElevatedSession']) {
            vm.runInContext(main.match(new RegExp(`(?:async )?function ${name}\\(\\) \\{[\\s\\S]*?\\n\\}`))[0], context);
        }
        vm.runInContext(main.match(/ipcMain\.handle\('admin:autoUnlock'[\s\S]*?\n\}\);/)[0], context);
        vm.runInContext(main.match(/ipcMain\.handle\('accounts:setIsAdmin'[\s\S]*?\n\}\);/)[0], context);
        for (const channel of ['adminUpdateEntry', 'adminDeleteEntry', 'getTotalForEntries', 'getEntryBookings']) {
            vm.runInContext(main.match(new RegExp(`ipcMain.handle\\('time:${channel}'[\\s\\S]*?\\n\\}\\);`))[0], context);
        }
        for (const [channel, args] of [['adminUpdateEntry', { id: 2, minutes: 9 }],
            ['adminDeleteEntry', 2], ['getTotalForEntries', [10]], ['getEntryBookings', { entryId: 10 }]]) {
            assert.equal((await handlers[`time:${channel}`]({}, args)).success, false, channel);
        }
        context.adminSessionUnlocked = true;
        context.adminSessionSource = 'password';
        assert.equal((await handlers['time:getEntryBookings']({}, { entryId: 10, onlyCurrentPeriod: true })).data.totalMinutes, 25);
        assert.equal((await handlers['time:getTotalForEntries']({}, [10])).data.rows[0].total_minutes, 85);
        // Slave-Zeitsumme an automatischen Master-Meldungen nur mit Admin Level.
        vm.runInContext(main.match(/async function stripSlaveMinutesUnlessAdmin\([\s\S]*?\n\}/)[0], context);
        context.isMasterHiddenInHistory = async () => false;
        for (const channel of ['getGlobalActivity', 'getStatusHistory', 'getLatestActivityForBarcode']) {
            vm.runInContext(main.match(new RegExp(`ipcMain.handle\\('db:${channel}'[\\s\\S]*?\\n\\}\\);`))[0], context);
        }
        context.dbFunctions.getGlobalActivity = async () => [{ entry_id: 1, slave_minutes: 95, entry_minutes: 40 }];
        context.dbFunctions.getStatusHistory = async () => [{ entry_id: 1, slave_minutes: 95 }];
        context.dbFunctions.getLatestActivityForBarcode = async () => ({ entry_id: 1, slave_minutes: 95 });
        assert.equal((await handlers['db:getGlobalActivity']()).data[0].slave_minutes, 95); assert.equal((await handlers['db:getGlobalActivity']()).data[0].entry_minutes, 40);
        context.adminSessionUnlocked = false;
        context.adminSessionSource = null;
        assert.equal((await handlers['db:getGlobalActivity']()).data[0].slave_minutes, null); assert.equal((await handlers['db:getGlobalActivity']()).data[0].entry_minutes, null);
        assert.equal((await handlers['db:getStatusHistory']({}, 1)).data[0].slave_minutes, null);
        assert.equal((await handlers['db:getLatestActivityForBarcode']({}, 'A')).data.slave_minutes, null);
        assert.equal((await handlers['db:getLatestActivityForBarcode']({}, 'A')).data.entry_id, 1);
        context.adminSessionUnlocked = true;
        context.adminSessionSource = 'password';
        console.log('PASS: production IPC handlers deny non-admin access and allow admin reads');

        // Konto-basierte Freigabe wird live geprueft; die Kennwort-Freigabe
        // bleibt davon bewusst unabhaengig.
        context.adminSessionUnlocked = false;
        context.adminSessionSource = null;
        currentAccount = { username: 'alice', is_admin: 1 };
        assert.equal((await handlers['admin:autoUnlock']()).success, true);
        assert.equal(context.adminSessionSource, 'account');

        currentAccount = { username: 'alice', is_admin: 0 };
        assert.equal((await handlers['time:getTotalForEntries']({}, [10])).success, false);
        assert.equal(context.adminSessionUnlocked, false);
        assert.equal(context.adminSessionSource, null);

        currentAccount = null; // geloeschtes Konto darf nicht reaktivieren
        assert.equal((await handlers['admin:autoUnlock']()).success, false);

        currentAccount = { username: 'alice', is_admin: 1 }; // Hochstufung wirkt ohne Neustart
        assert.equal((await handlers['admin:autoUnlock']()).success, true);

        accountLookupError = new Error('accounts.sqlite nicht erreichbar');
        assert.equal((await handlers['admin:autoUnlock']()).success, false);
        assert.equal(context.adminSessionUnlocked, false);
        accountLookupError = null;

        context.adminSessionUnlocked = true;
        context.adminSessionSource = 'password';
        currentAccount = { username: 'alice', is_admin: 0 };
        assert.equal((await handlers['time:getTotalForEntries']({}, [10])).success, true);

        currentAccount = { username: 'alice', is_admin: 1 };
        const passwordDemotion = await handlers['accounts:setIsAdmin']({}, { username: 'alice', isAdmin: false });
        assert.equal(passwordDemotion.data.currentSessionLocked, false);
        assert.equal(context.adminSessionUnlocked, true);
        assert.equal(context.adminSessionSource, 'password');

        currentAccount = { username: 'alice', is_admin: 1 };
        context.loggedInIsAdminAccount = true;
        context.adminSessionUnlocked = true;
        context.adminSessionSource = 'account';
        const accountDemotion = await handlers['accounts:setIsAdmin']({}, { username: 'alice', isAdmin: false });
        assert.equal(accountDemotion.data.currentSessionLocked, true);
        assert.equal(context.adminSessionUnlocked, false);
        assert.equal(context.adminSessionSource, null);
        console.log('PASS: account admin role is live-checked and password sessions stay independent');

        win = new BrowserWindow({ show: false, webPreferences: { contextIsolation: true, nodeIntegration: false } });
        await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '')));
        const functions = ['formatMinutes', 'refreshOwnTimesCache', 'refreshAdminTotalTimesCache',
            'openAdminTimeEntryModal', 'closeAdminTimeEntryModal', 'loadAdminEntryTimeBookings',
            'saveAdminEntryTimeRow', 'deleteAdminEntryTimeRow', 'confirmDeleteAdminEntryTimeRow'];
        const result = await win.webContents.executeJavaScript(`(async () => {
            let timeTrackingEnabled = true, isAdminLevelActive = true;
            let currentDataset = { eintraege: [{ id: 10, title: 'Montage' }] };
            let ownTimesByEntryId = {}, adminTotalTimesByEntryId = {}, timeEntryAdminModalEntryId = null;
            let adminTotalTimesRequestId = 0, adminEntryTimeBookingsRequestId = 0;
            const showToast = () => {}, renderList = () => {};
            const escapeForDisplay = text => String(text).replaceAll('&', '&amp;').replaceAll('<', '&lt;');
            const check = (value, message) => { if (!value) throw new Error(message); };
            const booking = (minutes, closed = false) => ({ success: true, data: { totalMinutes: minutes, rows: [{
                id: 2, username: '<Alice>', minutes, updated_at: '2026-09-02', period_name: 'Test',
                period_closed_at: closed ? '2026-09-03' : null }] } });
            window.electronAPI = { time: {
                getEntryBookings: async () => booking(25),
                getTotalForEntries: async () => ({ success: true, data: { rows: [{ entry_id: 10, total_minutes: 25 }] } }),
                getOwnEntries: async () => ({ success: true, data: { rows: [{ entry_id: 10, minutes: 25 }] } }),
                adminUpdateEntry: async () => ({ success: true }), adminDeleteEntry: async () => ({ success: true })
            } };
            ${functions.map(rendererFunction).join('\n')}
            await openAdminTimeEntryModal(10);
            check(document.querySelectorAll('.admin-entry-time-save').length === 1, 'Open booking must be editable');
            check(!document.querySelector('#timeEntryAdminTableBody alice'), 'Username must be escaped');
            window.electronAPI.time.getEntryBookings = async () => booking(60, true);
            await loadAdminEntryTimeBookings();
            check(!document.querySelector('.admin-entry-time-save'), 'Closed booking must be locked');
            const pending = [];
            window.electronAPI.time.getEntryBookings = () => new Promise(resolve => pending.push(resolve));
            const oldRequest = loadAdminEntryTimeBookings();
            document.getElementById('timeEntryAdminOnlyCurrentPeriod').checked = true;
            const newRequest = loadAdminEntryTimeBookings();
            pending[1](booking(25)); await newRequest;
            pending[0](booking(85)); await oldRequest;
            check(document.getElementById('timeEntryAdminTotal').textContent === formatMinutes(25), 'Late response overwrote selected period');
            const closingRequest = loadAdminEntryTimeBookings();
            closeAdminTimeEntryModal(); pending[2](booking(85)); await closingRequest;
            check(document.getElementById('timeEntryAdminTableBody').children.length === 0, 'Closed modal retains bookings');
            window.electronAPI.time.getEntryBookings = async () => booking(25);
            await openAdminTimeEntryModal(10);
            await saveAdminEntryTimeRow(2, '25');
            check(ownTimesByEntryId[10] === 25, 'Own time cache stale after admin correction');
            window.electronAPI.time.getOwnEntries = async () => ({ success: true, data: { rows: [] } });
            await deleteAdminEntryTimeRow(2);
            check(ownTimesByEntryId[10] === undefined, 'Own time cache stale after deletion');
            const totals = [];
            window.electronAPI.time.getTotalForEntries = () => new Promise(resolve => totals.push(resolve));
            const beforeLock = refreshAdminTotalTimesCache();
            isAdminLevelActive = false; await refreshAdminTotalTimesCache();
            totals[0]({ success: true, data: { rows: [{ entry_id: 10, total_minutes: 85 }] } }); await beforeLock;
            check(Object.keys(adminTotalTimesByEntryId).length === 0, 'Late response restored admin cache after logout');
            return 'PASS: Electron DOM rendering, escaping, period switching, modal close, cache refresh and logout';
        })()`);
        console.log(result);
    } finally {
        if (win) win.destroy();
        db.close();
    }
}).then(() => app.exit(0)).catch(error => { console.error(error); app.exit(1); });
