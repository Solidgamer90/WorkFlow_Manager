/**
 * Test "Messwerte exportieren" (seit 4.4.0): Auswertung ueber mehrere Anlagen,
 * CSV und Bedienung des Fensters.
 *
 *   npm run test:measurement-export
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const db_ = require('../db');
const { toCsv, csvCell } = require('../measurementExport');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-measure-export-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const outDir = process.env.MEASURE_EXPORT_OUT || tmp;
const wait = ms => new Promise(r => setTimeout(r, ms));

const measure = (value, more = {}) => ({ name: 'Breite', unit: 'mm', min: '9,9', max: '10,1', value, ...more });
const near = (actual, expected, text) => assert.ok(Math.abs(actual - expected) < 1e-9, `${text}: ${actual}`);

async function testDatabase() {
    const file = path.join(tmp, 'test.sqlite');
    const key = 'd'.repeat(64);
    let db = db_.initDatabase(file, key);
    db.exec('ALTER TABLE datasets DROP COLUMN created_at'); // Stand vor dem Export
    db.exec('ALTER TABLE entries DROP COLUMN template_name');
    db.prepare("INSERT INTO datasets (barcode, feld6) VALUES ('ALT', 'Vorlage A')").run();
    db.prepare("INSERT INTO entries (barcode, title, measurements) VALUES ('ALT', 'Messen', ?)").run(JSON.stringify([measure('10,3')]));
    db.close();
    db = db_.initDatabase(file, key);
    const created = barcode => db.prepare('SELECT created_at FROM datasets WHERE barcode = ?').get(barcode).created_at;
    assert.equal(created('ALT'), null, 'altes Anlegedatum bleibt unbekannt');

    // Wie im Programm: Stammdaten speichern, dann Vorlage importieren
    const add = async (barcode, template, steps, day) => {
        await db_.upsertStammdaten(db, { barcode, feld6: template });
        const { entries } = await db_.importEntries(db, barcode, steps, template);
        if (day) db.prepare('UPDATE datasets SET created_at = ? WHERE barcode = ?').run(new Date(`${day}T12:00:00`).toISOString(), barcode);
        return entries;
    };
    const one = (value, more, title = 'Messen') => [{ title, measurements: [measure(value, more)] }];
    await add('A1', 'Vorlage A', one('10'), '2026-12-01');
    assert.ok(!Number.isNaN(Date.parse(created('A1'))));
    const before = created('A1');
    await db_.upsertStammdaten(db, { barcode: 'A1', feld6: 'von Hand geändert' });
    assert.equal(created('A1'), before, 'Speichern aendert das Anlegedatum nicht');
    await add('A2', 'Vorlage A', one('9,8', {}, 'Messen (umbenannt)'), '2026-12-02');
    await add('A3', 'Vorlage A', one(''), '2026-12-03'); // nichts gemessen
    await add('A4', 'Vorlage A', one('10,2', { max: '10,3' }), '2026-12-04');
    await add('B1', 'Vorlage B', one('5'), '2026-12-05');
    await db_.setDatasetsArchived(db, ['A2'], true, 'anna');

    assert.deepEqual(await db_.getMeasurementTemplates(db), [{ template: 'Vorlage A', count: 4 }, { template: 'Vorlage B', count: 1 }]);
    const report = filter => db_.getMeasurementReport(db, { template: 'Vorlage A', ...filter });
    const barcodes = r => r.units.map(u => u.barcode);

    let r = await report({ mode: 'all' });
    assert.deepEqual(barcodes(r), ['ALT', 'A1', 'A2', 'A4'], 'aelteste zuerst, archivierte dabei, leere nicht');
    assert.equal(r.columns.length, 1, 'umbenannter Schritt ergibt keine zweite Spalte');
    const c = r.columns[0];
    assert.deepEqual([c.header, c.min, c.max, c.limitsChanged, c.count, c.lowest, c.highest, c.decimals],
        ['Breite [mm]', '9,9', '10,3', true, 4, 9.8, 10.3, 1]);
    near(c.mean, 10.075, 'Mittelwert');
    near(c.deviation, Math.sqrt(0.1475 / 3), 'Standardabweichung');
    // 10,3 und 9,8 liegen ausserhalb IHRER Grenzen, 10,2 nicht (dort galt schon max. 10,3)
    assert.equal(c.outside, 2);
    console.log('PASS: Zuordnung zur Vorlage, Kennzahlen, Grenzen beim jeweiligen Wert');

    assert.deepEqual(barcodes(await report({ mode: 'last', count: 2 })), ['A2', 'A4'], 'leere Anlage zaehlt nicht mit');
    assert.equal((await report({ mode: 'last' })).units.length, 4);
    r = await report({ mode: 'range', from: '2026-12-01', to: '2026-12-02' });
    assert.deepEqual([barcodes(r), r.withoutDate], [['A1', 'A2'], 1]);
    assert.deepEqual(barcodes(await report({ mode: 'range', from: '2026-12-02' })), ['A2', 'A4']);
    r = await report({ mode: 'last', count: 1 });
    assert.deepEqual([r.columns[0].count, r.columns[0].deviation], [1, null], 'ein Wert hat keine Streuung');
    assert.equal((await db_.getMeasurementReport(db, { template: 'gibt es nicht', mode: 'all' })).units.length, 0);
    for (const bad of [{ mode: 'last', count: 0 }, { mode: 'last', count: 1.5 }, { mode: 'range' }, { mode: 'range', from: '2026-12-05', to: '2026-12-01' }]) {
        await assert.rejects(report(bad), err => err.isUserError === true, JSON.stringify(bad));
    }
    console.log('PASS: letzte Anlagen, Zeitraum, falsche Eingaben');

    // Umbenennen, Papierkorb und ersetzter Arbeitsplan
    await db_.renameBarcode(db, 'A1', 'A1-neu', {});
    const { trashId } = await db_.deleteDataset(db, 'A2', 'anna');
    assert.deepEqual(barcodes(await report({ mode: 'all' })), ['ALT', 'A1-neu', 'A4'], 'Papierkorb zaehlt nicht mit');
    await db_.restoreTrash(db, trashId, {});
    assert.deepEqual(barcodes(await report({ mode: 'all' })), ['ALT', 'A1-neu', 'A2', 'A4'], 'Reihenfolge bleibt');
    await db_.replaceEntriesWithImport(db, 'B1', { feld6: 'Vorlage C' }, one('6'), 'anna', 'Vorlage C');
    assert.deepEqual((await db_.getMeasurementTemplates(db)).map(t => t.template), ['Vorlage A', 'Vorlage C']);
    console.log('PASS: Herkunft und Anlegedatum ueberstehen Umbenennen, Papierkorb und Ersetzen');

    // Gleiches Mass in mehreren Schritten, fehlender Wert, geaenderte Einheit
    const steps = (a, b, unit) => [
        { title: 'Vorne', measurements: [measure(a, { unit }), measure('-0,5', { name: '=Versatz', unit: '', min: '-1', max: '' })] },
        { title: 'Hinten; rechts', measurements: [measure(b, { unit })] },
        { title: 'Vorne', measurements: [measure('7', { unit })] }
    ];
    await add('0012', 'Vorlage D', steps('10', '', 'mm'), '2026-12-06');
    await add('D2', 'Vorlage D', steps('10,05', '11', 'mm'), '2026-12-07');
    await add('D3', 'Vorlage D', [{ title: 'Vorne', measurements: [measure('1', { unit: 'cm' })] }], '2026-12-08');
    r = await db_.getMeasurementReport(db, { template: 'Vorlage D', mode: 'all' });
    assert.equal(toCsv(r), [
        `Kennung;Angelegt am;Breite [cm];Vorne – Breite [mm];'=Versatz;"Hinten; rechts – Breite [mm]";Vorne – Breite (2) [mm]`,
        'Min;;9,9;9,9;-1;9,9;9,9',
        'Max;;10,1;10,1;;10,1;10,1',
        '0012;06.12.2026;;10;-0,5;;7',
        'D2;07.12.2026;;10,05;-0,5;11;7',
        'D3;08.12.2026;1;;;;'
    ].join('\r\n'));
    assert.deepEqual(r.columns.map(x => [x.count, x.outside]), [[1, 1], [2, 0], [2, 0], [1, 1], [2, 2]]);
    assert.equal(csvCell('-1'), "'-1", 'Texte bleiben vor Formeln geschuetzt');
    console.log('PASS: CSV mit mehreren Schritten, Luecken, negativen Zahlen und Formelschutz');

    // Die echten Handler aus main.js
    const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
    const handlers = {};
    const saved = path.join(tmp, 'export.csv');
    let answer = { canceled: false, filePath: saved }, suggested, writeError = null;
    const context = {
        console: { error() {} }, db, dbFunctions: db_, measurementsToCsv: toCsv,
        fs: { writeFileSync: (...args) => { if (writeError) throw writeError; fs.writeFileSync(...args); } },
        ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, safeDbCall: fn => fn(), requireRight: async key => assert.equal(key, 'measureExport'),
        createUserError: message => new Error(message), dialog: { showSaveDialog: async o => { suggested = o.defaultPath; return answer; } }
    };
    vm.runInNewContext([main.match(/function writeCsvFile[\s\S]*?\n\}\n/)[0],
        ...['getMeasurementTemplates', 'getMeasurementReport', 'exportMeasurementsCsv'].map(n => main.match(new RegExp(`ipcMain\\.handle\\('db:${n}'[\\s\\S]*?\\n\\}\\);`))[0])].join('\n'), context);
    const filter = { template: 'Vorlage D', mode: 'all' };
    assert.deepEqual(Object.keys(await handlers['db:getMeasurementReport'](null, filter)).sort(), ['columns', 'unitCount', 'withoutDate'], 'keine Einzelwerte an die Uebersicht');
    assert.equal((await handlers['db:exportMeasurementsCsv'](null, filter)).unitCount, 3);
    assert.match(suggested, /^Messwerte_Vorlage D_\d{4}-\d\d-\d\d\.csv$/);
    assert.equal(fs.readFileSync(saved, 'utf8'), '\uFEFF' + toCsv(r));
    writeError = Object.assign(new Error('x'), { code: 'EBUSY' });
    await assert.rejects(handlers['db:exportMeasurementsCsv'](null, filter), /noch in Excel/);
    answer = { canceled: true };
    assert.equal((await handlers['db:exportMeasurementsCsv'](null, filter)).canceled, true);
    await assert.rejects(handlers['db:exportMeasurementsCsv'](null, { template: 'fehlt', mode: 'all' }), /keine Messwerte/);
    db.close();
    console.log('PASS: Speichern als Datei, Abbrechen, Datei noch in Excel offen');
}

async function testUi() {
    const win = new BrowserWindow({ width: 1280, height: 720, show: false,
        webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
    const errors = [];
    win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
    await win.loadFile(path.join(root, 'workflow-manager.html'));
    await wait(2000);
    const page = js => win.webContents.executeJavaScript(`(async () => { ${js} })()`);
    const shot = async name => { await wait(300); fs.writeFileSync(path.join(outDir, name), (await win.webContents.capturePage()).toPNG()); };
    await page(`
        const $ = id => document.getElementById(id);
        window.T = {
            visible: id => !$(id).classList.contains('hidden'),
            rows: () => [...document.querySelectorAll('#measureExportBody tr')].map(tr => [...tr.children].map(td => td.textContent)),
            set: (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event($(id).type === 'number' ? 'input' : 'change')); },
            tick: ms => new Promise(r => setTimeout(r, ms || 60))
        };
        window.replaceDb = db => { const api = window.electronAPI; window.electronAPI = new Proxy(api, { get: (t, k) => k === 'db' ? db : t[k] }); };
        const db = window.electronAPI.db;
        window.filters = [];
        const original = db.getMeasurementReport;
        replaceDb(new Proxy(db, { get: (t, k) => k === 'getMeasurementReport'
            ? async f => { filters.push(f); return original(f); }
            : k === 'exportMeasurementsCsv' ? async f => { window.exported = f; return { success: true, data: { canceled: false, unitCount: 50 } }; } : t[k] }));`);

    let r = await page(`isAdminLevelActive = false; await openAllDatasetsModal(); const off = T.visible('measureExportBtn');
        isAdminLevelActive = true; await openAllDatasetsModal(); return [off, T.visible('measureExportBtn')];`);
    assert.deepEqual(r, [false, true], 'nur mit Admin Level oder Teamleitung');
    await shot('knopf.png');

    r = await page(`document.getElementById('measureExportBtn').click(); await T.tick();
        const $ = id => document.getElementById(id);
        return { open: T.visible('measureExportModal'), options: [...$('measureExportTemplate').options].map(o => o.textContent), filter: filters.at(-1),
            rows: T.rows(), red: $('measureExportBody').rows[0].cells[7].classList.contains('text-red-600'), hint: $('measureExportHint').textContent,
            count: T.visible('measureExportCount'), range: T.visible('measureExportRange'), save: !$('measureExportSaveBtn').disabled };`);
    assert.ok(r.open && r.count && !r.range && r.save && r.red);
    assert.deepEqual(r.options, ['Vorlage A – 128 Anlagen', 'Vorlage B – 12 Anlagen']);
    assert.deepEqual([r.filter.template, r.filter.mode, r.filter.count], ['Vorlage A', 'last', 100]);
    assert.deepEqual(r.rows[0], ['Durchmesser [mm]', '19,95 – 20,05 mm *', '100', '20,003', '19,94', '20,06', '0,0213', '3']);
    assert.deepEqual(r.rows[3], ['Drehzahl [U/min]', '–', '100', '1.498,2', '1.480', '1.512', '6,88', '–']);
    assert.match(r.hint, /^100 Anlagen mit Messwerten/);
    assert.match(r.hint, /Grenzen wurden zwischendurch geändert/);
    assert.ok(!r.hint.includes('weniger als etwa 20'));
    await shot('uebersicht.png');
    await page(`document.body.classList.add('dark')`);
    await shot('uebersicht-dunkel.png');
    await page(`document.body.classList.remove('dark')`);
    console.log('PASS: Uebersicht mit deutschen Zahlen, Ueberschreitungen rot, nur mit Rechten');

    // Beim Tippen bleibt Speichern gesperrt, bis die Uebersicht passt
    r = await page(`const save = document.getElementById('measureExportSaveBtn'); const n = filters.length;
        T.set('measureExportCount', '5'); T.set('measureExportCount', '50'); const locked = save.disabled; await saveMeasureExport(); const early = window.exported !== undefined;
        await T.tick(450); const calls = filters.length - n;
        save.click(); await T.tick(); return { locked, early, calls, count: window.exported.count, rows: T.rows()[0][2] };`);
    assert.deepEqual(r, { locked: true, early: false, calls: 1, count: 50, rows: '50' });

    r = await page(`const n = filters.length; T.set('measureExportMode', 'range'); await T.tick();
        const $ = id => document.getElementById(id);
        const out = { calls: filters.length - n, range: T.visible('measureExportRange'), count: T.visible('measureExportCount'), message: $('measureExportMessage').textContent, locked: $('measureExportSaveBtn').disabled };
        T.set('measureExportFrom', '2026-12-01'); await T.tick(); out.hint = $('measureExportHint').textContent; out.from = filters.at(-1).from; return out;`);
    assert.deepEqual([r.calls, r.range, r.count, r.message, r.locked, r.from], [0, true, false, 'Bitte ein Start- oder Enddatum auswählen.', true, '2026-12-01']);
    assert.match(r.hint, /3 Anlagen sind ohne Anlegedatum/);
    await shot('zeitraum.png');

    r = await page(`T.set('measureExportMode', 'all'); T.set('measureExportTemplate', 'Vorlage B'); await T.tick();
        const hint = document.getElementById('measureExportHint').textContent;
        closeMeasureExportModal(); await openMeasureExportModal();
        const kept = document.getElementById('measureExportTemplate').value;
        onAdminLevelDeactivated(); return { hint, kept, open: T.visible('measureExportModal'), button: T.visible('measureExportBtn') };`);
    assert.match(r.hint, /weniger als etwa 20 Werten/);
    assert.deepEqual([r.kept, r.open, r.button], ['Vorlage B', false, false]);

    // Import meldet die Vorlage mit
    r = await page(`const db = window.electronAPI.db; let sent;
        replaceDb(new Proxy(db, { get: (t, k) => k === 'importEntries' || k === 'replaceEntriesWithImport' ? async p => { sent = p.templateName; return { success: true, data: { entries: [] } }; } : t[k] }));
        const names = [];
        for (const replace of [false, true]) { sent = null; await finalizeImportWithSave({ targetBc: 'NEU', feld6: 'Vorlage A', parsedEntries: [{ title: 'x' }], replace }); names.push(sent); }
        return names;`);
    assert.deepEqual(r, ['Vorlage A', 'Vorlage A']);
    assert.deepEqual(errors, [], 'keine Konsolenfehler');
    win.destroy();
    console.log('PASS: Umfang, Zeitraum, Ende des Admin Levels, Import merkt sich die Vorlage');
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
