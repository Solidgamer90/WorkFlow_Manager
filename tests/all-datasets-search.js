// Test der Suche im Fenster "Alle Datensätze" (seit 3.45.1):
// Barcode und ALLE Stammdaten-Felder (STAMMDATEN_FIELD_MAP) werden
// durchsucht, Gross-/Kleinschreibung egal, leere Felder (null) ohne Fehler.
// Tooltip am Suchfeld nennt alle Felder mit ihrem aktuellen Namen.
// Oberflaeche mit den Beispieldaten des Vorschau-Werkzeugs.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
app.setPath('userData', path.join(os.tmpdir(), 'wm-all-datasets-search-test-userdata'));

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

        // Fenster oeffnen; Beispieldaten um Felder ergaenzen, die vor 3.45.1
        // nicht durchsucht wurden.
        let r = await page(`
            await openAllDatasetsModal();
            allDatasetsCache[3].feld9 = 'P-XYZ-99';
            allDatasetsCache[5].feld10 = 'Hamburg-Nord';
            allDatasetsCache[7].feld8 = 'MN-4242';
            allDatasetsCache[8].feld5 = null;
            return {
                open: !document.getElementById('allDatasetsModal').classList.contains('hidden'),
                title: document.getElementById('allDatasetsSearchInput').title
            };`);
        assert.equal(r.open, true);
        assert.equal(r.title, 'Durchsucht: Barcode, Feld 1, Feld 2, Feld 3, Feld 4, Feld 5, Feld 6, Feld 7, Feld 8, Feld 9, Feld 10');
        pass('Tooltip am Suchfeld nennt Barcode und alle Stammdaten-Felder');

        r = await page(`
            const input = document.getElementById('allDatasetsSearchInput');
            const rows = (q) => {
                input.value = q;
                filterAllDatasetsList();
                return [...document.querySelectorAll('#allDatasetsModal tbody tr')].map(tr => tr.textContent.replace(/\\s+/g, ' ').trim());
            };
            return {
                all: rows('').length,
                pa: rows('xyz-99'),
                feld10: rows('HAMBURG'),
                mn: rows('mn-4242'),
                feld4: rows('muster ag').length,
                barcode: rows('test1'),
                none: rows('gibtsnicht123')
            };`);
        assert.equal(r.all, 12, 'ohne Suchbegriff alle Datensaetze');
        assert.equal(r.pa.length, 1); assert.ok(r.pa[0].startsWith('BC-1003'), r.pa[0]);
        assert.equal(r.feld10.length, 1); assert.ok(r.feld10[0].startsWith('BC-1005'), r.feld10[0]);
        assert.equal(r.mn.length, 1); assert.ok(r.mn[0].startsWith('BC-1007'), r.mn[0]);
        pass('Suche findet Feld 9, Feld 10 und Feld 8 (Gross-/Kleinschreibung egal)');

        assert.equal(r.feld4, 6, 'Feld 4 wie bisher');
        assert.equal(r.barcode.length, 1); assert.ok(r.barcode[0].startsWith('TEST1'), r.barcode[0]);
        assert.ok(!r.none.some(t => t.startsWith('BC-') || t.startsWith('TEST')), 'kein Treffer');
        pass('Barcode und Feld 4 weiterhin durchsuchbar, unbekannter Begriff ohne Treffer, leeres Feld ohne Fehler');

        assert.deepEqual(errors, [], 'keine Konsolenfehler');
        console.log(`\n${passed} Pruefungen bestanden.`);
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    } finally {
        try { if (win) win.destroy(); } catch (e) { /* egal */ }
        app.exit(exitCode); // nicht app.quit(): Electron setzt process.exitCode dabei auf 0
    }
});
