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

// 11. Pflichtupdate: gilt immer sofort, eine Frist aus alten Manifesten zaehlt nicht.
{
    const plain = evaluate(manifest({ runtimeKey: KEY_OLD }), KEY_OLD, '3.32.0').plan;
    assert.strictEqual(plain.mandatory, false);
    const old = evaluate(manifest({ runtimeKey: KEY_OLD, mandatory: { graceDays: 3 } }), KEY_OLD, '3.32.0').plan;
    assert.strictEqual(old.mandatory, true);
}

// 11b. Pflichtversionen wirken auch in spaeteren kleinen Versionen weiter.
{
    const kinds = { pflicht: ['4.4.0', '4.10.0', 'x', 5] };
    assert.deepStrictEqual(shared.readKinds(kinds), { pflicht: ['4.4.0', '4.10.0'] });
    assert.deepStrictEqual(shared.readKinds({ pflicht: [], freigabe: ['4.5.0'] }), { pflicht: [] }, 'alte Angabe wird uebergangen');

    const m = manifest({ kinds: { pflicht: ['4.0.0'] }, runtimeKey: KEY_NEW });
    const mandatory = (installedVersion, remoteFiles) => shared.evaluateManifest(m, { runningKey: KEY_NEW, installedVersion, getFileSize, remoteFiles }).plan.mandatory;
    assert.deepStrictEqual([mandatory('3.32.0', true), mandatory('3.32.0', false), mandatory('4.0.0', true)], [true, true, false]);
    assert.strictEqual(shared.minVersionFor({ version: '4.10.1', kinds }, '4.10.1'), '4.10.0');
    assert.strictEqual(shared.minVersionFor({ version: '4.4.2', kinds }, '4.5.0'), '4.4.0', 'nur Veroeffentlichtes');
    assert.strictEqual(shared.minVersionFor({ version: '4.3.0', mandatory: { graceDays: 0 } }, '4.3.0'), '4.3.0', 'Manifest ohne Arten');
    assert.strictEqual(shared.minVersionFor({ version: '4.3.0', mandatory: { graceDays: 0 } }, '4.2.0'), null);
}

// 12. Pflichtliste: hoechstens drei Eintraege, die letzte Pflichtversion geht nie verloren.
{
    const { setKind, findLostMandatory } = require('../tools/set-update-kind');
    const live = { pflicht: ['4.4.0', '4.4.1', '4.4.2', '4.5.1'] };
    const next = setKind(live, '4.10.0', 'pflicht');
    assert.deepStrictEqual(next.pflicht, ['4.4.2', '4.5.1', '4.10.0']);
    assert.strictEqual(findLostMandatory(live, next, '4.10.0'), null, 'alte Eintraege duerfen herausfallen');
    // Aelteres Programm: weiterhin Pflicht, auch in der normalen Version danach
    const m = manifest({ version: '4.11.0', kinds: setKind(next, '4.11.0', 'normal'), runtimeKey: KEY_OLD });
    m.asar.file = 'app-4.11.0.asar';
    const mandatory = installedVersion => shared.evaluateManifest(m, { runningKey: KEY_OLD, installedVersion, getFileSize, remoteFiles: true }).plan.mandatory;
    assert.deepStrictEqual(['4.3.0', '4.5.1', '4.10.0'].map(mandatory), [true, true, false]);
    // Umentschieden: erst Pflicht, dann doch normal
    const back = setKind(next, '4.10.0', 'normal');
    assert.deepStrictEqual(back.pflicht, ['4.4.2', '4.5.1']);
    assert.strictEqual(findLostMandatory(live, back, '4.10.0'), null);
    assert.strictEqual(findLostMandatory(next, back, '4.10.0'), null, 'dieselbe Version erneut hochgeladen');
    // Letzte Pflichtversion fehlt
    assert.strictEqual(findLostMandatory(live, { pflicht: ['4.4.2'] }, '4.10.0'), '4.5.1');
    assert.strictEqual(findLostMandatory(live, { pflicht: [] }, '4.10.0'), '4.5.1');
    assert.strictEqual(findLostMandatory({}, { pflicht: [] }, '4.10.0'), null);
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
