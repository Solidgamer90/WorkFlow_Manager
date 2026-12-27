// Vorschau zu Drucken und PDF: echtes Rendern aus main.js, Bedienung in der echten Oberflaeche.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const root = path.join(__dirname, '..');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'wm-export-preview-')));
app.on('window-all-closed', () => {});

app.whenReady().then(async () => {
    let exitCode = 0;
    setTimeout(() => { console.error('FEHLER: Zeitgrenze von 60 Sekunden erreicht'); app.exit(1); }, 60000);
    try {
        const source = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
        const from = source.indexOf('async function renderReportPdf'), to = source.indexOf('\n}\n', from);
        assert.ok(from >= 0 && to > from);
        const render = new Function('BrowserWindow', source.slice(from, to + 3) + 'return renderReportPdf;')(BrowserWindow);
        const pdf = await render('<h1>Prüfung</h1>');
        assert.equal(pdf.subarray(0, 4).toString(), '%PDF');
        assert.equal(BrowserWindow.getAllWindows().length, 0, 'Hilfsfenster wird abgebaut');
        console.log('PASS: Vorschau wird als PDF erzeugt');

        const win = new BrowserWindow({ width: 1200, height: 900, show: false,
            webPreferences: { preload: path.join(root, 'tools', 'preview', 'stub-preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false } });
        const errors = [];
        win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(root, 'workflow-manager.html'));
        await new Promise(r => setTimeout(r, 1500));
        const r = await win.webContents.executeJavaScript(`(async () => {
            const $ = id => document.getElementById(id), wait = ms => new Promise(r => setTimeout(r, ms || 100)), o = {}, calls = [], toasts = [];
            const shown = () => [$('exportOptionsModal'), $('exportPreviewModal')].map(m => m.offsetHeight > 0);
            const bytes = Uint8Array.from(atob('${pdf.toString('base64')}'), c => c.charCodeAt(0));
            const stub = window.electronAPI; let answer = async () => ({ success: true, data: bytes });
            const spy = name => async (barcode, v, a, options) => { calls.push([name, barcode, options]); return name === 'preview' ? answer() : { success: true }; };
            const own = { previewReport: spy('preview'), printDataset: spy('print'), exportPdf: spy('pdf') };
            window.electronAPI = new Proxy({}, { get: (t, p) => own[p] || stub[p] });
            showToast = t => toasts.push(t); hasWriteAccess = true;
            await performLoadDataset('TEST1');
            $('exportBtn').click(); await wait(); $('exportHideEmptyFields').checked = true; $('exportRoleMaster').click();
            $('exportPreviewBtn').click(); await wait();
            const embed = $('exportPreviewContent').querySelector('embed');
            o.offen = [shown(), document.querySelectorAll('#stammdatenHeaderRow [onclick*=xport]').length, embed.src.startsWith('blob:'), (await (await fetch(embed.src.split('#')[0])).arrayBuffer()).byteLength === bytes.length];
            const url = embed.src.split('#')[0];
            $('exportPreviewModal').querySelector('.btn-line').click();
            o.zurueck = [shown(), $('exportHideEmptyFields').checked, $('exportRoleMaster').checked, $('exportPreviewContent').children.length, await fetch(url).then(() => 'noch da', () => 'frei')];
            $('exportPreviewBtn').click(); await wait(); $('exportPreviewPrintBtn').click(); await wait();
            o.gedruckt = [shown(), calls.map(c => c[0]), JSON.stringify(calls[1]).replace('preview', '') === JSON.stringify(calls[2]).replace('print', ''), calls[2][2].roles];
            calls.length = 0; await openExportOptions(); $('exportPreviewBtn').click(); await wait();
            $('exportPreviewPdfBtn').click(); await wait(); o.pdf = [calls.map(c => c[0]), shown()];
            // Direkt aus den Optionen, ohne Vorschau
            calls.length = 0; await openExportOptions(); $('exportPdfBtn').click(); await wait(); await openExportOptions(); $('exportPrintBtn').click(); await wait(); o.direkt = [calls.map(c => c[0]), shown()];
            // Haken waehrend des Erstellens umgestellt: gedruckt wird, was die Vorschau zeigt
            answer = async () => { await wait(200); return { success: true, data: bytes }; };
            calls.length = 0; await openExportOptions(); $('exportPreviewBtn').click(); $('exportRoleMaster').click(); await wait(350);
            $('exportPreviewPrintBtn').click(); await wait(); o.spaet = [calls.map(c => c[0]), calls[1][2].roles || null];
            answer = async () => ({ success: true, data: bytes });
            // Fehler: Optionen bleiben offen, Knopf wieder bedienbar
            await openExportOptions(); answer = async () => ({ success: false, error: 'Vorschau fehlgeschlagen: x' });
            $('exportPreviewBtn').click(); await wait(); o.fehler = [shown(), toasts.at(-1), $('exportPreviewBtn').disabled];
            // Waehrend des Erstellens abgebrochen: Vorschau geht nicht nachtraeglich auf
            answer = async () => { await wait(200); return { success: true, data: bytes }; };
            $('exportPreviewBtn').click(); o.gesperrt = $('exportPreviewBtn').disabled; closeExportOptions(); await wait(350); o.abgebrochen = shown();
            await openExportOptions(); $('exportPreviewBtn').click(); closeExportOptions(); await openExportOptions(); await wait(350); o.neuGeoeffnet = shown(); closeExportOptions();
            // Namensfeld: nur mit der Einstellung, Name ist Pflicht, nie zusammen mit dem Unterschriftsfeld
            answer = async () => ({ success: true, data: bytes });
            const signs = () => [$('exportSignature').checked, $('exportNameField').checked, $('exportSignName').disabled];
            const prefs = {}, settings = (await stub.getConfig()).reportSettings;
            let report = settings;
            Object.assign(own, { setUiPref: async (k, v) => { prefs[k] = v; return { success: true }; }, getUiPrefs: async () => ({ ...prefs }), getConfig: async () => ({ ...(await stub.getConfig()), reportSettings: report }) });
            prefs.exportSignature = true; prefs.exportNameField = true;
            await openExportOptions(); o.nameAus = [$('exportNameRow').offsetHeight, signs(), 'signName' in readExportOptions()]; closeExportOptions();
            prefs.exportNameField = false; report = { ...settings, nameField: true, nameFieldLabel: 'Geprüft von' };
            await openExportOptions(); o.nameAn = [$('exportNameRow').offsetHeight > 0, $('exportNameLabel').textContent, signs()];
            $('exportNameField').click(); o.nurName = [signs(), document.activeElement.id];
            $('exportSignature').click(); o.nurUnterschrift = signs(); $('exportNameField').click();
            calls.length = 0; toasts.length = 0; $('exportSignName').value = '  ';
            $('exportPreviewBtn').click(); $('exportPdfBtn').click(); $('exportPrintBtn').click(); await wait();
            o.pflicht = [calls.length, [...toasts], shown()];
            $('exportSignName').value = ' M. Muster '; $('exportPreviewBtn').click(); await wait(); $('exportPreviewPdfBtn').click(); await wait();
            o.mitName = [calls.map(c => [c[0], c[2].signName, c[2].signature]), prefs.exportNameField, prefs.exportSignName, prefs.exportSignature];
            await openExportOptions(); o.gemerkt = [signs(), $('exportSignName').value]; $('exportNameField').click(); $('exportSignName').value = ''; calls.length = 0;
            $('exportPrintBtn').click(); await wait(); o.ohneBeides = [calls[0][2].signName, calls[0][2].signature, prefs.exportNameField, prefs.exportSignName];
            // Nutzernamen uebernehmen: Feld gesperrt, der eigene Eintrag bleibt erhalten
            await openExportOptions(); const use = $('exportUseUsername'); o.nutzerZu = use.disabled; $('exportNameField').click();
            const field = () => [$('exportSignName').value === windowsUsername, $('exportSignName').disabled, use.checked];
            use.click(); o.nutzerAn = [windowsUsername.length > 0, field()]; use.click(); o.nutzerAus = [$('exportSignName').value, field()]; use.click();
            calls.length = 0; $('exportPrintBtn').click(); await wait(); o.nutzerDruck = [calls[0][2].signName === windowsUsername, prefs.exportUseUsername, prefs.exportSignName];
            await openExportOptions(); o.nutzerGemerkt = field(); use.click(); o.wiederEigener = $('exportSignName').value; closeExportOptions();
            // Zentraler Ausdruck: nur der Name ist zu sehen, Pflicht und nicht abwaehlbar
            const visible = () => [...$('exportOptionsModal').querySelectorAll('input')].filter(i => i.offsetHeight > 0).map(i => i.id);
            for (const k of Object.keys(prefs)) delete prefs[k]; prefs.exportSignature = true;
            report = { ...settings, centralEnabled: true, centralButton: 'Abnahme', centralSign: 'name', centralNameLabel: 'Prüfer' };
            await performLoadDataset('TEST1'); await wait(); o.knopf = [$('centralPrintBtn').offsetHeight > 0, $('centralPrintBtn').textContent.trim()];
            $('centralPrintBtn').click(); await wait(); o.zentral = [visible(), $('exportOptionsTitle').textContent, $('exportNameLabel').textContent, document.activeElement.id];
            $('exportNameLabel').click(); calls.length = 0; toasts.length = 0; $('exportPrintBtn').click(); $('exportPreviewBtn').click(); await wait(); o.zentralPflicht = [calls.length, toasts[0]];
            $('exportSignName').value = 'Eva'; $('exportPreviewBtn').click(); await wait(); $('exportPreviewPrintBtn').click(); await wait();
            o.zentralDruck = [calls.map(c => [c[0], c[2]]), prefs];
            // Danach wieder der eigene Ausdruck, unveraendert
            await openExportOptions(); o.eigener = [visible().length, $('exportOptionsTitle').textContent, signs(), $('exportNameField').disabled]; closeExportOptions();
            report = { ...report, centralSign: 'none' }; await openExportOptions(true); o.ohneName = visible(); calls.length = 0; $('exportPdfBtn').click(); await wait(); o.ohneNameDruck = calls[0][2];
            report = { ...report, centralEnabled: false }; toasts.length = 0; $('centralPrintBtn').click(); await wait(); o.abgeschaltet = [shown(), toasts, $('centralPrintBtn').offsetHeight];
            return o;
        })()`);
        assert.deepEqual(r, {
            offen: [[true, true], 2, true, true], zurueck: [[true, false], true, true, 0, 'frei'],
            gedruckt: [[false, false], ['preview', 'preview', 'print'], true, ['master']],
            pdf: [['preview', 'pdf'], [false, false]], direkt: [['pdf', 'print'], [false, false]],
            spaet: [['preview', 'print'], null],
            fehler: [[true, false], 'Vorschau fehlgeschlagen: x', false], gesperrt: true, abgebrochen: [false, false], neuGeoeffnet: [true, false],
            nameAus: [0, [true, false, true], false], nameAn: [true, 'Geprüft von', [true, false, true]],
            nurName: [[false, true, false], 'exportSignName'], nurUnterschrift: [true, false, true],
            pflicht: [0, Array(3).fill('Bitte bei „Geprüft von“ einen Namen eintragen.'), [true, false]],
            mitName: [[['preview', 'M. Muster', false], ['pdf', 'M. Muster', false]], true, 'M. Muster', false],
            gemerkt: [[false, true, false], 'M. Muster'], ohneBeides: ['', false, false, 'M. Muster'],
            nutzerZu: true, nutzerAn: [true, [true, true, true]], nutzerAus: ['M. Muster', [false, false, false]],
            nutzerDruck: [true, true, 'M. Muster'], nutzerGemerkt: [true, true, true], wiederEigener: 'M. Muster',
            knopf: [true, 'Abnahme'], zentral: [['exportSignName', 'exportUseUsername'], 'Abnahme', 'Prüfer', 'exportSignName'],
            zentralPflicht: [0, 'Bitte bei „Prüfer“ einen Namen eintragen.'],
            zentralDruck: [[['preview', { central: true, signName: 'Eva' }], ['print', { central: true, signName: 'Eva' }]], { exportSignature: true, exportUseUsername: false, exportSignName: 'Eva' }],
            eigener: [7, 'Drucken / PDF', [true, false, true], false], ohneName: [], ohneNameDruck: { central: true, signName: '' },
            abgeschaltet: [[false, false], ['Dieser Ausdruck ist nicht mehr eingeschaltet.'], 0]
        });
        // startupData: Meldung aus Electrons PDF-Anzeige, wenn die Vorschau sofort wieder zugeht
        assert.deepEqual(errors.filter(e => !/blob:|ERR_FILE_NOT_FOUND|sandboxed_renderer\.bundle\.js script failed to run|'binding\.startupData' as it is null/.test(e)), []);
        console.log('PASS: Vorschau oeffnen, zurueck, drucken, exportieren, Fehler und Abbruch, Namensfeld, zentraler Ausdruck');
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    }
    app.exit(exitCode);
});
