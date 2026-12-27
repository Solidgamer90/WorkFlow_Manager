// Test "Ungespeicherte Aenderungen": oranger Speichern-Knopf und Hinweis in den
// Einstellungs-Kacheln (Header Text, Stammdaten Felder), bei den Stammdaten und
// beim Arbeitsschritt - nur mit Schreibrechten. Beispieldaten des Vorschau-Werkzeugs.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
app.setPath('userData', path.join(os.tmpdir(), 'wm-dirty-indicators-test-userdata'));

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0;
const pass = (name) => { passed++; console.log(`PASS: ${name}`); };

app.whenReady().then(async () => {
    let exitCode = 0;
    let win;
    try {
        win = new BrowserWindow({ width: 1400, height: 900, show: false,
            webPreferences: { preload: path.join(ROOT, 'tools', 'preview', 'stub-preload.js'), contextIsolation: false, sandbox: false } });
        const errors = [];
        win.webContents.on('console-message', (e) => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(ROOT, 'workflow-manager.html'));
        await wait(2500);
        const page = (code) => win.webContents.executeJavaScript(`(async () => { ${code} })()`);

        // Die neue Breite kommt verzoegert in der Seite an - darauf warten.
        const resize = async (width) => {
            win.setContentSize(width, 900);
            for (let i = 0; i < 50 && Math.abs(await page('return innerWidth;') - width) > 1; i++) await wait(100);
            assert.ok(Math.abs(await page('return innerWidth;') - width) <= 1, `Fensterbreite ${width}`);
            await wait(100);
        };

        // --- Einstellungen ---
        let r = await page(`
            hasWriteAccess = true; refreshDirtyIndicators();
            const card = (id) => document.getElementById(id);
            const clean = { header: card('headerInfoCard').classList.contains('settings-dirty'), fields: card('stammdatenFieldSettingsCard').classList.contains('settings-dirty') };
            card('admin_header_info').value = 'Neuer Text'; refreshDirtyIndicators();
            const headerDirty = card('headerInfoCard').classList.contains('settings-dirty');
            const hintShown = getComputedStyle(card('headerInfoCard').querySelector('.settings-dirty-hint')).display !== 'none';
            const btnBg = getComputedStyle(card('headerInfoCard').querySelector('button[onclick^="save"]')).backgroundColor;
            card('admin_header_info').value = document.getElementById('headerInfoText').textContent; refreshDirtyIndicators();
            const headerClean = !card('headerInfoCard').classList.contains('settings-dirty');
            const box = document.querySelector('.stammdaten-field-overview-checkbox[data-field-key-overview="feld2"]');
            box.checked = !box.checked; refreshDirtyIndicators();
            const fieldsDirty = card('stammdatenFieldSettingsCard').classList.contains('settings-dirty');
            box.checked = !box.checked; refreshDirtyIndicators();
            const fieldsClean = !card('stammdatenFieldSettingsCard').classList.contains('settings-dirty');
            hasWriteAccess = false; isAdminLevelActive = false;
            card('admin_header_info').value = 'Nochmal'; refreshDirtyIndicators();
            const readOnly = card('headerInfoCard').classList.contains('settings-dirty');
            card('admin_header_info').value = document.getElementById('headerInfoText').textContent;
            hasWriteAccess = true;
            return { clean, headerDirty, hintShown, btnBg, headerClean, fieldsDirty, fieldsClean, readOnly };`);
        assert.deepEqual(r.clean, { header: false, fields: false });
        assert.equal(r.headerDirty, true); assert.equal(r.hintShown, true);
        assert.equal(r.btnBg, 'rgb(249, 115, 22)', 'Speichern-Knopf orange');
        assert.equal(r.headerClean, true); assert.equal(r.fieldsDirty, true); assert.equal(r.fieldsClean, true);
        assert.equal(r.readOnly, false, 'ohne Schreibrechte keine Markierung');
        pass('Einstellungen: Kachel zeigt Hinweis und orangen Knopf bei Aenderung, ohne Schreibrechte nicht');

        // --- Stammdaten und Arbeitsschritt ---
        r = await page(`
            const list = (await window.electronAPI.db.getAllBarcodes()).data;
            await performLoadDataset(list[0]);
            hasWriteAccess = true; refreshDirtyIndicators();
            const sBtn = document.getElementById('saveStammdatenBtn');
            const before = sBtn.classList.contains('dirty-save-btn');
            const f = document.getElementById('field_feld2'); f.value = f.value + 'x'; refreshDirtyIndicators();
            const after = sBtn.classList.contains('dirty-save-btn');
            const hint = getComputedStyle(document.getElementById('stammdatenDirtyHint')).display;
            f.value = f.value.slice(0, -1); refreshDirtyIndicators();
            const back = sBtn.classList.contains('dirty-save-btn');
            // Arbeitsschritt: ersten Schritt oeffnen und Titel aendern
            const entryId = currentDataset.eintraege[0].id;
            await selectEntry(entryId);
            const eBtn = document.getElementById('saveEntryBtn');
            const eBefore = eBtn.classList.contains('dirty-save-btn');
            const t = document.getElementById('edit_title'); t.value = t.value + 'x'; refreshDirtyIndicators();
            const eAfter = eBtn.classList.contains('dirty-save-btn');
            const eHint = getComputedStyle(document.getElementById('entryDirtyHint')).display;
            t.value = t.value.slice(0, -1); refreshDirtyIndicators();
            const eBack = eBtn.classList.contains('dirty-save-btn');
            return { before, after, hint, back, eBefore, eAfter, eHint, eBack };`);
        assert.equal(r.before, false); assert.equal(r.after, true);
        assert.notEqual(r.hint, 'none'); assert.equal(r.back, false);
        pass('Stammdaten: Knopf orange und Hinweis bei Aenderung, wieder normal nach Zuruecksetzen');
        assert.equal(r.eBefore, false); assert.equal(r.eAfter, true);
        assert.notEqual(r.eHint, 'none'); assert.equal(r.eBack, false);
        pass('Arbeitsschritt: Knopf orange und Hinweis bei Aenderung, wieder normal nach Zuruecksetzen');

        // --- Der Hinweis darf nichts verschieben, auch nicht in schmalen Fenstern ---
        for (const width of [1400, 1024, 800]) {
            await resize(width);
            const moved = await page(`
                isAdminLevelActive = true;
                const position = () => JSON.stringify([...document.querySelectorAll('input, textarea, select, button')].filter(e => e.offsetParent)
                    .map(e => { const b = e.getBoundingClientRect(); return [e.id, b.left, b.top, b.width, b.height]; }));
                const result = {};
                for (const [view, id] of [['main', 'field_feld2'], ['main', 'edit_title'], ['admin', 'admin_header_info']]) {
                    switchView(view); refreshDirtyIndicators();
                    const el = document.getElementById(id), old = el.value, before = position();
                    el.value = old + 'x'; refreshDirtyIndicators();
                    const shown = [...document.querySelectorAll('.settings-dirty-hint')].filter(h => h.offsetWidth > 0).length;
                    result[id] = { shown, moved: position() !== before };
                    el.value = old; refreshDirtyIndicators();
                }
                switchView('main');
                return result;`);
            for (const [id, res] of Object.entries(moved)) assert.deepEqual(res, { shown: 1, moved: false }, `${id} bei ${width} px`);
        }
        pass('Hinweis verschiebt weder Felder noch Knoepfe (1400, 1024 und 800 px)');

        // --- Pille "geändert" an genau den geaenderten Feldern ---
        await resize(1400); // schmaler weicht die Pille beim Titel an den Feldrand aus
        r = await page(`
            isAdminLevelActive = true;
            const pills = () => [...document.querySelectorAll('.dirty-pill')].length;
            const result = {};
            const check = (name, el, change, undo) => { change(el); refreshDirtyIndicators();
                const p = el.dirtyPill, b = p && p.getBoundingClientRect(), f = (el.type === 'checkbox' ? el.closest('label') : el).getBoundingClientRect();
                let near = !!b && b.width > 20 && (b.top < f.top || el.id.startsWith('edit_'));
                if (near && (el.type !== 'checkbox' || el.id.startsWith('edit_'))) { // direkt hinter dem Titel, auf gleicher Hoehe
                    const range = document.createRange(); range.selectNodeContents(el.type === 'checkbox' ? el.closest('label') : el.previousElementSibling);
                    const t = [...range.getClientRects()].filter(x => x.width > 0).pop();
                    near = Math.abs(b.left - t.right - 5) <= 1.5 && Math.abs((b.top + b.bottom) / 2 - (t.top + t.bottom) / 2) < 1;
                }
                const count = pills(); undo(el); refreshDirtyIndicators(); result[name] = { count, near, left: pills() }; };
            const text = (name, id) => { const el = document.getElementById(id), old = el.value; check(name, el, e => e.value = old + 'x', e => e.value = old); };
            const box = (name, el) => { const old = el.checked; check(name, el, e => e.checked = !old, e => e.checked = old); };
            switchView('main'); refreshDirtyIndicators();
            text('stammdaten', 'field_feld2'); text('titel', 'edit_title'); text('detailtext', 'edit_text');
            { const st = document.getElementById('edit_status'), old = st.selectedIndex; check('status', st, e => e.selectedIndex = old ? 0 : 1, e => e.selectedIndex = old); }
            box('slave', document.getElementById('edit_role_slave'));
            switchView('main');
            return result;`);
        for (const [name, res] of Object.entries(r)) assert.deepEqual(res, { count: 1, near: true, left: 0 }, name);
        pass('Pille "geändert" direkt neben dem Titel des geaenderten Felds, nach Zuruecksetzen wieder weg');

        // --- Einstellungen: oranger Rahmen am Feld bzw. Haken statt der Pille ---
        r = await page(`
            isAdminLevelActive = true; hasWriteAccess = true; switchView('admin'); await new Promise(r => setTimeout(r, 300));
            for (const [card, toggle] of [['headerInfo', () => toggleAdminCard('headerInfo')], ['report', () => toggleAdminCard('report')],
                ['stammdatenFieldSettings', () => toggleStammdatenFieldSettingsCard()]])
                if (document.getElementById(card + 'CardBody').classList.contains('hidden')) toggle();
            refreshDirtyIndicators();
            const $ = id => document.getElementById(id), q = attr => document.querySelector('[' + attr + '="feld2"]');
            const marked = () => [...document.querySelectorAll('#view-admin .field-changed')];
            const result = { start: marked().length };
            const check = (name, el, change, undo, frame = el) => {
                change(el); refreshDirtyIndicators();
                const style = getComputedStyle(frame);
                const on = [marked().length === 1 && marked()[0] === frame, style.outlineStyle, style.outlineColor,
                    document.querySelectorAll('#view-admin .dirty-pill').length];
                undo(el); refreshDirtyIndicators(); result[name] = [...on, marked().length];
            };
            const text = (name, el) => { const old = el.value; check(name, el, e => e.value = old + 'x', e => e.value = old); };
            const box = (name, el) => { const old = el.checked; check(name, el, e => e.checked = !old, e => e.checked = old); };
            text('header', $('admin_header_info'));
            text('strich wort', $('admin_title_marker_word')); box('strich an', $('admin_title_marker_enabled'));
            text('titel', $('admin_report_title'));
            text('fusszeile', $('admin_report_footer'));
            { const el = $('admin_report_filename'), old = el.value;
              check('dateiname', el, e => e.value = old + 'x', e => e.value = old, $('admin_report_filename_slots')); }
            box('seitenzahlen', $('admin_report_pagenumbers'));
            box('ersteller', $('admin_report_creator'));
            box('namensfeld', $('admin_report_name_field')); text('namensfeld name', $('admin_report_name_label'));
            for (const id of ['enabled', 'history', 'extra', 'text', 'hide_empty', 'role_marks']) box('zentral ' + id, $('admin_central_' + id));
            for (const id of ['button', 'title', 'name_label']) text('zentral ' + id, $('admin_central_' + id));
            for (const id of ['roles', 'sign']) check('zentral ' + id, $('admin_central_' + id), e => e.selectedIndex = 1, e => e.selectedIndex = 0);
            text('feldname', q('data-field-key-label'));
            box('admin', q('data-field-key'));
            box('pflicht', q('data-field-key-required'));
            box('uebersicht', q('data-field-key-overview'));
            switchView('main');
            return result;`);
        const { start, ...frames } = r;
        assert.equal(start, 0);
        assert.equal(Object.keys(frames).length, 25);
        for (const [name, res] of Object.entries(frames)) assert.deepEqual(res, [true, 'solid', 'rgb(249, 115, 22)', 0, 0], name);
        pass('Einstellungen: oranger Rahmen an Feldern und Haken statt Pille, nach Zuruecksetzen wieder weg');

        // Master/Slave: Pille bei jeder Breite neben dem Wort, nichts verschiebt sich
        for (const width of [1400, 1200, 1024, 900, 800]) {
            await resize(width);
            r = await page(`
                const out = {};
                const spots = () => JSON.stringify(['edit_status', 'edit_role_master', 'edit_role_slave', 'deleteEntryBtn', 'saveEntryBtn'].map(id => {
                    const b = document.getElementById(id).getBoundingClientRect(); return [b.left, b.top, b.width, b.height]; }));
                for (const id of ['edit_role_master', 'edit_role_slave']) {
                    const el = document.getElementById(id), old = el.checked, before = spots();
                    el.checked = !old; refreshDirtyIndicators();
                    const range = document.createRange(); range.selectNodeContents(el.closest('label'));
                    const t = [...range.getClientRects()].filter(x => x.width > 0).pop(), b = el.dirtyPill.getBoundingClientRect();
                    const covers = ['edit_status', 'deleteEntryBtn', 'saveEntryBtn'].some(x => { const o = document.getElementById(x).getBoundingClientRect();
                        return o.left < b.right && o.right > b.left && o.top < b.bottom && o.bottom > b.top; });
                    out[id] = { beside: b.left >= t.right && b.left - t.right < 8 && Math.abs((b.top + b.bottom) / 2 - (t.top + t.bottom) / 2) < 1, covers, moved: spots() !== before };
                    el.checked = old; refreshDirtyIndicators();
                }
                return out;`);
            for (const [id, res] of Object.entries(r)) assert.deepEqual(res, { beside: true, covers: false, moved: false }, `${id} bei ${width} px`);
        }
        await resize(1400);
        pass('Pille bei Master/Slave steht bei jeder Breite neben dem Wort (1400 bis 800 px)');

        // --- Buchungsfenster (eigene Zeiten und Admin-Sicht) ---
        r = await page(`
            const rows = Array.from({ length: 30 }, (_, i) => ({ id: i + 1, username: 'ben', minutes: 30, source: 'manual', period_open: 1,
                period_name: 'Test', period_closed_at: null, work_at: '2026-12-01T08:00:00.000Z', created_at: '2026-12-01T08:00:00.000Z', updated_at: '2026-12-01T08:00:00.000Z' }));
            const realApi = window.electronAPI, fakeTime = {
                getOwnBookingsForEntry: async () => ({ success: true, data: { rows, bookings: rows, totalMinutes: 900, periodMinutes: 900 } }),
                getEntryBookings: async () => ({ success: true, data: { rows, totalMinutes: 900 } }) };
            const time = new Proxy(realApi.time, { get: (api, key) => fakeTime[key] || api[key] });
            window.electronAPI = new Proxy(realApi, { get: (api, key) => key === 'time' ? time : api[key] });
            hasWriteAccess = true; isAdminLevelActive = true;
            const id = currentDataset.eintraege[0].id, result = {};
            for (const [name, open, close, body, field, save] of [
                ['eigene', () => openTimeEntryModal(id), closeTimeEntryModal, 'timeEntryTableBody', '.booking-minutes', '.booking-save'],
                ['admin', () => openAdminTimeEntryModal(id), closeAdminTimeEntryModal, 'timeEntryAdminTableBody', '.admin-entry-time-input', '.admin-entry-time-save']]) {
                await open(); await new Promise(r => setTimeout(r, 200));
                const tbody = document.getElementById(body), el = tbody.querySelector(field), btn = tbody.querySelector(save);
                const set = v => { el.value = v; el.dispatchEvent(new Event('input', { bubbles: true })); };
                const state = () => [tbody.querySelectorAll('.dirty-pill').length, btn.classList.contains('booking-save-dirty')];
                const before = el.getBoundingClientRect().top;
                set('31'); const dirty = state(), moved = el.getBoundingClientRect().top !== before;
                // Unter die feste Kopfzeile gescrollt darf die Pille nicht durchscheinen.
                const box = tbody.closest('.overflow-y-auto'), head = tbody.parentElement.querySelector('thead');
                const pill = el.dirtyPill; pill.style.pointerEvents = 'auto';
                box.scrollTop = pill.getBoundingClientRect().top - head.getBoundingClientRect().top - 8;
                const p = pill.getBoundingClientRect(), covered = !!document.elementFromPoint(p.left + p.width / 2, p.top + p.height / 2).closest('thead');
                set('30'); result[name] = { dirty, moved, covered, clean: state() };
                close();
            }
            window.electronAPI = realApi;
            return result;`);
        for (const [name, res] of Object.entries(r)) assert.deepEqual(res, { dirty: [1, true], moved: false, covered: true, clean: [0, false] }, name);
        pass('Buchungsfenster: Pille und oranger Knopf, auch in der Admin-Sicht, Kopfzeile verdeckt sie beim Scrollen');

        // --- Kachel zu- und aufklappen: Aenderungen bleiben, Hinweis auch zugeklappt sichtbar ---
        r = await page(`
            const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
            isAdminLevelActive = true; hasWriteAccess = true; switchView('admin'); await sleep(200);
            const result = {};
            for (const [card, btn, get] of [
                ['headerInfoCard', 'headerInfoToggleBtn', () => $('admin_header_info')],
                ['stammdatenFieldSettingsCard', 'stammdatenFieldSettingsToggleBtn', () => document.querySelector('[data-field-key-label="feld2"]')]]) {
                const body = $(card + 'Body'), toggle = async () => { $(btn).click(); await sleep(200); refreshDirtyIndicators(); };
                const state = () => [body.classList.contains('hidden'), $(card).querySelector('.settings-dirty-hint').offsetWidth > 0];
                if (body.classList.contains('hidden')) await toggle();
                const old = get().value; get().value = 'Offen'; refreshDirtyIndicators();
                await toggle(); const zu = state();
                await toggle(); const auf = [...state(), get().value, get().classList.contains('field-changed')];
                get().value = old; refreshDirtyIndicators();
                await toggle(); result[card] = { zu, auf, sauber: state() };
                await toggle();
            }
            switchView('main');
            return result;`);
        for (const [name, res] of Object.entries(r)) assert.deepEqual(res, { zu: [true, true], auf: [false, true, 'Offen', true], sauber: [true, false] }, name);
        pass('Kachel zugeklappt: Hinweis bleibt sichtbar, Aenderungen sind nach dem Aufklappen noch da');

        // --- Einstellungen mit ungespeicherten Aenderungen verlassen ---
        r = await page(`
            const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
            const asked = () => !$('settingsUnsavedModal').classList.contains('hidden');
            const inAdmin = () => !$('view-admin').classList.contains('hidden');
            const button = text => [...$('settingsUnsavedModal').querySelectorAll('button')].find(b => b.textContent.startsWith(text)).click();
            const back = () => document.querySelector('#view-admin button[onclick="leaveSettings()"]').click();
            const name = () => document.querySelector('[data-field-key-label="feld2"]');
            const enter = async () => { isAdminLevelActive = true; switchView('admin'); await sleep(200); };
            const o = {};
            await enter(); back(); o.ohneAenderung = [asked(), inAdmin()];
            await enter(); const savedHeader = $('admin_header_info').value, savedName = name().value;
            $('admin_header_info').value = 'Neu'; name().value = 'Neuer Name';
            back(); o.gefragt = [asked(), inAdmin(), $('settingsUnsavedList').textContent];
            button('Abbrechen'); o.abgebrochen = [asked(), inAdmin(), $('admin_header_info').value, name().value];
            document.querySelector('header [onclick="leaveSettings()"], [onclick="leaveSettings()"]').click(); o.logo = [asked(), inAdmin()];
            button('Verwerfen'); await sleep(50); o.verworfen = [asked(), inAdmin(), $('admin_header_info').value === savedHeader, name().value === savedName];
            await enter(); $('admin_header_info').value = 'Neu';
            const realSave = saveHeaderInfo; saveHeaderInfo = async () => {};
            back(); button('Speichern'); await sleep(200); o.speichernFehlgeschlagen = [asked(), inAdmin(), $('admin_header_info').value];
            saveHeaderInfo = realSave;
            back(); button('Speichern'); await sleep(300); o.gespeichert = [asked(), inAdmin(), $('headerInfoText').textContent];
            await enter(); $('admin_header_info').value = 'Neu 2';
            await toggleAdminLevel(); o.adminLevel = [asked(), isAdminLevelActive];
            button('Verwerfen'); await sleep(200); o.adminLevelAus = [asked(), isAdminLevelActive];
            isAdminLevelActive = true; switchView('main'); $('admin_header_info').value = 'x'; leaveSettings(); o.startseite = asked();
            $('admin_header_info').value = $('headerInfoText').textContent; refreshDirtyIndicators();
            return o;`);
        assert.deepEqual(r, {
            ohneAenderung: [false, false],
            gefragt: [true, true, 'Header Text, Textfelder'],
            abgebrochen: [false, true, 'Neu', 'Neuer Name'],
            logo: [true, true],
            verworfen: [false, false, true, true],
            speichernFehlgeschlagen: [false, true, 'Neu'],
            gespeichert: [false, false, 'Neu'],
            adminLevel: [true, true],
            adminLevelAus: [false, false],
            startseite: false
        });
        pass('Einstellungen verlassen: Rueckfrage mit Speichern, Verwerfen und Abbrechen, auch beim Ausschalten des Admin Levels');

        // --- Datensatz mit ungespeicherten Stammdaten verlassen ---
        r = await page(`
            const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
            const asked = () => !$('unsavedEntryChangesModal').classList.contains('hidden');
            const button = async text => { [...$('unsavedEntryChangesModal').querySelectorAll('button')].find(b => b.textContent.startsWith(text)).click(); await sleep(250); };
            const [a, b] = sortBarcodes((await window.electronAPI.db.getAllBarcodes()).data);
            hasWriteAccess = true; isAdminLevelActive = true; switchView('main');
            const start = async () => { await performLoadDataset(a); };
            const search = async () => { $('barcodeInput').value = b; await loadDataset(); await sleep(250); };
            const f = $('field_feld2'), o = {};
            await start(); await search(); o.sauber = [asked(), currentBarcode === b];
            await start(); f.value = 'Neu'; await search(); o.suche = [asked(), currentBarcode === a, $('unsavedEntryChangesText').textContent.split(' wurde')[0]];
            await button('Abbrechen'); o.abbrechen = [asked(), currentBarcode === a, f.value];
            navigateBarcode(1); await sleep(100); o.pfeil = asked(); await button('Abbrechen');
            selectDatasetFromActivity(b, null); await sleep(100); o.verlauf = asked(); await button('Abbrechen');
            const realApi = window.electronAPI; let loggedOut = false;
            window.electronAPI = new Proxy(realApi, { get: (api, key) => key === 'logout' ? async () => { loggedOut = true; return { success: true }; } : api[key] });
            logoutAccount(); await sleep(100); o.abmelden = [asked(), loggedOut]; await button('Abbrechen');
            window.electronAPI = realApi;
            // Wechsel zum Arbeitsschritt im selben Datensatz fragt nicht nach den Stammdaten.
            guardUnsavedEntryChanges(() => { o.schrittwechsel = [asked(), f.value]; });
            await search(); await button('Verwerfen'); o.verwerfen = [asked(), currentBarcode === b, f.value !== 'Neu'];
            await start(); f.value = 'Neu'; const loaded = currentDataset; await search(); await button('Speichern');
            o.speichern = [asked(), currentBarcode === b, loaded.feld2];
            await start(); const f1 = $('field_feld1'); f1.value = ''; await search(); await button('Speichern'); o.pflichtfeld = [asked(), currentBarcode === a, f1.value];
            await start(); await selectEntry(currentDataset.eintraege[0].id); f.value = 'Neu'; $('edit_title').value += 'x';
            await search(); o.beides = [asked(), $('unsavedEntryChangesText').textContent.split(' wurde')[0]];
            await button('Verwerfen'); o.beidesVerworfen = [asked(), currentBarcode === b];
            return o;`);
        assert.deepEqual(r, {
            sauber: [false, true], suche: [true, true, 'Die Stammdaten'], abbrechen: [false, true, 'Neu'],
            pfeil: true, verlauf: true, abmelden: [true, false], schrittwechsel: [false, 'Neu'],
            verwerfen: [false, true, true], speichern: [false, true, 'Neu'], pflichtfeld: [false, true, ''],
            beides: [true, 'Stammdaten und Arbeitsschritt'], beidesVerworfen: [false, true]
        });
        pass('Datensatz verlassen: Rueckfrage auch bei ungespeicherten Stammdaten (Suche, Pfeile, Verlauf, Abmelden)');

        assert.deepEqual(errors, [], 'keine Konsolenfehler');
        console.log(`\n${passed} Pruefungen bestanden.`);
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    } finally {
        try { if (win) win.destroy(); } catch (e) { /* egal */ }
        app.exit(exitCode);
    }
});
