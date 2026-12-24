// Ende-zu-Ende-Test der Einzelbuchungen (Zeiterfassung):
// echte Datenbank (initDatabase inkl. Migrationen, verschluesselt, im
// Temp-Ordner), echte main.js-Handler (per vm geladen, auf dem echten ipcMain)
// und die echte Oberflaeche - Klicks im Buchungsfenster und in "Meine Zeiten".
// Keine Anwendungsdaten, kein Login, kein Netzlaufwerk.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const dbFunctions = require('../db');

const ROOT = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-time-bookings-'));
// Browser-Cache des Testfensters bleibt bis zum Prozessende gesperrt - daher
// ein fester, bei jedem Lauf wiederverwendeter Ordner statt eines neuen.
app.setPath('userData', path.join(os.tmpdir(), 'wm-time-bookings-test-userdata'));

const wait = (ms) => new Promise(r => setTimeout(r, ms));
const localInput = (date) => {
    const pad = (n) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS: ${name}`); };

app.whenReady().then(async () => {
    let db;
    let win;
    try {
        db = dbFunctions.initDatabase(path.join(tmpDir, 'test.sqlite'), 'a'.repeat(64));
        db.prepare(`INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld7, feld8, feld9, feld6, feld10)
                    VALUES ('TEST1', '', '', '', '', '', '', '', '', '', '')`).run();
        const insertEntry = db.prepare('INSERT INTO entries (id, barcode, title, status, sort_order, updated_at) VALUES (?, ?, ?, ?, ?, ?)');
        for (let i = 0; i < 11; i++) insertEntry.run(100 + i, 'TEST1', `Schritt ${i}`, 'Offen', i, new Date().toISOString());

        // Sitzungszustand, den sonst Login/Konten liefern.
        const state = { user: 'Eve', canWrite: true, admin: false, config: { timeTrackingManualTimestamp: false } };
        const context = vm.createContext({
            db, dbFunctions, ipcMain, console, fs,
            dialog: { showSaveDialog: async () => ({ canceled: false, filePath: path.join(tmpDir, 'export.csv') }) },
            getCurrentUsername: () => state.user,
            requireWriteAccess: async () => { if (!state.canWrite) throw new Error('Keine Schreibrechte - diese Änderung ist nicht erlaubt.'); },
            requireAdminSession: async () => { if (!state.admin) throw new Error('Admin Level erforderlich.'); },
            requireElevatedSession: async () => { if (!state.admin) throw new Error('Admin Level erforderlich.'); },
            loadConfigReadOnly: () => JSON.parse(JSON.stringify(state.config)),
            updateConfigAsAdmin: async (mutator) => {
                if (!state.admin) return { success: false, error: 'Admin Level erforderlich.' };
                mutator(state.config);
                return { success: true };
            },
            safeDbCall: async (fn) => {
                try { return { success: true, data: await fn() }; } catch (error) { return { success: false, error: error.message }; }
            }
        });
        vm.runInContext(main.match(/function isManualTimestampAllowed\(\) \{[\s\S]*?\n\}/)[0], context);
        vm.runInContext(main.match(/function requireTimeUsername\(username\) \{[\s\S]*?\n\}/)[0], context);
        vm.runInContext(main.match(/const DEFAULT_STAMMDATEN_FIELD_LABELS = \{[\s\S]*?\n\};/)[0], context);
        vm.runInContext(main.match(/async function loadStammdatenFieldLabels\(\) \{[\s\S]*?\n\}/)[0], context);
        for (const channel of ['time:getOwnBookingsForEntry', 'time:addOwnBooking', 'time:updateOwnBooking', 'time:deleteOwnBooking',
            'time:getOwnBookingsInRange', 'time:getOwnEntries', 'time:updateOwnEntry', 'time:listPeriods',
            'time:getTotalForEntries', 'time:getEntryBookings', 'config:setTimeTrackingManualTimestamp',
            'time:listUsers', 'time:getUserEntries', 'time:getUserBookingsInRange',
            'time:getOwnBookingsForPeriod', 'time:getUserBookingsForPeriod', 'time:exportCsv']) {
            const escaped = channel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            vm.runInContext(main.match(new RegExp(`ipcMain\\.handle\\('${escaped}'[\\s\\S]*?\\n\\}\\);`))[0], context);
        }

        const agg = (entryId) => db.prepare("SELECT minutes FROM time_entries WHERE entry_id = ? AND username = 'eve' AND period_id = (SELECT id FROM time_periods WHERE closed_at IS NULL)").get(entryId);
        const bookings = (entryId) => db.prepare("SELECT * FROM time_bookings WHERE entry_id = ? AND username = 'eve' ORDER BY id").all(entryId);

        win = new BrowserWindow({ width: 1400, height: 900, show: false,
            webPreferences: { preload: path.join(__dirname, 'time-bookings-preload.js'), contextIsolation: false, sandbox: false } });
        const errors = [];
        win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(ROOT, 'workflow-manager.html'));
        await wait(2500);
        const page = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
        await page(`
            window.__toasts = [];
            showToast = (m) => window.__toasts.push(m);
            isAdminLevelActive = false; hasWriteAccess = true;
            window.__rows = () => [...document.querySelectorAll('#timeEntryTableBody tr')].map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
            window.__add = async (minutes, workAt) => {
                document.getElementById('timeEntryInput').value = String(minutes);
                if (workAt !== undefined) document.getElementById('timeEntryWorkAt').value = workAt;
                await addTimeBooking();
            };
            document.getElementById('barcodeInput').value = 'TEST1';
            await performLoadDataset('TEST1');
            await new Promise(r => setTimeout(r, 300));
            return true;`);
        // Der Admin-Status der Vorschau-Daten darf den Nutzer-Test nicht verfaelschen.
        await page('isAdminLevelActive = false; renderList(); return true;');

        // 1) Ohne "Zeitstempel manuell waehlen": kein Kalender, Buchungen addieren sich.
        let r = await page(`
            await openTimeEntryModal(101);
            return { workAt: !document.getElementById('timeEntryWorkAtWrap').classList.contains('hidden'),
                     empty: !document.getElementById('timeEntryEmptyMsg').classList.contains('hidden'),
                     addForm: !document.getElementById('timeEntryAddForm').classList.contains('hidden') };`);
        assert.deepEqual(r, { workAt: false, empty: true, addForm: true });
        const before = Date.now();
        r = await page(`await __add(30); await __add(15);
            return { rows: __rows(), period: document.getElementById('timeEntryPeriodTotal').textContent,
                     all: document.getElementById('timeEntryAllTotal').textContent, toasts: __toasts.slice(-2) };`);
        assert.equal(r.rows.length, 2);
        assert.equal(r.period, '45 Min');
        assert.equal(r.all, '45 Min');
        assert.deepEqual(r.toasts, ['Buchung gespeichert: 30 Min', 'Buchung gespeichert: 15 Min']);
        assert.equal(agg(101).minutes, 45, 'Summe in time_entries');
        let b = bookings(101);
        assert.equal(b.length, 2);
        assert.ok(b.every(x => x.source === 'booking' && x.work_at === x.created_at && Date.parse(x.created_at) >= before - 1000),
            'Ohne Option ist der Zeitstempel der Erfassungszeitpunkt');
        pass('Buchungen hinzufuegen ohne manuellen Zeitstempel (Kalender ausgeblendet, Summe 45)');

        // 2) Aendern und Entfernen ueber die Buttons in der Liste.
        r = await page(`
            const hintEl = document.getElementById('timeEntryUnsavedHint');
            const hintShown = () => !hintEl.classList.contains('hidden') && getComputedStyle(hintEl).visibility === 'visible';
            const row = [...document.querySelectorAll('#timeEntryTableBody tr')].find(tr => tr.querySelector('.booking-minutes').value === '15');
            const input = row.querySelector('.booking-minutes');
            const btn = row.querySelector('.booking-save');
            btn.style.transition = 'none'; // Farbe sofort lesbar
            const position = () => [input, btn, document.getElementById('timeEntryInput')].map(e => { const b = e.getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; });
            const before = position();
            const initial = { orange: btn.classList.contains('booking-save-dirty'), hint: hintShown() };
            input.value = '22'; input.dispatchEvent(new Event('input'));
            const changed = { orange: btn.classList.contains('booking-save-dirty'), hint: hintShown(), bg: getComputedStyle(btn).backgroundColor };
            const moved = JSON.stringify(position()) !== JSON.stringify(before);
            const pill = !!input.dirtyPill && input.dirtyPill.getBoundingClientRect().width > 20;
            input.value = '15'; input.dispatchEvent(new Event('input'));
            const reverted = { orange: btn.classList.contains('booking-save-dirty'), hint: hintShown() };
            input.value = '20'; input.dispatchEvent(new Event('input'));
            btn.click();
            await new Promise(r => setTimeout(r, 400));
            return { initial, changed, reverted, moved, pill, afterSave: hintShown(),
                     period: document.getElementById('timeEntryPeriodTotal').textContent, toast: __toasts.at(-1) };`);
        assert.deepEqual(r.initial, { orange: false, hint: false });
        assert.deepEqual(r.changed, { orange: true, hint: true, bg: 'rgb(249, 115, 22)' }, 'Speichern orange + Hinweis bei ungespeicherter Aenderung');
        assert.equal(r.moved, false, 'Hinweis verschiebt keine Felder');
        assert.equal(r.pill, true, 'Pille am geaenderten Minutenfeld');
        assert.deepEqual(r.reverted, { orange: false, hint: false }, 'alter Wert = keine Aenderung');
        assert.equal(r.afterSave, false, 'Hinweis nach dem Speichern weg');
        assert.deepEqual({ period: r.period, toast: r.toast }, { period: '50 Min', toast: 'Buchung geändert.' });
        assert.equal(agg(101).minutes, 50);
        r = await page(`
            const row = [...document.querySelectorAll('#timeEntryTableBody tr')].find(tr => tr.querySelector('.booking-minutes').value === '30');
            const del = row.querySelector('.booking-delete');
            del.click();
            const firstClick = del.textContent;
            await new Promise(r => setTimeout(r, 50));
            const stillTwo = document.querySelectorAll('#timeEntryTableBody tr').length;
            del.click();
            await new Promise(r => setTimeout(r, 400));
            return { firstClick, stillTwo, rows: __rows().length, period: document.getElementById('timeEntryPeriodTotal').textContent };`);
        assert.deepEqual(r, { firstClick: 'Wirklich?', stillTwo: 2, rows: 1, period: '20 Min' });
        assert.equal(agg(101).minutes, 20);
        r = await page(`document.getElementById('timeEntryInput').value = '0'; await addTimeBooking(); return __toasts.at(-1);`);
        assert.equal(r, 'Bitte eine Zeit von mindestens 1 Minute eingeben.');
        assert.equal(agg(101).minutes, 20);
        pass('Aendern, Entfernen (zweiter Klick bestaetigt) und Eingabepruefung');

        // 3) Option nur mit Admin Level schaltbar; danach Kalender + eigener Zeitstempel.
        r = await page(`await setTimeTrackingManualTimestamp(true); return __toasts.at(-1);`);
        assert.equal(r, 'Admin Level erforderlich.');
        assert.equal(state.config.timeTrackingManualTimestamp, false);
        state.admin = true;
        r = await page(`isAdminLevelActive = true; await setTimeTrackingManualTimestamp(true);
            return { toast: __toasts.at(-1), checked: document.getElementById('admin_time_tracking_manual_timestamp').checked };`);
        assert.deepEqual(r, { toast: 'Zeitstempel können jetzt manuell gewählt werden.', checked: true });
        assert.equal(state.config.timeTrackingManualTimestamp, true);
        state.admin = false;
        await page('isAdminLevelActive = false; return true;');

        const chosen = new Date(); chosen.setDate(chosen.getDate() - 6); chosen.setHours(9, 30, 0, 0);
        r = await page(`closeTimeEntryModal(); await openTimeEntryModal(101);
            const visible = !document.getElementById('timeEntryWorkAtWrap').classList.contains('hidden');
            const prefilled = document.getElementById('timeEntryWorkAt').value;
            await __add(25, '${localInput(chosen)}');
            return { visible, prefilled, rows: __rows() };`);
        assert.equal(r.visible, true);
        assert.match(r.prefilled, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/, 'Kalender ist mit "jetzt" vorbelegt');
        b = bookings(101);
        const manual = b.find(x => x.minutes === 25);
        assert.equal(manual.work_at, chosen.toISOString(), 'gewaehlter Zeitstempel gespeichert');
        assert.ok(Date.parse(manual.created_at) > chosen.getTime() + 5 * 86400000, 'Erfassungszeitpunkt bleibt automatisch');
        const chosenDe = chosen.toLocaleString('de-DE', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        r = await page(`const row = [...document.querySelectorAll('#timeEntryTableBody tr')].find(tr => tr.querySelector('.booking-minutes').value === '25');
            return { workAt: row.querySelector('.booking-workat').value, created: row.children[1].textContent.trim() };`);
        assert.equal(r.workAt, localInput(chosen));
        assert.notEqual(r.created, chosenDe);
        assert.equal(agg(101).minutes, 45);
        pass('Zeitstempel manuell waehlen: nur Admin schaltet, Kalender sichtbar, Zeitstempel und Erfassungszeit getrennt');

        // 4) Zeitstempel einer Buchung aendern, Zukunft abgelehnt.
        const changed = new Date(chosen); changed.setDate(changed.getDate() - 1); changed.setHours(14, 5, 0, 0);
        r = await page(`const row = [...document.querySelectorAll('#timeEntryTableBody tr')].find(tr => tr.querySelector('.booking-minutes').value === '25');
            row.querySelector('.booking-workat').value = '${localInput(changed)}';
            row.querySelector('.booking-save').click(); await new Promise(r => setTimeout(r, 400)); return __toasts.at(-1);`);
        assert.equal(r, 'Buchung geändert.');
        assert.equal(bookings(101).find(x => x.minutes === 25).work_at, changed.toISOString());
        const future = new Date(Date.now() + 2 * 86400000);
        r = await page(`await __add(10, '${localInput(future)}'); return __toasts.at(-1);`);
        assert.equal(r, 'Der Zeitstempel der Buchung darf nicht in der Zukunft liegen.');
        assert.equal(agg(101).minutes, 45, 'abgelehnte Buchung nicht gespeichert');
        pass('Zeitstempel nachtraeglich aendern; Zeitstempel in der Zukunft abgelehnt');

        // 5) Admin schaltet die Option ab, waehrend das Fenster offen ist: der
        // Server ignoriert den mitgeschickten Zeitstempel.
        state.config.timeTrackingManualTimestamp = false;
        const old = new Date(Date.now() - 10 * 86400000);
        const t0 = Date.now();
        r = await page(`await __add(5, '${localInput(old)}');
            return { calendar: !document.getElementById('timeEntryWorkAtWrap').classList.contains('hidden') };`);
        const five = bookings(101).find(x => x.minutes === 5);
        assert.ok(Date.parse(five.work_at) >= t0 - 1000, 'Zeitstempel ohne Option = Erfassungszeit');
        assert.equal(r.calendar, false, 'Kalender verschwindet nach dem Neuladen');
        pass('Abgeschaltete Option wirkt sofort serverseitig, auch bei offenem Fenster');

        // 6) Aeltere App-Version aendert nur die Summe -> "Korrektur"; Summe ohne
        // Einzelbuchungen -> "bisherige Erfassung".
        db.prepare("UPDATE time_entries SET minutes = minutes + 40 WHERE entry_id = 101 AND username = 'eve'").run();
        const openPid = db.prepare('SELECT id FROM time_periods WHERE closed_at IS NULL').get().id;
        db.prepare(`INSERT INTO time_entries (entry_id, username, period_id, minutes, created_at, updated_at)
                    VALUES (102, 'eve', ?, 70, '2026-11-02T08:00:00.000Z', '2026-11-02T08:00:00.000Z')`).run(openPid);
        r = await page(`closeTimeEntryModal(); await openTimeEntryModal(101);
            const a = { rows: [...document.querySelectorAll('#timeEntryTableBody tr')].map(tr =>
                            tr.textContent.replace(/\s+/g, ' ').trim() + ' | ' + (tr.querySelector('.booking-minutes') || {}).value),
                        period: document.getElementById('timeEntryPeriodTotal').textContent };
            closeTimeEntryModal(); await openTimeEntryModal(102);
            return { a, b: __rows(), bPeriod: document.getElementById('timeEntryPeriodTotal').textContent };`);
        assert.ok(r.a.rows.some(t => t.includes('Korrektur') && t.endsWith('| 40')), 'Korrektur-Zeile ueber die Differenz von 40 Min');
        assert.equal(r.a.period, '1 Std 30 Min');
        assert.equal(r.b.length, 1);
        assert.ok(r.b[0].includes('bisherige Erfassung'));
        assert.equal(r.bPeriod, '1 Std 10 Min');
        assert.equal(bookings(101).reduce((s, x) => s + x.minutes, 0), agg(101).minutes);
        pass('Abgleich mit aelteren Versionen: Korrektur und bisherige Erfassung, Summen stimmen');

        // 7) Kachel zeigt die eigene Summe des laufenden Zeitraums.
        r = await page(`closeTimeEntryModal(); await refreshOwnTimesCache(); renderList(); await new Promise(r => setTimeout(r, 200));
            return [...document.querySelectorAll('[data-entry-id="101"] button')].map(x => x.textContent.trim()).find(t => /Std|Min/.test(t));`);
        assert.equal(r, '1 Std 30 Min');
        pass('Zeit-Button an der Kachel zeigt die Summe der eigenen Buchungen');

        // 8) "Meine Zeiten" im Kalendermodus: Einzelbuchungen nach Zeitstempel.
        const dayOf = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        r = await page(`await openMyTimesModal();
            document.getElementById('myTimesRangeFrom').value = '${dayOf(changed)}';
            document.getElementById('myTimesRangeTo').value = '${dayOf(changed)}';
            await applyMyTimesRange(); await new Promise(r => setTimeout(r, 300));
            const rows = [...document.querySelectorAll('#myTimesTableBody tr')].map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
            const headers = [...document.querySelectorAll('#myTimesModal thead th')].filter(th => !th.classList.contains('hidden')).map(th => th.textContent.trim());
            return { rows, headers, total: document.getElementById('myTimesTotal').textContent };`);
        assert.deepEqual(r.headers, ['Zeitstempel', 'Gebucht am', 'Kennung', 'Arbeitsschritt', 'Minuten', 'Entspricht']);
        assert.equal(r.rows.length, 1, 'nur die Buchung mit diesem Zeitstempel');
        assert.ok(r.rows[0].includes('Schritt 1') || r.rows[0].includes('Teil A'));
        assert.match(r.total, /^25 Min/);
        r = await page(`const input = document.querySelector('#myTimesTableBody input[type=number]');
            input.value = '35'; input.dispatchEvent(new Event('change')); await new Promise(r => setTimeout(r, 500));
            return document.getElementById('myTimesTotal').textContent;`);
        assert.match(r, /^35 Min/);
        assert.equal(bookings(101).find(x => x.work_at === changed.toISOString()).minutes, 35);
        assert.equal(agg(101).minutes, 100);
        pass('"Meine Zeiten" nach Kalenderzeitraum: Einzelbuchung nach Zeitstempel, aenderbar, Summe nachgefuehrt');

        // 8a) Kalenderzeitraum filtert und sortiert nach Zeitstempel, nicht nach
        // "Gebucht am": die nachgetragene Buchung (Zeitstempel vor Tagen, heute
        // gebucht) fehlt bei "nur heute" und steht bei "bis heute" ganz unten.
        r = await page(`
            const minutesOrder = () => [...document.querySelectorAll('#myTimesTableBody tr')].map(tr => {
                const td = tr.children[4]; const input = td.querySelector('input'); return input ? input.value : td.textContent.trim(); });
            document.getElementById('myTimesSortSelect').value = 'work_desc';
            document.getElementById('myTimesRangeFrom').value = '${dayOf(new Date())}';
            document.getElementById('myTimesRangeTo').value = '${dayOf(new Date())}';
            await applyMyTimesRange(); await new Promise(r => setTimeout(r, 300));
            const today = minutesOrder();
            document.getElementById('myTimesRangeFrom').value = '${dayOf(changed)}';
            await applyMyTimesRange(); await new Promise(r => setTimeout(r, 300));
            return { today, wide: minutesOrder() };`);
        const eveBookings = db.prepare("SELECT * FROM time_bookings WHERE username = 'eve'").all();
        const todayStart = new Date(); todayStart.setHours(0, 0, 0, 0);
        const byWorkDesc = (list) => [...list].sort((a, b) => (a.work_at !== b.work_at ? (a.work_at < b.work_at ? 1 : -1) : b.id - a.id)).map(x => String(x.minutes));
        assert.ok(!r.today.includes('35'), 'nachgetragene Buchung erscheint nicht am Tag der Erfassung');
        assert.deepEqual(r.today, byWorkDesc(eveBookings.filter(x => Date.parse(x.work_at) >= todayStart.getTime())));
        assert.deepEqual(r.wide, byWorkDesc(eveBookings.filter(x => Date.parse(x.work_at) >= new Date(dayOf(changed) + 'T00:00:00').getTime())));
        assert.equal(r.wide.at(-1), '35', 'aeltester Zeitstempel steht zuletzt');
        pass('Kalenderzeitraum: Filter und Reihenfolge nach Zeitstempel, nicht nach Gebucht am');

        // 8b) Nach Abrechnungszeitraum ebenfalls Einzelbuchungen; Sortierung
        // nach Zeitstempel / Gebucht am, auf- und absteigend.
        const openPeriodBookings = db.prepare(`SELECT * FROM time_bookings WHERE username = 'eve'
            AND period_id = (SELECT id FROM time_periods WHERE closed_at IS NULL)`).all();
        const expectedOrder = (key, dir) => [...openPeriodBookings]
            .sort((a, b) => (a[key] !== b[key] ? (a[key] < b[key] ? -1 : 1) : a.id - b.id) * (dir === 'asc' ? 1 : -1))
            .map(x => String(x.minutes));
        r = await page(`await resetMyTimesRange(); await new Promise(r => setTimeout(r, 300));
            const minutesOrder = () => [...document.querySelectorAll('#myTimesTableBody tr')].map(tr => {
                const td = tr.children[4]; const input = td.querySelector('input'); return input ? input.value : td.textContent.trim(); });
            const sel = document.getElementById('myTimesSortSelect');
            const out = { headers: [...document.querySelectorAll('#myTimesModal thead th')].map(th => [th.textContent.trim(), th.title]),
                          total: document.getElementById('myTimesTotal').textContent, defaultSort: sel.value };
            for (const v of ['work_desc', 'work_asc', 'created_desc', 'created_asc']) { sel.value = v; sel.dispatchEvent(new Event('change')); out[v] = minutesOrder(); }
            sel.value = 'work_desc'; sel.dispatchEvent(new Event('change'));
            return out;`);
        assert.deepEqual(r.headers.slice(0, 2), [['Zeitstempel', 'Dies ist die relevante Zeit der Buchung für den Kalenderzeitraum'], ['Gebucht am', 'Zeit der Erfassung der Buchung']]);
        assert.equal(r.defaultSort, 'work_desc');
        assert.match(r.total, new RegExp('^' + openPeriodBookings.reduce((s, x) => s + x.minutes, 0) + ' Min'));
        assert.deepEqual(r.work_desc, expectedOrder('work_at', 'desc'));
        assert.deepEqual(r.work_asc, expectedOrder('work_at', 'asc'));
        assert.deepEqual(r.created_desc, expectedOrder('created_at', 'desc'));
        assert.deepEqual(r.created_asc, expectedOrder('created_at', 'asc'));
        assert.notDeepEqual(r.work_desc, r.created_desc, 'Zeitstempel- und Erfassungsreihenfolge unterscheiden sich in den Testdaten');
        pass('"Zeiten" nach Abrechnungszeitraum: Einzelbuchungen, Sortierung nach Zeitstempel/Gebucht am auf- und absteigend');

        // 9) Abgeschlossener Abrechnungszeitraum: alte Buchungen gesperrt, neue
        // Buchung landet im neuen Zeitraum.
        await page('closeMyTimesModal(); return true;');
        dbFunctions.closeCurrentPeriodAndStartNew(db, 'admin', 'Neuer Zeitraum');
        await wait(100);
        r = await page(`await openTimeEntryModal(101);
            const locked = __rows().filter(t => t.includes('gesperrt')).length;
            const inputs = document.querySelectorAll('#timeEntryTableBody .booking-minutes').length;
            await __add(12);
            return { locked, inputs, period: document.getElementById('timeEntryPeriodTotal').textContent,
                     all: document.getElementById('timeEntryAllTotal').textContent, rows: __rows().length };`);
        assert.equal(r.inputs, 0, 'keine Eingabefelder bei abgeschlossenem Zeitraum');
        assert.ok(r.locked >= 4);
        assert.equal(r.period, '12 Min');
        assert.equal(r.all, '1 Std 52 Min');
        const closedId = bookings(101).find(x => x.minutes === 35).id;
        r = await page(`const res = await window.electronAPI.time.updateOwnBooking(${closedId}, 1); return res.error;`);
        assert.match(r, /abgeschlossen/);
        pass('Abgeschlossener Zeitraum: gesperrt (Oberflaeche und Server), neue Buchung im neuen Zeitraum');

        // 9b) Zeitstempel bestimmt den Abrechnungszeitraum: ein manueller
        // Zeitstempel im abgeschlossenen Zeitraum wird abgelehnt (neu und beim Aendern).
        state.config.timeTrackingManualTimestamp = true;
        const closedAt = db.prepare('SELECT MAX(closed_at) AS c FROM time_periods WHERE closed_at IS NOT NULL').get().c;
        r = await page(`closeTimeEntryModal(); await openTimeEntryModal(101);
            const min = document.getElementById('timeEntryWorkAt').min;
            await __add(8, '${localInput(chosen)}');
            const addErr = __toasts.at(-1);
            const row = [...document.querySelectorAll('#timeEntryTableBody tr')].find(tr => (tr.querySelector('.booking-minutes') || {}).value === '12');
            row.querySelector('.booking-workat').value = '${localInput(chosen)}';
            row.querySelector('.booking-save').click(); await new Promise(r => setTimeout(r, 400));
            return { min, addErr, updErr: __toasts.at(-1) };`);
        assert.equal(r.min, localInput(new Date(closedAt)), 'Kalender beginnt beim laufenden Abrechnungszeitraum');
        assert.match(r.addErr, /dafür kann nicht mehr gebucht werden/);
        assert.match(r.updErr, /dafür kann nicht mehr gebucht werden/);
        assert.equal(agg(101).minutes, 12, 'nichts in den abgeschlossenen Zeitraum gebucht');
        assert.ok(Date.parse(bookings(101).find(x => x.minutes === 12).work_at) >= Date.parse(closedAt));
        state.config.timeTrackingManualTimestamp = false;
        pass('Zeitstempel im abgeschlossenen Abrechnungszeitraum: Buchen und Aendern abgelehnt');

        // 10) Fremde Buchungen und Leserechte.
        const ownId = bookings(101).find(x => x.minutes === 12).id;
        state.user = 'Frank';
        r = await page(`const u = await window.electronAPI.time.updateOwnBooking(${ownId}, 99);
            const d = await window.electronAPI.time.deleteOwnBooking(${ownId});
            const list = await window.electronAPI.time.getOwnBookingsForEntry(101);
            return { u: u.error, d: d.error, rows: list.data.rows.length };`);
        assert.match(r.u, /anderen Nutzer/);
        assert.match(r.d, /anderen Nutzer/);
        assert.equal(r.rows, 0, 'Frank sieht Eves Buchungen nicht');
        state.user = 'Eve';
        state.canWrite = false;
        r = await page(`hasWriteAccess = false; closeTimeEntryModal(); await openTimeEntryModal(101);
            const ui = { form: !document.getElementById('timeEntryAddForm').classList.contains('hidden'),
                         msg: !document.getElementById('timeEntryReadOnlyMsg').classList.contains('hidden'),
                         inputs: document.querySelectorAll('#timeEntryTableBody input, #timeEntryTableBody .booking-delete').length };
            const res = await window.electronAPI.time.addOwnBooking(101, 5);
            return { ui, err: res.error };`);
        assert.deepEqual(r.ui, { form: false, msg: true, inputs: 0 });
        assert.match(r.err, /Keine Schreibrechte/);
        assert.equal(agg(101).minutes, 12);
        pass('Fremde Buchungen nicht aenderbar/sichtbar; Leserechte: nur Ansicht, Server lehnt ab');

        // 11) Admin-Sicht am Arbeitsschritt bleibt konsistent mit den Buchungen.
        state.admin = true;
        r = await page(`const res = await window.electronAPI.time.getTotalForEntries([101, 102]); return res.data.rows;`);
        const totals = Object.fromEntries(r.map(x => [x.entry_id, x.total_minutes]));
        const sumBookings = (id) => db.prepare('SELECT SUM(minutes) AS s FROM time_bookings WHERE entry_id = ?').get(id).s;
        assert.equal(totals[101], sumBookings(101));
        assert.equal(totals[102], sumBookings(102));
        pass('Admin-Gesamtzeiten = Summe aller Einzelbuchungen');

        // 12) Fenster "Zeiten": Standard eigene Zeiten, mit Admin Level Auswahl
        // anderer Nutzer (nur lesend); ohne Admin Level keine Auswahl.
        const openPid2 = db.prepare('SELECT id FROM time_periods WHERE closed_at IS NULL').get().id;
        db.prepare(`INSERT INTO time_entries (entry_id, username, period_id, minutes, created_at, updated_at)
                    VALUES (103, 'frank', ?, 50, ?, ?)`).run(openPid2, new Date().toISOString(), new Date().toISOString());
        state.admin = false;
        r = await page(`ownWindowsUsername = 'Eve'; hasWriteAccess = true; isAdminLevelActive = false; updateAdminLevelUI();
            closeTimeEntryModal(); await openMyTimesModal(); await new Promise(r => setTimeout(r, 300));
            return { btn: document.getElementById('myTimesBtn').textContent.trim(),
                     title: document.querySelector('#myTimesModal h3').textContent.trim(),
                     userRow: !document.getElementById('myTimesUserRow').classList.contains('hidden'),
                     total: document.getElementById('myTimesTotal').textContent };`);
        assert.deepEqual(r, { btn: 'Zeiten', title: 'Zeiten', userRow: false, total: '12 Min (0,20 Std)' });
        r = await page(`const a = await window.electronAPI.time.getUserEntries('frank');
            const b = await window.electronAPI.time.listUsers(); return [a.error, b.error];`);
        assert.ok(r.every(e => /Admin Level/.test(e)), 'fremde Zeiten ohne Admin Level abgelehnt');
        state.admin = true;
        r = await page(`closeMyTimesModal(); isAdminLevelActive = true; updateAdminLevelUI();
            await openMyTimesModal(); await new Promise(r => setTimeout(r, 300));
            const sel = document.getElementById('myTimesUserSelect');
            const before = { options: [...sel.options].map(o => o.textContent), value: sel.value,
                             total: document.getElementById('myTimesTotal').textContent,
                             inputs: document.querySelectorAll('#myTimesTableBody input').length };
            sel.value = 'frank'; await onMyTimesUserChange(); await new Promise(r => setTimeout(r, 300));
            const frank = { total: document.getElementById('myTimesTotal').textContent,
                            rows: [...document.querySelectorAll('#myTimesTableBody tr')].map(tr => tr.textContent.replace(/\\s+/g, ' ').trim()),
                            inputs: document.querySelectorAll('#myTimesTableBody input').length,
                            hint: !document.getElementById('myTimesOtherUserHint').classList.contains('hidden') };
            document.getElementById('myTimesRangeFrom').value = '${dayOf(new Date(Date.now() - 86400000))}';
            document.getElementById('myTimesRangeTo').value = '${dayOf(new Date())}';
            await applyMyTimesRange(); await new Promise(r => setTimeout(r, 300));
            const frankRange = { total: document.getElementById('myTimesTotal').textContent,
                                 inputs: document.querySelectorAll('#myTimesTableBody input').length,
                                 info: document.getElementById('myTimesRangeInfo').textContent };
            isAdminLevelActive = false; updateAdminLevelUI(); await new Promise(r => setTimeout(r, 500));
            const afterAdminOff = { userRow: !document.getElementById('myTimesUserRow').classList.contains('hidden'),
                                    hint: !document.getElementById('myTimesOtherUserHint').classList.contains('hidden'),
                                    info: document.getElementById('myTimesRangeInfo').textContent };
            closeMyTimesModal(); isAdminLevelActive = true; updateAdminLevelUI(); await openMyTimesModal();
            const reopened = document.getElementById('myTimesUserSelect').value;
            closeMyTimesModal();
            return { before, frank, frankRange, afterAdminOff, reopened };`);
        assert.deepEqual(r.before.options, ['eve (ich)', 'frank']);
        assert.equal(r.before.value, '', 'Standard: eigene Zeiten');
        assert.equal(r.before.total, '12 Min (0,20 Std)');
        assert.ok(r.before.inputs > 0, 'eigene Zeiten bleiben aenderbar');
        assert.equal(r.frank.total, '50 Min (0,83 Std)');
        assert.equal(r.frank.rows.length, 1);
        assert.equal(r.frank.inputs, 0, 'fremde Zeiten nur lesend');
        assert.equal(r.frank.hint, true);
        assert.equal(r.frankRange.total, '50 Min (0,83 Std)');
        assert.equal(r.frankRange.inputs, 0);
        assert.match(r.frankRange.info, /Einzelbuchungen von frank/);
        assert.deepEqual({ ...r.afterAdminOff, info: /Alle deine Einzelbuchungen/.test(r.afterAdminOff.info) }, { userRow: false, hint: false, info: true });
        assert.equal(r.reopened, '', 'erneutes Oeffnen startet wieder bei den eigenen Zeiten');
        pass('Fenster "Zeiten": Standard eigene Zeiten, Admin waehlt andere Nutzer (nur lesend), ohne Admin Level keine Auswahl');

        // 13) CSV-Export Detail: eine Zeile je Einzelbuchung mit Zeitstempel,
        // Gebucht am und Zuletzt geaendert; Summe = Summe der Abrechnung.
        state.admin = true;
        const fmt = (iso) => { const d = new Date(iso); const p = (n) => String(n).padStart(2, '0');
            return `${p(d.getDate())}.${p(d.getMonth() + 1)}.${d.getFullYear()} ${p(d.getHours())}:${p(d.getMinutes())}`; };
        const closedPid = db.prepare('SELECT id FROM time_periods WHERE closed_at IS NOT NULL ORDER BY id DESC LIMIT 1').get().id;
        // Spaltenkopf = aktueller Anzeigename von feld9 (hier eigener Name).
        db.prepare("UPDATE stammdaten_field_settings SET custom_label = 'Auftrag' WHERE field_key = 'feld9'").run();
        r = await page(`return await window.electronAPI.time.exportCsv(${closedPid}, 'detail');`);
        assert.equal(r.success, true, r.error);
        const csv = fs.readFileSync(path.join(tmpDir, 'export.csv'), 'utf8');
        assert.ok(csv.startsWith('\uFEFF'), 'BOM fuer Excel');
        const csvLines = csv.slice(1).split('\r\n').map(l => l.split(';'));
        assert.deepEqual(csvLines[0], ['Nutzer', 'Zeitstempel', 'Gebucht am', 'Zuletzt geändert', 'Kennung', 'Auftrag', 'Arbeitsschritt', 'Minuten', 'Stunden', 'Hinweis']);
        const closedBookings = db.prepare('SELECT * FROM time_bookings WHERE period_id = ? ORDER BY username, work_at, id').all(closedPid);
        assert.equal(csvLines.length, closedBookings.length + 2, 'Kopf + eine Zeile je Buchung + GESAMT');
        const backdated = closedBookings.find(x => x.minutes === 35);
        const backdatedLine = csvLines.find(l => l[7] === '35');
        assert.deepEqual(backdatedLine.slice(0, 4), ['eve', fmt(backdated.work_at), fmt(backdated.created_at), fmt(backdated.updated_at)]);
        assert.notEqual(backdatedLine[1], backdatedLine[2], 'Zeitstempel und Gebucht am getrennt');
        assert.ok(csvLines.some(l => l[9] === 'Korrektur') && csvLines.some(l => l[9] === 'bisherige Erfassung'));
        const periodSum = db.prepare('SELECT SUM(minutes) AS s FROM time_entries WHERE period_id = ?').get(closedPid).s;
        assert.equal(csvLines.at(-1)[0], 'GESAMT');
        assert.equal(Number(csvLines.at(-1)[7]), periodSum);
        assert.equal(csvLines.slice(1, -1).reduce((s, l) => s + Number(l[7]), 0), periodSum);
        r = await page(`return await window.electronAPI.time.exportCsv(${closedPid}, 'summary');`);
        assert.equal(r.success, true, r.error);
        assert.ok(fs.readFileSync(path.join(tmpDir, 'export.csv'), 'utf8').includes('GESAMT;' + periodSum + ';'));
        pass('CSV-Export Detail: Einzelbuchungen mit Zeitstempel, Gebucht am, Zuletzt geaendert; Summen stimmen');

        assert.deepEqual(errors, [], 'keine Konsolenfehler');
        console.log(`Alle ${passed} Pruefungen bestanden.`);
        cleanup();
        app.exit(0);
    } catch (error) {
        console.error(error.stack || error.message || error);
        cleanup();
        app.exit(1);
    }

    // Vor app.exit aufraeumen - danach laeuft kein Code mehr.
    function cleanup() {
        try { if (win) win.destroy(); } catch (e) { /* egal */ }
        try { if (db) db.close(); } catch (e) { /* egal */ }
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (e) { /* egal */ }
    }
});
