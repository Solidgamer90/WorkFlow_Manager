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
const { buildReportHtml, buildReportFileName, normalizeReportSettings } =
    new Function(slice + ';return { buildReportHtml, buildReportFileName, normalizeReportSettings }')();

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
            { title: 'Arbeitsschrittprotokoll', fileName: '{Titel}_{Kennung}', footer: '', pageNumbers: true, creator: true, extraOptional: false, textOptional: false });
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
        console.log('PASS: Titel, Dateiname, Fusszeile, Seitenzahl und Ersteller');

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
        assert.deepEqual(merged.saved, [{ title: 'Neu', fileName: '{Titel}', footer: 'Meins', pageNumbers: true, creator: false, extraOptional: false, textOptional: false }]);
        assert.equal(merged.reopened, 'Noch neuer');
        assert.equal(merged.dirty, 0);
        console.log('PASS: Neuladen behaelt Eingaben, zwei Admins ueberschreiben sich nicht');

        await wait(500);
        fs.writeFileSync(path.join(outDir, 'kachel.png'), (await win.webContents.capturePage()).toPNG());
        console.log('PASS: Kachel meldet, verwirft und speichert Aenderungen');
    } catch (err) { console.error(err); code = 1; }
    app.exit(code);
});
