// Test "Alle Datensaetze": (1) Checkbox "Titel/Kurzbeschreibung auch durchsuchen",
// (2) Spaltenauswahl pro Stammdaten-Feld (Standard Feld 1/3/4/7, hoechstens 8).
// Oberflaeche mit den Beispieldaten des Vorschau-Werkzeugs.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
app.setPath('userData', path.join(os.tmpdir(), 'wm-all-datasets-columns-test-userdata'));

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

        // --- 1) Titel-Suche ---
        let r = await page(`
            await openAllDatasetsModal();
            allDatasetsCache[2].entry_titles = 'Waermepumpe pruefen\\nCall Kunde';
            const input = document.getElementById('allDatasetsSearchInput');
            const rows = (q) => { input.value = q; filterAllDatasetsList();
                return [...document.querySelectorAll('#allDatasetsModal tbody tr')].length; };
            const box = document.getElementById('allDatasetsSearchTitles');
            box.checked = false; allDatasetsSearchTitles = false;
            const off = rows('waermepumpe');
            box.checked = true; allDatasetsSearchTitles = true;
            const on = rows('WAERMEPUMPE');
            return { off, on, hasBox: !!box };`);
        assert.equal(r.hasBox, true);
        assert.equal(r.off, 0, 'ohne Haken wird der Titel nicht durchsucht');
        assert.equal(r.on, 1, 'mit Haken wird der Titel durchsucht');
        pass('Checkbox "Titel/Kurzbeschreibung auch durchsuchen" erweitert die Suche');

        // --- 2) Spaltenauswahl ---
        r = await page(`
            document.getElementById('allDatasetsSearchInput').value = ''; filterAllDatasetsList();
            const heads = () => [...document.querySelectorAll('#allDatasetsModal thead th:not(#allDatasetsSelectHeader)')].map(t => t.textContent.trim()).slice(0, 8);
            const before = heads();
            stammdatenFieldSettings.feld2 = { ...(stammdatenFieldSettings.feld2 || {}), showInOverview: true };
            stammdatenFieldSettings.feld7 = { ...(stammdatenFieldSettings.feld7 || {}), showInOverview: false };
            filterAllDatasetsList();
            const after = heads();
            const cells = document.querySelector('#allDatasetsModal tbody tr').children.length;
            renderStammdatenFieldSettingsList();
            const boxes = [...document.querySelectorAll('.stammdaten-field-overview-checkbox')];
            boxes.forEach((cb, i) => { cb.checked = i < 8; });
            onOverviewColumnCheckboxChange();
            const disabled = boxes.filter(cb => cb.disabled).length;
            return { before, after, cells, boxCount: boxes.length, disabled };`);
        assert.deepEqual(r.before.slice(0, 5), ['Kennung', 'Feld 1', 'Feld 3', 'Feld 4', 'Feld 7']);
        assert.deepEqual(r.after.slice(0, 5), ['Kennung', 'Feld 1', 'Feld 2', 'Feld 3', 'Feld 4']);
        assert.equal(r.boxCount, 10);
        assert.equal(r.disabled, 2, 'bei 8 gewaehlten Feldern sind die uebrigen 2 gesperrt');
        pass('Spalten folgen der Auswahl (Standard 1/3/4/7), mehr als 8 lassen sich nicht anwaehlen');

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
