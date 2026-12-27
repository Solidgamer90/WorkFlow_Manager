/**
 * Test des Kennzeichens "Protokoll" je Arbeitsschritt: Datenbank, Ausdruck
 * und zentrale Einstellung.
 *
 *   npm run test:protocol
 */
const { app } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dbFunctions = require('../db');

const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const slice = main.slice(main.indexOf('function escapeHtml('), main.indexOf('// Lädt Datensatz, Status-Farben'));
const { buildReportHtml, normalizeReportSettings, resolveCentralReport } =
    new Function(slice + ';return { buildReportHtml, normalizeReportSettings, resolveCentralReport }')();

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-protocol-'));
app.setPath('userData', path.join(tmp, 'userdata'));

app.whenReady().then(async () => {
    let code = 0;
    try {
        const db = dbFunctions.initDatabase(path.join(tmp, 'test.sqlite'), 'e'.repeat(64));
        await dbFunctions.importEntries(db, '1', [
            { title: 'NURMASTER', text: '', status: 'Offen', role: 'master' },
            { title: 'BEIDES', text: '', status: 'Offen', role: 'slave', protocol: true },
            { title: 'NURPROTOKOLL', text: '', status: 'Offen', protocol: true },
            { title: 'NICHTS', text: '', status: 'Offen' }
        ]);
        const rows = () => db.prepare("SELECT * FROM entries WHERE title IN ('NURMASTER','BEIDES','NURPROTOKOLL','NICHTS') ORDER BY sort_order").all();
        assert.deepEqual(rows().map(r => [r.role, r.protocol]), [['master', 0], ['slave', 1], [null, 1], [null, 0]]);
        // Ohne Angabe (Statuswechsel) bleibt das Kennzeichen, mit Angabe wird es gesetzt
        const change = async (protocol) => {
            const row = rows()[1];
            await dbFunctions.updateEntry(db, { id: row.id, title: row.title, text: '', status: 'Offen', role: row.role, protocol, expectedUpdatedAt: row.updated_at });
            return rows()[1].protocol;
        };
        assert.deepEqual([await change(undefined), await change(false), await change(true)], [1, 0, 1]);
        console.log('PASS: Datenbank');

        const dataset = { barcode: '1', eintraege: rows() };
        const printed = html => ['NURMASTER', 'BEIDES', 'NURPROTOKOLL', 'NICHTS'].filter(t => html.includes(t));
        const html = options => buildReportHtml(dataset, {}, null, '1', 'a', null, options);
        assert.deepEqual(printed(html({})), ['NURMASTER', 'BEIDES', 'NURPROTOKOLL', 'NICHTS']);
        assert.deepEqual(printed(html({ protocol: true })), ['BEIDES', 'NURPROTOKOLL']);
        assert.deepEqual(printed(html({ protocol: true, roles: ['master'] })), ['BEIDES', 'NURPROTOKOLL'], 'Protokoll ersetzt Master/Slave');
        assert.deepEqual(printed(html({ roles: ['slave'] })), ['BEIDES']);

        const central = resolveCentralReport(normalizeReportSettings({ centralEnabled: true, protocolEnabled: true, centralRoles: 'protocol' }), { signName: 'Test' });
        assert.deepEqual(printed(html(central.options)), ['BEIDES', 'NURPROTOKOLL'], JSON.stringify(central.options));
        // Funktion abgeschaltet: die alte Auswahl "Protokoll" gilt als "Alle"
        const off = resolveCentralReport(normalizeReportSettings({ centralEnabled: true, centralRoles: 'protocol' }), { signName: 'Test' });
        assert.deepEqual(printed(html(off.options)), ['NURMASTER', 'BEIDES', 'NURPROTOKOLL', 'NICHTS']);
        assert.equal(normalizeReportSettings({ protocolEnabled: true }).protocolEnabled, false, 'ohne zentralen Ausdruck aus');
        console.log('PASS: Ausdruck und zentrale Einstellung');
        db.close();
    } catch (error) {
        console.error(error);
        code = 1;
    }
    app.exit(code);
});
