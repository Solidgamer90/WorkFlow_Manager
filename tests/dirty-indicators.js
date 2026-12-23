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

        // --- Der Hinweis darf nichts verschieben, auch nicht in schmalen Fenstern ---
        for (const width of [1400, 1024, 800]) {
            win.setContentSize(width, 900);
            await wait(200);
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
        r = await page(`
            isAdminLevelActive = true;
            const pills = () => [...document.querySelectorAll('.dirty-pill')].length;
            const result = {};
            const check = (name, el, change, undo) => { change(el); refreshDirtyIndicators();
                const p = el.dirtyPill, b = p && p.getBoundingClientRect(), f = (el.type === 'checkbox' ? el.closest('label') : el).getBoundingClientRect();
                const near = !!b && b.width > 20 && b.right <= f.right + 1 && b.top < f.top && b.bottom > f.top - 6;
                const count = pills(); undo(el); refreshDirtyIndicators(); result[name] = { count, near, left: pills() }; };
            const text = (name, id) => { const el = document.getElementById(id), old = el.value; check(name, el, e => e.value = old + 'x', e => e.value = old); };
            const box = (name, el) => { const old = el.checked; check(name, el, e => e.checked = !old, e => e.checked = old); };
            switchView('main'); refreshDirtyIndicators();
            text('stammdaten', 'field_feld2'); text('titel', 'edit_title'); text('detailtext', 'edit_text');
            box('slave', document.getElementById('edit_role_slave'));
            switchView('admin');
            if (document.getElementById('headerInfoCardBody').classList.contains('hidden')) toggleAdminCard('headerInfo');
            if (document.getElementById('stammdatenFieldSettingsCardBody').classList.contains('hidden')) toggleStammdatenFieldSettingsCard();
            refreshDirtyIndicators();
            text('header', 'admin_header_info');
            const name = document.querySelector('[data-field-key-label="feld2"]'), old = name.value;
            check('feldname', name, e => e.value = old + 'x', e => e.value = old);
            box('uebersicht', document.querySelector('[data-field-key-overview="feld2"]'));
            switchView('main');
            return result;`);
        for (const [name, res] of Object.entries(r)) assert.deepEqual(res, { count: 1, near: true, left: 0 }, name);
        pass('Pille "geändert" genau am geaenderten Feld, nach Zuruecksetzen wieder weg');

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
