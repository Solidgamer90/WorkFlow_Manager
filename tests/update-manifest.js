/**
 * Test der Entscheidungslogik fuer Updates (reines Node, ohne Electron).
 *
 *   node tests/update-manifest.js
 *
 * Prueft, welcher Client welches Update bekommt - insbesondere, dass ein Client
 * mit alter Programmbasis NIE eine app.asar fuer eine neue Basis erhaelt.
 */
const assert = require('assert');
const shared = require('../update-shared');

const HASH = 'a'.repeat(64);
const KEY_OLD = shared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.11.1', revision: 1 });
const KEY_NEW = shared.makeRuntimeKey({ electron: '44.0.0', sqlite: '12.11.1', revision: 1 });

const files = { 'app-4.0.1.asar': 1000, 'runtime-4.0.0.zip': 5000, 'app-3.32.1.asar': 900 };
const getFileSize = name => (name in files ? files[name] : null);

function manifest(overrides) {
    return {
        schema: 1,
        version: '4.0.1',
        runtimeKey: KEY_NEW,
        changelog: 'Neu: Dinge',
        asar: { file: 'app-4.0.1.asar', size: 1000, sha256: HASH },
        runtime: { version: '4.0.0', runtimeKey: KEY_NEW, file: 'runtime-4.0.0.zip', size: 5000, sha256: HASH },
        ...overrides
    };
}

function evaluate(m, runningKey, installedVersion, sizes = getFileSize) {
    return shared.evaluateManifest(m, { runningKey, installedVersion, getFileSize: sizes });
}

// 1. Client mit alter Basis (Electron 43) bekommt bei neuer Basis das Runtime-Paket - NIE die neue app.asar.
{
    const { plan } = evaluate(manifest(), KEY_OLD, '3.32.0');
    assert.ok(plan, 'Plan erwartet');
    assert.strictEqual(plan.kind, 'runtime');
    assert.strictEqual(plan.version, '4.0.0');
    assert.strictEqual(plan.file, 'runtime-4.0.0.zip');
    assert.strictEqual(plan.changelog, 'Neu: Dinge');
}

// 2. Client mit neuer Basis bekommt die kleine app.asar.
{
    const { plan } = evaluate(manifest(), KEY_NEW, '4.0.0');
    assert.ok(plan);
    assert.strictEqual(plan.kind, 'asar');
    assert.strictEqual(plan.version, '4.0.1');
    assert.strictEqual(plan.file, 'app-4.0.1.asar');
}

// 3. Bereits aktuell / neuer als angeboten: kein Update, kein Problem.
for (const installed of ['4.0.1', '4.1.0']) {
    const r = evaluate(manifest(), KEY_NEW, installed);
    assert.strictEqual(r.plan, null);
    assert.ok(!r.problem);
}

// 4. Gleiche Basis, aber KEIN Runtime-Paket im Manifest und Client hat alte Basis -> Problem, kein Plan.
{
    const r = evaluate(manifest({ runtime: undefined }), KEY_OLD, '3.32.0');
    assert.strictEqual(r.plan, null);
    assert.ok(r.problem, 'fehlendes Runtime-Paket ist ein Publisher-Fehler');
}

// 5. Unvollstaendig kopierte Datei (falsche Groesse / fehlt): kein Plan, aber kein Dauerproblem.
{
    const partial = evaluate(manifest(), KEY_NEW, '4.0.0', () => 400);
    assert.strictEqual(partial.plan, null);
    assert.ok(!partial.problem);
    const missing = evaluate(manifest(), KEY_NEW, '4.0.0', () => null);
    assert.strictEqual(missing.plan, null);
    assert.ok(!missing.problem);
}

// 6. Runtime-Paket, dessen Schluessel nicht zum Manifest passt, wird abgelehnt.
{
    const r = evaluate(manifest({ runtime: { version: '3.99.0', runtimeKey: KEY_OLD, file: 'runtime-4.0.0.zip', size: 5000, sha256: HASH } }), KEY_OLD, '3.32.0');
    assert.strictEqual(r.plan, null);
    assert.ok(r.problem);
}

// 7. Gefaehrliche oder kaputte Eintraege werden abgelehnt.
for (const bad of [
    { file: '..\\..\\evil.asar', size: 10, sha256: HASH },
    { file: '../evil.asar', size: 10, sha256: HASH },
    { file: '..', size: 10, sha256: HASH },
    { file: 'C:\\evil.asar', size: 10, sha256: HASH },
    { file: 'app-4.0.1.asar', size: 0, sha256: HASH },
    { file: 'app-4.0.1.asar', size: 10, sha256: 'xyz' },
    { file: 'app-4.0.1.asar', size: 10 }
]) {
    const r = evaluate(manifest({ asar: bad }), KEY_NEW, '4.0.0', () => 10);
    assert.strictEqual(r.plan, null, 'Eintrag muss abgelehnt werden: ' + JSON.stringify(bad));
    assert.ok(r.problem);
}

// 8. Unbekanntes Format / kaputte Struktur.
assert.ok(evaluate(manifest({ schema: 2 }), KEY_NEW, '4.0.0').problem);
assert.ok(evaluate(manifest({ version: 'abc' }), KEY_NEW, '4.0.0').problem);
assert.ok(evaluate(manifest({ runtimeKey: '' }), KEY_NEW, '4.0.0').problem);
assert.ok(evaluate(null, KEY_NEW, '4.0.0').problem);

// 9. Versionsvergleich, Signatur, Namenspruefung.
assert.strictEqual(shared.compareVersions('3.10.0', '3.9.9'), 1);
assert.strictEqual(shared.compareVersions('3.31.0', '3.31.0'), 0);
assert.strictEqual(shared.compareVersions('3.31.0', 'x'), null);
assert.notStrictEqual(
    shared.planSignature({ kind: 'asar', source: 'manifest', version: '4.0.1', file: 'a', sha256: 'x' }),
    shared.planSignature({ kind: 'asar', source: 'manifest', version: '4.0.2', file: 'a', sha256: 'x' })
);
assert.ok(shared.isSafeItemName('Workflow Manager.exe'));
assert.ok(shared.isSafeItemName('chrome_100_percent.pak'));
assert.ok(!shared.isSafeItemName('a&b'));
assert.ok(!shared.isSafeItemName('ä.dll'));

// 10. Schluesselaufbau: jede Aenderung an Electron, SQLCipher oder Revision aendert den Schluessel.
assert.notStrictEqual(KEY_OLD, KEY_NEW);
assert.notStrictEqual(KEY_OLD, shared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.12.0', revision: 1 }));
assert.notStrictEqual(KEY_OLD, shared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.11.1', revision: 2 }));
assert.strictEqual(KEY_OLD, shared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.11.1', revision: undefined }), 'fehlende Revision = 1');

// 11. Pflichtupdate: ohne Angabe null; mit Angabe Frist + Veroeffentlichungszeit; ungueltige Werte werden sicher behandelt.
{
    const plain = evaluate(manifest({ runtimeKey: KEY_OLD }), KEY_OLD, '3.32.0').plan;
    assert.strictEqual(plain.mandatory, null);
    const iso = '2026-10-22T08:00:00.000Z';
    const withGrace = evaluate(manifest({ runtimeKey: KEY_OLD, mandatory: { graceDays: 3 }, publishedAt: iso }), KEY_OLD, '3.32.0').plan;
    assert.deepStrictEqual(withGrace.mandatory, { graceDays: 3, publishedAt: Date.parse(iso) });
    assert.deepStrictEqual(shared.readMandatory({ mandatory: { graceDays: -1 }, publishedAt: iso }), { graceDays: 0, publishedAt: Date.parse(iso) });
    assert.deepStrictEqual(shared.readMandatory({ mandatory: { graceDays: 999 }, publishedAt: iso }).graceDays, 30);
    assert.strictEqual(shared.readMandatory({ mandatory: { graceDays: 2 } }).publishedAt, null, 'ohne publishedAt keine Frist');
}

// 11b. Arten: Freigabe und Pflicht wirken auch in spaeteren kleinen Versionen weiter.
{
    const kinds = { pflicht: ['4.4.0', '4.10.0', 'x', 5], freigabe: ['4.5.0', '4.9.0', '5.0.0'] };
    const ev = (from, to) => { const r = shared.evaluateKinds(kinds, from, to); return r.mandatory ? 'pflicht' : r.approval; };
    assert.deepStrictEqual([ev('4.4.0', '4.4.9'), ev('4.4.0', '4.5.0'), ev('4.4.0', '4.9.3'), ev('4.5.0', '4.8.0'), ev('4.4.0', '4.10.1'), ev('4.4.0', '5.0.1'), ev('4.3.0', '4.4.0')],
        [null, '4.5.0', '4.9.0', null, 'pflicht', '5.0.0', 'pflicht']);
    assert.deepStrictEqual([undefined, null, {}, { freigabe: '4.5.0' }].map(k => shared.evaluateKinds(k, '4.0.0', '9.0.0').approval), [null, null, null, null], 'aeltere Manifeste');

    // GitHub: wartet auf die Freigabe. Netzlaufwerk: Das Kopieren ist die Freigabe, also Pflicht.
    const m = manifest({ kinds: { pflicht: [], freigabe: ['4.0.0'] }, runtimeKey: KEY_NEW });
    const plan = remoteFiles => shared.evaluateManifest(m, { runningKey: KEY_NEW, installedVersion: '3.32.0', getFileSize, remoteFiles }).plan;
    assert.deepStrictEqual([plan(true).approval, plan(true).mandatory], ['4.0.0', null]);
    assert.deepStrictEqual([plan(false).approval, plan(false).mandatory.graceDays], [null, 0]);
    // Die grosse Datei gehoert zu 4.0.0, die Freigabe erst zu 4.0.1: dafuer ist noch keine noetig
    const older = shared.evaluateManifest(manifest({ kinds: { freigabe: ['4.0.1'] } }), { runningKey: KEY_OLD, installedVersion: '3.32.0', getFileSize, remoteFiles: true }).plan;
    assert.deepStrictEqual([older.version, older.approval], ['4.0.0', null]);
    assert.strictEqual(shared.minVersionFor({ version: '4.9.1', kinds }, '4.9.1'), '4.9.0');
    assert.strictEqual(shared.minVersionFor({ version: '4.4.2', kinds }, '4.5.0'), '4.4.0', 'nur Veroeffentlichtes');
    assert.strictEqual(shared.minVersionFor({ version: '4.3.0', mandatory: { graceDays: 0 } }, '4.3.0'), '4.3.0', 'Manifest ohne Arten');
    assert.strictEqual(shared.minVersionFor({ version: '4.3.0', mandatory: { graceDays: 0 } }, '4.2.0'), null);
}

// 12. Pflichtupdate-Entscheidung je Instanz (Frist nur fuer bereits laufende Instanzen).
{
    const DAY = 24 * 60 * 60 * 1000;
    const pub = Date.parse('2026-10-22T08:00:00.000Z');
    const ev = (graceDays, startedAt, now, publishedAt = pub) => shared.evaluateMandatory({ graceDays, publishedAt }, startedAt, now);
    assert.strictEqual(shared.evaluateMandatory(null, 0, 0), null, 'kein Pflichtupdate');
    // Laufende Instanz, innerhalb der Frist: nicht blockierend, Deadline = pub + 3 Tage
    assert.deepStrictEqual(ev(3, pub - DAY, pub + DAY), { blocking: false, deadline: pub + 3 * DAY });
    // Laufende Instanz, Frist exakt abgelaufen bzw. danach: blockierend
    assert.strictEqual(ev(3, pub - DAY, pub + 3 * DAY).blocking, true);
    assert.strictEqual(ev(3, pub - DAY, pub + 4 * DAY).blocking, true);
    // Neu gestartete Instanz (nach Veroeffentlichung): sofort blockierend, trotz Frist
    assert.deepStrictEqual(ev(3, pub + 1000, pub + 2000), { blocking: true, deadline: null });
    // Frist 0 = sofort, auch fuer laufende Instanzen
    assert.strictEqual(ev(0, pub - DAY, pub + 1).blocking, true);
    // Ohne Veroeffentlichungszeit: fail-safe blockierend
    assert.strictEqual(ev(3, pub - DAY, pub, null).blocking, true);
}

// Update-Notes: bei mehr als 4000 Zeichen fallen ganze aeltere Versionsbloecke
// weg, statt mitten im Satz abzuschneiden (wie in HintHub).
{
    const block = v => `Version ${v}\n\nNeu:\n- ${'x'.repeat(900)}`;
    const sep = '\n\n----------------------------------------\n\n';
    const notes = ['3.40.0', '3.39.0', '3.38.0', '3.37.0', '3.36.0'].map(block).join(sep);
    assert.ok(notes.length > shared.CHANGELOG_MAX_CHARS);
    const cut = shared.truncateChangelog(notes);
    assert.ok(cut.length <= shared.CHANGELOG_MAX_CHARS);
    assert.ok(cut.startsWith('Version 3.40.0'), 'neueste Version bleibt oben');
    assert.ok(cut.endsWith('x'), 'endet mit einem vollstaendigen Versionsblock');
    assert.ok(!cut.includes('Version 3.36.0'), 'aelteste Version faellt weg');
    // CRLF (Datei unter Windows bearbeitet) wird genauso behandelt.
    assert.strictEqual(shared.truncateChangelog(notes.replace(/\n/g, '\r\n')).replace(/\r\n/g, '\n'), cut);
    // Kurzer Text bleibt unveraendert, Text ohne Trennlinie wird hart gekuerzt.
    assert.strictEqual(shared.truncateChangelog('  Neu: Dinge \n'), 'Neu: Dinge');
    assert.strictEqual(shared.truncateChangelog('y'.repeat(5000)).length, shared.CHANGELOG_MAX_CHARS);
    // Manifest-Pfad nutzt dieselbe Kuerzung.
    assert.strictEqual(evaluate(manifest({ changelog: notes }), KEY_NEW, '3.33.0').plan.changelog, cut);
}

console.log('Alle Manifest-Tests bestanden.');
