/**
 * Test "Stichwort-Markierung in Alle Datensaetze" (seit 4.4.0 einstellbar): Wort und
 * Schalter in der Datenbank, Kachel in den Einstellungen und Anzeige.
 *
 *   npm run test:title-marker
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const db_ = require('../db');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-title-marker-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const outDir = process.env.TITLE_MARKER_OUT || tmp;
const wait = ms => new Promise(r => setTimeout(r, ms));

async function testDatabase() {
    const db = db_.initDatabase(path.join(tmp, 'test.sqlite'), 'c'.repeat(64));
    db.prepare('DELETE FROM datasets').run();
    const steps = {
        A: ['Reklamation: Lack', 'Offen'], B: ['Reklamationsbogen ablegen', 'Offen'], C: ['REKLAMATION Teile', 'Erledigt'],
        D: ['Öl nachfüllen', 'Offen'], E: ['Altöl entsorgen', 'Offen'], F: ['Rückruf (Kunde)', 'Offen'], G: ['Test 100% fertig', 'Offen']
    };
    for (const [barcode, [title, status]] of Object.entries(steps)) await db_.importEntries(db, barcode, [{ title, status }]);
    const marked = async () => (await db_.getAllDatasets(db)).filter(d => d.has_marked_step).map(d => d.barcode).sort().join('');

    assert.deepEqual(await db_.getTitleMarker(db), { enabled: false, word: '' }, 'erst nach dem Einschalten');
    assert.equal(await marked(), '');
    await db_.setTitleMarker(db, { enabled: true, word: 'Reklamation' });
    assert.equal(await marked(), 'A', 'ganzes Wort, Gross/klein egal, nur offene Schritte');
    for (const [word, expected] of [['öl', 'D'], ['RÜCKRUF', 'F'], ['100%', 'G'], ['.*', ''], ['Rückruf (Kunde)', 'F'], ['gibtsnicht', '']]) {
        await db_.setTitleMarker(db, { enabled: true, word });
        assert.equal(await marked(), expected, word);
    }
    assert.deepEqual(await db_.setTitleMarker(db, { enabled: false, word: '  Öl   neu ' }), { enabled: false, word: 'Öl neu' });
    await db_.setTitleMarker(db, { enabled: false, word: 'Öl' });
    assert.equal(await marked(), '', 'ausgeschaltet');
    assert.deepEqual(await db_.getTitleMarker(db), { enabled: false, word: 'Öl' }, 'Wort bleibt gemerkt');
    await assert.rejects(db_.setTitleMarker(db, { enabled: true, word: '  ' }), err => err.isUserError === true);
    db.close();
    console.log('PASS: Standard aus, eigenes Wort auch mit Umlaut und Sonderzeichen, Abschalten');
}

async function testUi() {
    const win = new BrowserWindow({ width: 1400, height: 900, show: false,
        webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
    const errors = [];
    win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
    await win.loadFile(path.join(root, 'workflow-manager.html'));
    await wait(2000);
    const page = js => win.webContents.executeJavaScript(`(async () => { ${js} })()`);
    const shot = async name => { await wait(300); fs.writeFileSync(path.join(outDir, name), (await win.webContents.capturePage()).toPNG()); };
    await page(`window.$$ = id => document.getElementById(id); window.tick = ms => new Promise(r => setTimeout(r, ms || 100));
        window.toasts = []; const original = showToast; showToast = (m, ...a) => { toasts.push(m); return original(m, ...a); };
        window.legend = async () => { await openAllDatasetsModal(); const l = $$('allDatasetsMarkerLegend');
            const out = [getComputedStyle(l).display !== 'none', l.textContent.trim(), [...document.querySelectorAll('#allDatasetsTableBody tr')].filter(tr => tr.title.startsWith('Stichwort-Markierung')).length];
            closeAllDatasetsModal(); return out; };`);

    let r = await page(`return legend();`);
    assert.deepEqual(r, [true, 'Stichwort-Markierung = enthält einen noch nicht erledigten Arbeitsschritt mit „Reklamation“ im Titel', 1]);

    r = await page(`isAdminLevelActive = true; hasWriteAccess = true; switchView('admin'); await tick(); toggleStammdatenFieldSettingsCard(); await tick();
        const card = $$('stammdatenFieldSettingsCard'), word = $$('admin_title_marker_word'), on = $$('admin_title_marker_enabled'), out = { start: [on.checked, word.value, word.disabled] };
        word.value = '<b>Öl</b>'; refreshDirtyIndicators(); out.dirty = card.classList.contains('settings-dirty');
        await refreshTitleMarker(); out.kept = word.value; // laufendes Nachladen ueberschreibt die Eingabe nicht
        leaveSettings(); out.asked = $$('settingsUnsavedList').textContent; out.first = card.querySelector('input') === on; discardSettingsAndProceed(); out.discarded = word.value;
        switchView('admin'); await tick(); word.value = ' ';
        const db = window.electronAPI.db, api = window.electronAPI; let fieldsSaved = 0;
        const spyDb = new Proxy(db, { get: (t, k) => k === 'updateStammdatenFieldSettings' ? async s => { fieldsSaved++; return t[k](s); } : t[k] });
        window.electronAPI = new Proxy(api, { get: (t, k) => k === 'db' ? spyDb : t[k] });
        await saveStammdatenFieldSettings(); out.empty = [toasts.at(-1), savedTitleMarker.word, fieldsSaved];
        word.value = ' <b>Öl</b> '; card.querySelector('button[onclick="saveStammdatenFieldSettings()"]').click(); await tick(300); refreshDirtyIndicators(); out.saved = [toasts.at(-1), word.value, card.classList.contains('settings-dirty'), fieldsSaved];
        return out;`);
    assert.deepEqual(r, {
        start: [true, 'Reklamation', false], dirty: true, kept: '<b>Öl</b>', asked: 'Textfelder', first: true, discarded: 'Reklamation',
        empty: ['Bitte ein Stichwort für die Markierung eingeben.', 'Reklamation', 0], saved: ['Einstellungen gespeichert.', '<b>Öl</b>', false, 1]
    });
    await page(`$$('stammdatenFieldSettingsCard').scrollIntoView({ block: 'start' });`);
    await shot('kachel.png');
    await page(`document.body.classList.add('dark')`);
    await shot('kachel-dunkel.png');
    await page(`document.body.classList.remove('dark')`);

    r = await page(`switchView('main'); return legend();`);
    assert.match(r[1], /mit „<b>Öl<\/b>“ im Titel$/, 'Wort wird als Text ausgegeben');

    r = await page(`switchView('admin'); await tick(); $$('admin_title_marker_enabled').click(); const locked = $$('admin_title_marker_word').disabled;
        await saveStammdatenFieldSettings(); switchView('main'); const l = await legend(); return { locked, shown: l[0] };`);
    assert.deepEqual(r, { locked: true, shown: false }, 'ausgeschaltet ohne Legende');
    assert.deepEqual(errors, [], 'keine Konsolenfehler');
    win.destroy();
    console.log('PASS: Kachel, Rueckfrage beim Verlassen, Legende folgt der Einstellung');
}

app.whenReady().then(async () => {
    let code = 0;
    try {
        await testDatabase();
        await testUi();
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        code = 1;
    } finally {
        try { fs.rmSync(tmp, { recursive: true, force: true }); } catch (e) { /* Windows haelt userData noch fest */ }
        app.exit(code);
    }
});
