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
            return o;
        })()`);
        assert.deepEqual(r, {
            offen: [[true, true], 1, true, true], zurueck: [[true, false], true, true, 0, 'frei'],
            gedruckt: [[false, false], ['preview', 'preview', 'print'], true, ['master']],
            pdf: [['preview', 'pdf'], [false, false]], direkt: [['pdf', 'print'], [false, false]],
            spaet: [['preview', 'print'], null],
            fehler: [[true, false], 'Vorschau fehlgeschlagen: x', false], gesperrt: true, abgebrochen: [false, false], neuGeoeffnet: [true, false]
        });
        assert.deepEqual(errors.filter(e => !/blob:|ERR_FILE_NOT_FOUND/.test(e)), []);
        console.log('PASS: Vorschau oeffnen, zurueck, drucken, exportieren, Fehler und Abbruch');
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    }
    app.exit(exitCode);
});
