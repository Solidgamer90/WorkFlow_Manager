/**
 * Test der Druck-/PDF-Optionen (seit 3.50.0): Standard sieht aus wie bisher,
 * Aenderungsverlauf und leere Stammdaten-Felder lassen sich abwaehlen.
 *
 *   npm run test:report-options
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

// Sonst bleibt Electron nach einem Fehler vor app.whenReady offen stehen
process.on('uncaughtException', err => { console.error(err); app.exit(1); });

const root = path.join(__dirname, '..');
const norm = s => s.replace(/\r\n/g, '\n');
function loadBuilder(text) {
    const a = text.indexOf('function escapeHtml(');
    const b = text.indexOf('// Lädt Datensatz, Status-Farben');
    return new Function(text.slice(a, b) + ';return buildReportHtml')();
}
const current = loadBuilder(norm(fs.readFileSync(path.join(root, 'main.js'), 'utf8')));
// Stand vor 3.50.0 (Commit 3.49.0), nur zum Vergleich des Standard-Ergebnisses
const before = loadBuilder(norm(execFileSync('git', ['show', 'f59b956:main.js'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 })));

const hist = [{ changed_at: '2026-12-18T10:00:00', initials: 'AB', field_name: 'Status', new_value: 'ERLEDIGT', status: 'ERLEDIGT' }];
const dataset = {
    barcode: 'B1', feld1: 'A', feld2: '', feld3: '  ', feld4: 'D', feld5: '<b>x</b>', feld6: '', feld7: '', feld8: '', feld9: '9', feld10: '',
    eintraege: [{ title: 'T1', text: 'Zeile 1\nZeile 2', status: 'OFFEN', history: hist }, { title: 'T2', text: '', status: 'OFFEN', history: [] }]
};
const labels = { feld1: 'Eins', feld2: 'Zwei', feld3: 'Drei', feld4: 'Vier', feld5: 'Fuenf', feld6: 'Sechs', feld7: 'Sieben', feld8: 'Acht', feld9: 'Neun', feld10: 'Zehn' };
const build = (fn, options) => fn(dataset, {}, null, '3.50.0', '', labels, options).replace(/\s*<title>[^<]*<\/title>/, '').replace(' -webkit-print-color-adjust: exact; print-color-adjust: exact;', '').replace(/\d\d:\d\d Uhr(?! –)/g, 'HH:MM Uhr')
    .replace(/\s*table\.arbeitsschritte td\.role-cell-[^\n]*/g, '').replace(/\s*\.role-dot[^\n]*/g, '') // Master/Slave-Markierung (seit 3.50.11), nur CSS
    .replace(/\.report-logo \{[^}]*\}/, '') // Logo-Groesse gehoert zum neuen, breiteren Logo
    .replace(/\s*\.footer \{[^\n]*/, '').replace(/\s*<p class="footer">[^\n]*?<\/p>/, '').replace(/ · WorkFlow Manager[^<]*(?=<\/p>)/, '') // Version steht seit 4.4.0 oben beim Titel
    .replace('<h1>Arbeitsschrittprotokoll</h1>', '<h1>Workflow Manager - Datensatz-Export</h1>') // Titel seit 4.3.1
    .replace('<td class="label">Barcode</td>', '<td class="label">Kennung</td>') // seit 4.3.1
    .replace('<th>Zusatzfeld 2</th>', '<th>Detaillierter Text</th>'); // Name seit 4.4.0
const labelCells = html => [...html.matchAll(/<td class="label">([^<]*)<\/td>/g)].map(m => m[1]);

assert.equal(build(current), build(before), 'Standard ohne Optionen muss wie bisher aussehen');
assert.equal(build(current, { includeHistory: true, hideEmptyFields: false }), build(before));
assert.equal(build(current, { includeHistory: 'ja', hideEmptyFields: 1 }), build(before), 'nur echte Booleans wirken');
assert.match(current(dataset, {}, null, '', '', labels), /<title>Arbeitsschrittprotokoll_B1<\/title>/);
assert.match(current({ ...dataset, barcode: 'a/b:c<d' }, {}, null, '', '', labels), /<title>Arbeitsschrittprotokoll_a_b_c&lt;d<\/title>|<title>Arbeitsschrittprotokoll_a_b_c_d<\/title>/);
const withVersion = current(dataset, {}, null, '4.4.0', '', labels);
assert.match(withVersion, /<p class="subtitle">Erstellt am [^<]* Uhr · WorkFlow Manager v4\.4\.0<\/p>/);
assert.equal(withVersion.split(/WorkFlow Manager/i).length, 2, 'nur noch oben beim Titel');
assert.ok(!withVersion.includes('automatisch generierter Export'));
console.log('PASS: default output identical to 3.49.0 (plus document title)');

const noHistory = build(current, { includeHistory: false });
assert.ok(!noHistory.includes('Änderungsverlauf') && !noHistory.includes('class="history"') && !noHistory.includes('ERLEDIGT Uhr'));
assert.equal((noHistory.match(/<th>/g) || []).length, 3);
assert.deepEqual(labelCells(noHistory), ['Kennung', ...Object.values(labels).slice(0, 2), 'Vier', 'Drei', ...['Fuenf', 'Sechs', 'Sieben', 'Acht', 'Neun', 'Zehn']].filter(Boolean));
assert.ok(dataset.eintraege.every(e => e.history !== undefined));
assert.match(current(dataset, {}, null, '', '', labels), /print-color-adjust: exact/);
console.log('PASS: history column can be removed');

const hidden = build(current, { hideEmptyFields: true });
assert.deepEqual(labelCells(hidden), ['Kennung', 'Eins', 'Vier', 'Fuenf', 'Neun'], 'leere und nur-Leerzeichen-Felder fallen weg, Reihenfolge wie in der App');
assert.ok(hidden.includes('&lt;b&gt;x&lt;/b&gt;') && !hidden.includes('<b>x</b>'));
assert.ok(hidden.includes('Änderungsverlauf'));
console.log('PASS: empty Stammdaten fields can be hidden');

// Master/Slave: Markierung und Auswahl der Arbeitsschritte (seit 3.50.11)
const roleData = { ...dataset, eintraege: [
    { title: 'Hauptschritt', text: '', status: 'OFFEN', role: 'master', history: [] },
    { title: 'Teilschritt', text: '', status: 'OFFEN', role: 'slave', history: [] },
    { title: 'Normalschritt', text: '', status: 'OFFEN', history: [] }
] };
const titlesOf = html => [...html.matchAll(/<td(?: class="role-cell[^"]*")?>(?:<span class="role-dot[^>]*>[MS]<\/span> )?([^<]*)<\/td>\s*<td class="text">/g)].map(m => m[1]);
const roleHtml = options => current(roleData, {}, null, '', '', labels, options);
assert.deepEqual(titlesOf(roleHtml()), ['Hauptschritt', 'Teilschritt', 'Normalschritt'], 'Standard: alle Arbeitsschritte');
assert.deepEqual(titlesOf(roleHtml({ roles: ['master'] })), ['Hauptschritt']);
assert.deepEqual(titlesOf(roleHtml({ roles: ['slave'] })), ['Teilschritt']);
assert.deepEqual(titlesOf(roleHtml({ roles: ['master', 'slave'] })), ['Hauptschritt', 'Teilschritt']);
assert.deepEqual(titlesOf(roleHtml({ roles: ['quatsch'] })), ['Hauptschritt', 'Teilschritt', 'Normalschritt'], 'ungueltige Rollen: alle');
assert.match(roleHtml(), /role-dot role-master"[^>]*>M</); assert.match(roleHtml(), /role-dot role-slave"[^>]*>S</);
const noMarks = roleHtml({ showRoleMarks: false });
assert.ok(!noMarks.includes('<span class="role-dot') && !noMarks.includes('class="role-cell'), 'ohne Markierung kein M/S und kein Streifen');
console.log('PASS: Master/Slave marks and role selection');

const none = fn => fn({ ...dataset, eintraege: [] }, {}, null, '', '', labels, { includeHistory: false });
assert.match(none(current), /colspan="3"/);
assert.match(fn4(), /colspan="4"/);
function fn4() { return current({ ...dataset, eintraege: [] }, {}, null, '', '', labels); }
console.log('PASS: empty step list spans the right number of columns');

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        for (const options of [undefined, { includeHistory: false, hideEmptyFields: true }]) {
            const win = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
            const tmp = path.join(require('node:os').tmpdir(), 'wfm-report-options-' + process.pid + '.html');
            fs.writeFileSync(tmp, current(dataset, {}, null, '3.50.0', '', labels, options));
            await win.loadFile(tmp);
            fs.unlinkSync(tmp);
            const pdf = await win.webContents.printToPDF({ printBackground: true, pageSize: 'A4' });
            assert.ok(pdf.slice(0, 4).toString() === '%PDF' && pdf.length > 5000);
            const widths = await win.webContents.executeJavaScript(`[...document.querySelectorAll('table.arbeitsschritte tbody tr:first-child td')].map(td => Math.round(td.offsetWidth))`);
            if (options) assert.equal(widths.length, 3); else assert.equal(widths.length, 4);
            win.destroy();
        }
        console.log('PASS: PDF is created with and without the options');
    } catch (err) { console.error(err); code = 1; }
    app.exit(code);
});
