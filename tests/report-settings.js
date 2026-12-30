/**
 * Test der Kachel "Ausdruck & PDF" (seit 4.3.1): Speichern in der Datenbank,
 * Titel, Dateiname, Fusszeile, Seitenzahl, Ersteller und die Kachel selbst.
 *
 *   npm run test:report-settings
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbFunctions = require('../db');

const root = path.join(__dirname, '..');
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const slice = main.slice(main.indexOf('function escapeHtml('), main.indexOf('// Lädt Datensatz, Status-Farben'));
const { buildReportHtml, buildReportFileName, normalizeReportSettings, resolveCentralReport } =
    new Function(slice + ';return { buildReportHtml, buildReportFileName, normalizeReportSettings, resolveCentralReport }')();
const CENTRAL = { centralEnabled: false, centralButton: 'Protokoll', centralTitle: 'Protokoll', centralHistory: true, centralExtra: true, centralText: true,
    centralHideEmpty: false, centralRoleMarks: true, centralRoles: 'all', protocolEnabled: false, centralSign: 'name', centralNameLabel: 'Name' };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-report-settings-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const outDir = process.env.REPORT_TEST_OUT || tmp;
const wait = ms => new Promise(r => setTimeout(r, ms));

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        const db = dbFunctions.initDatabase(path.join(tmp, 'test.sqlite'), 'e'.repeat(64));
        assert.equal(dbFunctions.getReportSettings(db), null);
        assert.deepEqual(normalizeReportSettings(null),
            { title: 'Arbeitsschrittprotokoll', fileName: '{Titel}_{Kennung}', footer: '', pageNumbers: true, creator: true, extraOptional: false, textOptional: false, nameField: false, nameFieldLabel: 'Name', ...CENTRAL });
        const settings = { title: 'Mein <Protokoll>', fileName: '{Kennung} {Feld2} {Titel}', footer: 'Firma "A" </style> \\ Ende', pageNumbers: true, creator: true };
        await dbFunctions.setReportSettings(db, settings);
        await dbFunctions.setReportSettings(db, settings);
        assert.deepEqual(dbFunctions.getReportSettings(db), settings);
        db.close();
        console.log('PASS: Einstellungen liegen in der Datenbank');

        {
        // Zusatzfelder: nur abwaehlbar, wenn die Einstellung es erlaubt; Grenzen mit Einheit
        const one = { barcode: '1', eintraege: [{ title: 't', text: 'KOMMENTAR', extra_text: 'HINWEIS', status: 'OFFEN',
            measurements: JSON.stringify([{ name: 'Druck', unit: 'bar', min: '5', max: '6', value: '' }]) }] };
        const fields = { extra: { enabled: true }, text: { enabled: true } };
        const html = (options, report, detail = fields) => buildReportHtml(one, {}, null, '1', 'a', null, options, report, '', detail);
        const has = text => [text.includes('HINWEIS'), text.includes('KOMMENTAR')];
        const off = { includeExtra: false, includeText: false };
        assert.deepEqual(has(html(off, {})), [true, true], 'immer ausgeben');
        assert.deepEqual(has(html(off, { extraOptional: true, textOptional: true })), [false, false]);
        assert.deepEqual(has(html({}, { extraOptional: true, textOptional: true })), [true, true]);
        assert.deepEqual(has(html({}, {}, { extra: { enabled: true }, text: { enabled: false } })), [true, false]);
        assert.match(html({}, {}), /Soll 5 bar – 6 bar/);
        // Spaltenkopf passt zum Inhalt, Namen nur bei beiden Feldern, keine leere Beschriftung
        const head = text => text.match(/<th>Titel<\/th><th>([^<]*)</)[1];
        const only = html(off, { textOptional: true });
        assert.deepEqual([head(html({}, {})), head(only), only.includes('Zusatzfeld 1:')], ['Details', 'Zusatzfeld 1', false]);
        one.eintraege[0].text = '';
        assert.ok(html({}, {}).includes('<b>Zusatzfeld 1:</b> HINWEIS') && !html({}, {}).includes('Zusatzfeld 2:'));
        console.log('PASS: Zusatzfelder abwaehlbar, Messwert-Grenzen mit Einheit');
        }

        const dataset = { barcode: 'A/1', feld2: 'Kunde', eintraege: Array.from({ length: 60 }, (x, i) => ({ title: 'Schritt ' + i, text: 'Text', status: 'OFFEN' })) };
        assert.equal(buildReportFileName(dataset, settings), 'A_1 Kunde Mein _Protokoll_');
        assert.equal(buildReportFileName({ barcode: 'K' }, { fileName: '{Feld1}_{Kennung}_{Feld3}' }), 'K', 'leere Felder ohne Unterstrich');
        assert.equal(buildReportFileName({ barcode: '' }, { fileName: '...' }), 'Export');
        const html = buildReportHtml(dataset, {}, null, '4.3.1', '', undefined, {}, settings, 'max');
        assert.ok(html.includes('<h1>Mein &lt;Protokoll&gt;</h1>'));
        const cells = [...html.matchAll(/<td class="label">([^<]*)<\/td><td>([^<]*)<\/td>/g)];
        assert.deepEqual(cells[cells.length - 1].slice(1), ['Ersteller', 'max'], 'Ersteller ist die letzte Zeile');
        assert.equal((html.match(/<\/style>/g) || []).length, 1, 'Fusszeile bricht nicht aus dem CSS aus');
        assert.ok(html.includes('@bottom-left') && html.includes('counter(pages)') && html.includes('WorkFlow Manager v4.3.1'));
        const off = buildReportHtml(dataset, {}, null, '4.3.1', '', undefined, {}, { pageNumbers: false, creator: false }, 'max');
        assert.ok(!off.includes('@bottom-left') && !off.includes('@bottom-right') && !off.includes('>Ersteller<'));
        for (const h of [html, off]) assert.ok(h.includes('@bottom-center { content: "Kennung\\3a  A\\2f 1"'), 'Kennung auf jeder Seite, unabhaengig von den Einstellungen');
        assert.ok(!html.includes('>Unterschrift<'), 'ohne Auswahl kein Unterschriftsfeld');
        const signed = buildReportHtml(dataset, {}, null, '4.3.1', '', undefined, { signature: true }, settings, 'max');
        assert.ok(signed.includes('>Datum</div>') && signed.includes('>Unterschrift</div>'));
        assert.match(signed, /padding-top: 56px; break-inside: avoid/, 'Platz zum Unterschreiben bleibt auch nach einem Seitenumbruch');
        // Namensfeld: ersetzt das Unterschriftsfeld, wirkt nur mit der Einstellung
        const named = (options, more) => buildReportHtml(dataset, {}, null, '4.4.0', '', undefined, options, { ...settings, nameField: true, nameFieldLabel: 'Geprüft <von>', ...more }, 'max');
        const today = new Date().toLocaleDateString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit' });
        const both = named({ signature: true, signName: '  M.  <Muster> ' });
        assert.ok(both.includes('>M. &lt;Muster&gt;</div>') && both.includes('>Geprüft &lt;von&gt;</div>') && both.includes('>' + today + '</div>') && !both.includes('>Unterschrift<'));
        assert.equal(both.split('>Datum</div>').length, 2, 'nur ein Datumsfeld');
        assert.ok(named({ signature: true, signName: ' ' }).includes('>Unterschrift</div>') && !named({}).includes('>Datum</div>'));
        const locked = named({ signName: 'M. Muster' }, { nameField: false });
        assert.ok(!locked.includes('M. Muster') && !locked.includes('>Datum</div>'), 'ohne Einstellung kein Namensfeld');
        assert.equal(normalizeReportSettings({ nameField: 'ja', nameFieldLabel: '  ' }).nameFieldLabel, 'Name');
        assert.equal(normalizeReportSettings({ nameField: 'ja' }).nameField, false);
        fs.writeFileSync(path.join(outDir, 'namensfeld.html'), both);
        console.log('PASS: Titel, Dateiname, Fusszeile, Seitenzahl, Ersteller und Namensfeld');

        {
        // Zentraler Ausdruck: nur der Name kommt vom Nutzer
        const base = { ...settings, extraOptional: false, textOptional: false, centralEnabled: true, centralTitle: 'Prüfprotokoll', centralNameLabel: 'Prüfer' };
        const one = { barcode: '7', feld1: '', feld2: 'Kunde', eintraege: [
            { title: 'M1', text: 'KOMMENTAR', extra_text: 'HINWEIS', status: 'OFFEN', role: 'master', history: [] }, { title: 'N1', text: '', status: 'OFFEN', history: [] }] };
        const print = (more, requested, mayRead = true) => {
            const r = resolveCentralReport({ ...base, ...more }, requested, mayRead);
            return { ...r, file: buildReportFileName(one, r.settings), html: buildReportHtml(one, {}, null, '1', '', undefined, r.options, r.settings, 'max', { extra: { enabled: true }, text: { enabled: true } }) };
        };
        const std = print({}, { signName: 'Max' });
        assert.ok(std.html.includes('<h1>Prüfprotokoll</h1>') && std.html.includes('>Max</div>') && std.html.includes('>Prüfer</div>') && std.html.includes('<th>Änderungsverlauf</th>'));
        assert.equal(std.file, '7 Kunde Prüfprotokoll');
        assert.ok(!print({ creator: true }, { signName: 'Max' }).html.includes('>Ersteller<'), 'zentraler Ausdruck nennt keinen Ersteller');
        const strict = { centralHistory: false, centralExtra: false, centralText: false, centralHideEmpty: true, centralRoles: 'master', centralRoleMarks: false, centralSign: 'signature' };
        const forged = { signName: 'Max', includeHistory: true, includeExtra: true, includeText: true, hideEmptyFields: false, roles: ['slave'], signature: false, title: 'Falsch' };
        const s = print(strict, forged).html;
        assert.deepEqual(['HINWEIS', 'KOMMENTAR', '<th>Änderungsverlauf', 'N1', '>Feld 1<', 'role-dot role', '>Max<', 'Falsch'].filter(t => s.includes(t)), [], 'Wuensche des Nutzers wirken nicht');
        assert.ok(s.includes('M1') && s.includes('>Unterschrift</div>'));
        assert.deepEqual(['all', 'slave', 'both'].map(centralRoles => print({ centralRoles }, { signName: 'x' }).options.roles), [['all'], ['slave'], ['master', 'slave']]);
        assert.ok(std.html.includes('N1') && std.html.includes('M1'), 'alle Schritte');
        assert.ok(!print({ centralSign: 'none' }, {}).html.includes('>Datum</div>'));
        assert.ok(!print({}, { signName: 'x' }, false).html.includes('<th>Änderungsverlauf'), 'reine Leserechte: kein Verlauf');
        assert.throws(() => print({}, { signName: '  ' }), /Namen eintragen/);
        assert.throws(() => print({ centralEnabled: false }, { signName: 'x' }), /nicht mehr eingeschaltet/);
        const odd = normalizeReportSettings({ centralRoles: 'x', centralSign: 5, centralButton: ' ', centralTitle: 'a\nb' });
        assert.deepEqual([odd.centralRoles, odd.centralSign, odd.centralButton, odd.centralTitle], ['all', 'name', 'Protokoll', 'a b']);
        console.log('PASS: Zentraler Ausdruck folgt nur den Einstellungen');
        }

        {
        // Welche Rolle drucken darf, prueft role-rights.js
        const prepare = main.slice(main.indexOf('async function prepareReportHtml('));
        const guard = prepare.indexOf("await requireRight(central ? 'centralPrint' : 'print')");
        assert.ok(guard > 0 && guard < prepare.indexOf('resolveCentralReport('), 'Pruefung vor jedem Ausdruck');
        console.log('PASS: Rechte werden vor jedem Ausdruck geprueft');
        }

        {
        // Eigenes Logo (seit 4.5.4): echte Funktionen und IPC aus main.js
        const { nativeImage } = require('electron');
        const logoDb = dbFunctions.initDatabase(path.join(tmp, 'logo.sqlite'), 'e'.repeat(64));
        const handlers = {}; let admin = true, picked = null;
        const userError = message => Object.assign(new Error(message), { isUserError: true });
        const logoCode = main.slice(main.indexOf('// Logo fuer beide Druckarten'), main.indexOf("ipcMain.handle('export:preview'"));
        const { loadReportLogo, shrinkReportLogo } = new Function('db', 'dbFunctions', 'fs', 'path', '__dirname', 'nativeImage', 'createUserError', 'ipcMain', 'dialog', 'BrowserWindow', 'requireAdminSession', 'safeDbCall',
            logoCode + ';return { loadReportLogo, shrinkReportLogo }')(logoDb, dbFunctions, fs, path, root, nativeImage, userError, { handle: (name, fn) => { handlers[name] = fn; } },
            { showOpenDialog: async () => picked ? { canceled: false, filePaths: [picked] } : { canceled: true, filePaths: [] } }, { getFocusedWindow: () => null },
            async () => { if (!admin) throw userError('Admin'); }, async fn => { try { return { success: true, data: await fn() }; } catch (error) { return { success: false, error: error.message }; } });
        const programLogo = fs.readFileSync(path.join(root, 'logo.png')).toString('base64');
        const bitmap = (w, h) => nativeImage.createFromBitmap(require('node:crypto').randomBytes(w * h * 4), { width: w, height: h });
        const file = (name, data) => { picked = path.join(tmp, name); fs.writeFileSync(picked, data); };
        const pick = () => handlers['reportLogo:pick'](), set = mode => handlers['reportLogo:set']({}, mode);
        const size = base64 => { const s = nativeImage.createFromBuffer(Buffer.from(base64, 'base64')).getSize(); return [s.width, s.height]; };
        assert.deepEqual(loadReportLogo(), { mode: 'default', image: programLogo });
        assert.deepEqual((await pick()).data, { canceled: true });
        file('Größe @2x.png', bitmap(1600, 800).toPNG());
        assert.deepEqual([(await pick()).data.mode, size(loadReportLogo().image)], ['own', [264, 132]], 'verkleinert, Seitenverhaeltnis bleibt');
        file('breit.jpg', bitmap(3000, 100).toJPEG(90)); await pick();
        assert.deepEqual(size(loadReportLogo().image), [780, 26]);
        assert.deepEqual(size(shrinkReportLogo(bitmap(60, 30).toPNG())), [60, 30], 'kleine Bilder bleiben unveraendert');
        // Drehhinweis im JPG: Ergebnis muss so aussehen, wie der Browser das Original zeigt
        {
        const [w, h] = [600, 300], raw = Buffer.alloc(w * h * 4, 255); // vier verschiedene Ecken: rot, gruen, blau, weiss
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const corner = (y < h / 2 ? 0 : 2) + (x < w / 2 ? 0 : 1);
            if (corner < 3) [2, 1, 0].forEach((channel, i) => { raw[(y * w + x) * 4 + channel] = i === corner ? 255 : 0; });
        }
        const jpeg = nativeImage.createFromBitmap(raw, { width: w, height: h }).toJPEG(95);
        const withExif = (value, little) => {
            const exif = Buffer.alloc(36); exif.write('Exif\0\0' + (little ? 'II' : 'MM'), 0, 'latin1');
            const u16 = (v, at) => little ? exif.writeUInt16LE(v, at) : exif.writeUInt16BE(v, at), u32 = (v, at) => little ? exif.writeUInt32LE(v, at) : exif.writeUInt32BE(v, at);
            u16(42, 8); u32(8, 10); u16(1, 14); u16(0x0112, 16); u16(3, 18); u32(1, 20); u16(value, 24);
            const head = Buffer.from([0xFF, 0xE1, 0, exif.length + 2]);
            return Buffer.concat([jpeg.subarray(0, 2), head, exif, jpeg.subarray(2)]);
        };
        const view = new BrowserWindow({ show: false });
        await view.loadURL('data:text/html,<p></p>');
        const corners = (type, base64) => view.webContents.executeJavaScript(`(async () => {
            const img = new Image(); img.src = 'data:image/${type};base64,${base64}'; await img.decode();
            const c = document.createElement('canvas'); [c.width, c.height] = [40, 40]; const ctx = c.getContext('2d'); ctx.drawImage(img, 0, 0, 40, 40);
            const at = (x, y) => [...ctx.getImageData(x, y, 1, 1).data].map(v => v > 127 ? 1 : 0).join('');
            return [img.naturalWidth > img.naturalHeight ? 'quer' : 'hoch', at(8, 8), at(32, 8), at(8, 32), at(32, 32)]; })()`);
        const seen = new Set();
        for (let value = 1; value <= 8; value++) for (const little of [true, false]) {
            const file = withExif(value, little), expected = await corners('jpeg', file.toString('base64')), result = shrinkReportLogo(file);
            assert.deepEqual(await corners('png', result), expected, 'Drehhinweis ' + value);
            assert.deepEqual(size(result), value >= 5 ? [66, 132] : [264, 132]);
            seen.add(expected.join());
        }
        assert.equal(seen.size, 8, 'jeder Hinweis ergibt ein anderes Bild');
        for (const broken of [withExif(9, true), withExif(0, false), Buffer.concat([jpeg.subarray(0, 2), Buffer.from([0xFF, 0xE1, 0, 10]), Buffer.from('Exif\0\0II'), jpeg.subarray(2)])]) {
            assert.deepEqual(size(shrinkReportLogo(broken)), [264, 132], 'unbrauchbarer Hinweis wird ignoriert');
        }
        view.destroy();
        console.log('PASS: Gedrehte JPGs stehen richtig herum');
        }
        const own = loadReportLogo().image;
        file('kaputt.png', 'kein Bild'); assert.match((await pick()).error, /kein lesbares/);
        file('riesig.png', Buffer.alloc(10 * 1024 * 1024 + 1)); assert.match((await pick()).error, /zu groß/);
        picked = path.join(tmp, 'weg.png'); assert.match((await pick()).error, /nicht gelesen/);
        assert.equal((await set('x')).success, false);
        admin = false; file('ok.png', bitmap(50, 50).toPNG());
        assert.deepEqual([(await pick()).success, (await set('none')).success], [false, false], 'nur der Admin'); admin = true;
        assert.equal(loadReportLogo().image, own, 'nach Fehlern bleibt das bisherige Logo');
        // Unguenstigster Fall: Rauschen in voller Groesse muss samt Bericht in die data:-URL passen
        const worst = shrinkReportLogo(bitmap(780, 132).toPNG());
        assert.ok(encodeURIComponent(worst).length < 700 * 1024, 'Laenge: ' + encodeURIComponent(worst).length);
        const withLogo = image => buildReportHtml(dataset, {}, image, '1', '', undefined, {}, settings, 'max');
        assert.ok(withLogo(own).includes('base64,' + own) && !withLogo(null).includes('<img'));
        assert.deepEqual((await set('none')).data, { mode: 'none', image: null });
        assert.equal((await set('default')).data.image, programLogo);
        assert.equal(dbFunctions.getReportLogo(logoDb), null);
        logoDb.close();
        console.log('PASS: Eigenes Logo wird verkleinert gespeichert, ungueltige Dateien und Nicht-Admins abgelehnt');
        }

        const pdfWin = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
        await pdfWin.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(html));
        const pdf = await pdfWin.webContents.printToPDF({ printBackground: true, pageSize: 'A4', margins: { marginType: 'default' } });
        fs.writeFileSync(path.join(outDir, 'report.pdf'), pdf);
        pdfWin.destroy();

        const win = new BrowserWindow({ width: 1300, height: 900, show: false,
            webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
        await win.loadFile(path.join(root, 'workflow-manager.html'));
        await wait(2500);
        const page = code => win.webContents.executeJavaScript(`(async () => { ${code} })()`);
        const state = await page(`
            hasWriteAccess = true; isAdminLevelActive = true; window.__saved = [];
            const stub = window.electronAPI;
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'setReportSettings'
                ? async s => { window.__saved.push(s); return { success: true }; } : stub[p] });
            switchView('admin');
            await new Promise(r => setTimeout(r, 500));
            applyReportSettings({ title: 'Protokoll', fileName: '{Titel}_{Kennung}', footer: '', pageNumbers: true, creator: true });
            toggleAdminCard('report');
            const $ = id => document.getElementById(id);
            const dirty = () => getDirtySettingsSections().map(s => s.title);
            const clean = dirty();
            $('admin_report_footer').value = 'Firma';
            const changed = dirty();
            discardSettingsAndProceed();
            const discarded = [dirty(), $('admin_report_footer').value];
            $('admin_report_title').value = '';
            await saveReportSettings();
            const preview = $('admin_report_filename_preview').textContent;
            $('admin_report_footer').value = 'Firma Muster';
            refreshDirtyIndicators();
            const parts = () => $('admin_report_filename').value;
            const drag = (part, index) => { draggedReportPart = part; placeDraggedReportPart({ preventDefault() {} }, index); };
            const steps = [parts()];
            document.querySelector('[data-part="{Datum}"]').click(); steps.push(parts());
            drag('{Datum}', 0); steps.push(parts());
            drag('{Feld2}', 1); steps.push(parts());
            $('admin_report_filename_slots').querySelector('button').click(); steps.push(parts());
            stammdatenFieldSettings = { ...stammdatenFieldSettings, feld2: { customLabel: 'Kunde' }, feld3: { customLabel: 'Auftrag' } };
            applyStammdatenFieldLabels();
            const names = [$('admin_report_filename_slots').textContent, $('admin_report_filename_available').textContent,
                $('admin_report_filename_preview').textContent];
            $('reportCard').scrollIntoView();
            refreshDirtyIndicators();
            return { names, steps, clean, changed, discarded, saved: window.__saved, preview, title: $('admin_report_title').value };`);
        assert.deepEqual(state.steps, ['{Titel}_{Kennung}', '{Titel}_{Kennung}_{Datum}', '{Datum}_{Kennung}_{Titel}',
            '{Datum}_{Feld2}_{Titel}', '{Feld2}_{Titel}']);
        assert.ok(state.names[0].includes('Kunde') && state.names[1].includes('Auftrag') && state.names[2].startsWith('Kunde_'), 'eigene Feldnamen: ' + state.names);
        assert.ok(!state.names[1].includes('Feld 3'));
        assert.deepEqual(state.clean, []);
        assert.deepEqual(state.changed, ['Ausdruck & PDF']);
        assert.deepEqual(state.discarded, [[], '']);
        assert.equal(state.saved.length, 1);
        assert.equal(state.title, 'Arbeitsschrittprotokoll');
        assert.match(state.preview, /^Arbeitsschrittprotokoll_.+\.pdf$/);
        const logo = await page(`
            const $ = id => document.getElementById(id), seen = id => $(id).offsetHeight > 0, stub = window.electronAPI;
            const look = () => ['admin_report_logo', 'admin_report_logo_none', 'admin_report_logo_off', 'admin_report_logo_reset'].map(id => seen(id) ? 1 : 0).join('');
            const own = (await stub.getReportLogo()).data.image; let answer = { success: true, data: { mode: 'own', image: own } };
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'pickReportLogo' ? async () => answer : stub[p] });
            $('reportToggleBtn').click(); $('reportToggleBtn').click(); await new Promise(r => setTimeout(r, 200));
            const out = [look()], dirty = getDirtySettingsSections().length;
            for (const action of ['pick', 'none']) { await changeReportLogo(action); await new Promise(r => setTimeout(r, 50)); out.push(look()); }
            answer = { success: true, data: { canceled: true } }; await changeReportLogo('pick'); out.push(look());
            answer = { success: false, error: 'kaputt' }; await changeReportLogo('pick'); out.push(look(), $('toast').innerText.trim());
            await changeReportLogo('default'); await new Promise(r => setTimeout(r, 50)); out.push(look(), getDirtySettingsSections().length - dirty);
            window.electronAPI = stub;
            return out;`);
        assert.deepEqual(logo, ['1010', '1011', '0101', '0101', '0101', 'kaputt', '1010', 0], 'Bild, Kein-Logo-Text, Knopf Kein Logo, Knopf Zuruecksetzen');
        console.log('PASS: Logo in der Kachel waehlen, abschalten und zuruecksetzen');
        const merged = await page(`
            const $ = id => document.getElementById(id);
            const base = { title: 'Alt', fileName: '{Titel}', footer: 'Alt', pageNumbers: true, creator: true };
            let remote = { ...base };
            const stub = window.electronAPI; window.__saved = [];
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'getConfig'
                ? async () => ({ ...(await stub.getConfig()), headerInfoText: 'Kopf', reportSettings: { ...remote } })
                : p === 'setReportSettings' ? async s => { window.__saved.push(s); return { success: true }; } : stub[p] });
            applyReportSettings({ ...base });
            // Update-Quelle abbrechen: Eingaben bleiben stehen
            $('admin_report_footer').value = 'Meins'; $('admin_header_info').value = 'Mein Kopf';
            await cancelUpdateSourceFolder();
            const kept = [$('admin_report_footer').value, $('admin_header_info').value, $('headerInfoText').textContent,
                getDirtySettingsSections().map(s => s.title)];
            $('admin_header_info').value = 'Kopf';
            // Anderer Admin aendert den Titel, waehrend die Kachel offen ist
            remote = { ...base, title: 'Neu', creator: false };
            await saveReportSettings();
            const saved = window.__saved;
            // Erneutes Oeffnen der Einstellungen zeigt den neuen Stand
            remote = { ...base, title: 'Noch neuer' };
            switchView('main'); switchView('admin');
            await new Promise(r => setTimeout(r, 300));
            return { kept, saved, reopened: $('admin_report_title').value, dirty: getDirtySettingsSections().length };`);
        assert.deepEqual(merged.kept, ['Meins', 'Mein Kopf', 'Kopf', ['Header Text', 'Ausdruck & PDF']]);
        assert.deepEqual(merged.saved, [{ title: 'Neu', fileName: '{Titel}', footer: 'Meins', pageNumbers: true, creator: false, extraOptional: false, textOptional: false, ...CENTRAL }]);
        assert.equal(merged.reopened, 'Noch neuer');
        assert.equal(merged.dirty, 0);
        const central = await page(`
            const $ = id => document.getElementById(id), seen = id => $(id).offsetHeight > 0;
            let remote = { title: 'T', fileName: '{Titel}', footer: '', pageNumbers: true, creator: true };
            const stub = window.electronAPI; window.__saved = [];
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'getConfig' ? async () => ({ ...(await stub.getConfig()), reportSettings: { ...remote } })
                : p === 'setReportSettings' ? async s => { window.__saved.push(s); remote = { ...s, centralButton: s.centralButton || 'Protokoll' }; return { success: true }; } : stub[p] });
            await refreshReportSettings();
            const button = () => [!$('centralPrintBtn').classList.contains('hidden'), $('centralPrintText').textContent];
            const out = { zu: seen('admin_central_options'), knopf: [button()] };
            $('admin_central_enabled').click(); out.auf = [seen('admin_central_options'), seen('admin_central_name_box')];
            $('admin_central_sign').value = 'none'; $('admin_central_sign').onchange(); out.ohneName = seen('admin_central_name_box');
            $('admin_central_button').value = 'Abnahme'; $('admin_central_title').value = ''; $('admin_central_roles').value = 'both'; $('admin_central_history').click();
            out.knopf.push(button()); // noch nicht gespeichert
            await saveReportSettings(); out.knopf.push(button());
            const s = window.__saved[0]; out.saved = [s.centralEnabled, s.centralButton, s.centralRoles, s.centralSign, s.centralHistory];
            out.titel = $('admin_central_title').value; out.dirty = getDirtySettingsSections().length;
            $('reportCardBody').scrollIntoView({ block: 'end' });
            return out;`);
        assert.deepEqual(central, { zu: false, knopf: [[false, 'Protokoll'], [false, 'Protokoll'], [true, 'Abnahme']], auf: [true, true], ohneName: false,
            saved: [true, 'Abnahme', 'both', 'none', false], titel: 'Protokoll', dirty: 0 });
        console.log('PASS: Kachel legt den zentralen Ausdruck fest, Knopf erscheint nach dem Speichern');
        console.log('PASS: Neuladen behaelt Eingaben, zwei Admins ueberschreiben sich nicht');

        await wait(500);
        fs.writeFileSync(path.join(outDir, 'kachel.png'), (await win.webContents.capturePage()).toPNG());
        console.log('PASS: Kachel meldet, verwirft und speichert Aenderungen');
    } catch (err) { console.error(err); code = 1; }
    app.exit(code);
});
