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
