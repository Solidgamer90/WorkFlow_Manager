/**
 * Test der GitHub-Update-Quelle (reines Node, ohne Electron und ohne Internet).
 *
 *   node tests/update-github.js
 *
 * Ein lokaler HTTP-Server spielt GitHub: manifest.json + manifest.sig unter
 * releases/latest/download/, Pakete unter releases/download/<tag>/.
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const shared = require('../update-shared');
const { createGithubSource } = require('../update-github');

const keyPair = crypto.generateKeyPairSync('ed25519');
const privatePem = keyPair.privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicPem = keyPair.publicKey.export({ type: 'spki', format: 'pem' });
const otherPublicPem = crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' });

const asarBytes = crypto.randomBytes(300000);
const asarHash = crypto.createHash('sha256').update(asarBytes).digest('hex');
const KEY = shared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.11.1', revision: 1 });

function makeManifest(overrides = {}) {
    return {
        schema: 1, version: '9.9.9', runtimeKey: KEY, changelog: 'Neu', publishedAt: new Date().toISOString(),
        asar: { file: 'app-9.9.9.asar', size: asarBytes.length, sha256: asarHash },
        ...overrides
    };
}

const state = { manifestBytes: null, signature: null, files: {}, hits: [] };
function publish(manifest, { sign = true } = {}) {
    state.manifestBytes = Buffer.from(JSON.stringify(manifest));
    state.signature = sign ? shared.signBytes(state.manifestBytes, privatePem) : 'AAAA';
}

const server = http.createServer((req, res) => {
    state.hits.push(req.url);
    const reply = (code, body) => { res.writeHead(code); res.end(body); };
    if (req.url === '/repo/releases/latest/download/manifest.json') return state.manifestBytes ? reply(200, state.manifestBytes) : reply(404, '');
    if (req.url === '/repo/releases/latest/download/manifest.sig') return state.signature ? reply(200, state.signature) : reply(404, '');
    const m = /^\/repo\/releases\/download\/(v[\d.]+)\/(.+)$/.exec(req.url);
    if (m && state.files[m[1] + '/' + m[2]]) return reply(200, state.files[m[1] + '/' + m[2]]);
    reply(404, '');
});

async function expectReject(promise, pattern, label) {
    try { await promise; } catch (err) { assert.match(err.message, pattern, label); return; }
    assert.fail(label + ': es wurde kein Fehler geworfen');
}

(async () => {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const repositoryUrl = `http://127.0.0.1:${server.address().port}/repo`;
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wfm-gh-test-'));
    const source = createGithubSource({ fetchFn: fetch, publicKey: publicPem, fsImpl: fs, repositoryUrl });

    // Signatur: Roundtrip, Manipulation, falscher Schluessel, Muell
    {
        const bytes = Buffer.from('{"a":1}');
        const sig = shared.signBytes(bytes, privatePem);
        assert.ok(shared.verifySignature(bytes, sig, publicPem));
        assert.ok(!shared.verifySignature(Buffer.from('{"a":2}'), sig, publicPem), 'manipulierte Daten');
        assert.ok(!shared.verifySignature(bytes, sig, otherPublicPem), 'fremder Schluessel');
        assert.ok(!shared.verifySignature(bytes, 'kaputt', publicPem), 'Muell als Signatur');
        assert.ok(!shared.verifySignature(bytes, '', publicPem), 'leere Signatur');
    }

    // Manifest laden
    publish(makeManifest());
    const { manifest } = await source.fetchLatestManifest();
    assert.strictEqual(manifest.version, '9.9.9');

    // Manifest einer bestimmten Version: eigene Signatur, richtige Version
    const older = Buffer.from(JSON.stringify(makeManifest({ version: '9.9.8' })));
    state.files['v9.9.8/manifest.json'] = older;
    state.files['v9.9.8/manifest.sig'] = Buffer.from(shared.signBytes(older, privatePem));
    state.files['v9.9.7/manifest.json'] = older;
    state.files['v9.9.7/manifest.sig'] = state.files['v9.9.8/manifest.sig'];
    assert.strictEqual((await source.fetchManifestOf('9.9.8')).manifest.version, '9.9.8');
    await expectReject(source.fetchManifestOf('9.9.7'), /enthält die Version 9.9.8/, 'falsche Version');
    await expectReject(source.fetchManifestOf('9.9.6'), /nicht erreichbar/, 'kein Release');
    await expectReject(source.fetchManifestOf('../x'), /Release-Tag/, 'ungueltiger Tag');
    state.files['v9.9.8/manifest.sig'] = Buffer.from('kaputt');
    await expectReject(source.fetchManifestOf('9.9.8'), /Signatur/, 'Signatur der einzelnen Version');

    publish(makeManifest(), { sign: false });
    await expectReject(source.fetchLatestManifest(), /Signatur/, 'ungueltige Signatur');

    const wrongKeySource = createGithubSource({ fetchFn: fetch, publicKey: otherPublicPem, fsImpl: fs, repositoryUrl });
    publish(makeManifest());
    await expectReject(wrongKeySource.fetchLatestManifest(), /Signatur/, 'falscher oeffentlicher Schluessel');

    // Manifest nach dem Signieren veraendert (z.B. anderer Hash) -> abgelehnt
    publish(makeManifest());
    state.manifestBytes = Buffer.from(JSON.stringify(makeManifest({ changelog: 'untergeschoben' })));
    await expectReject(source.fetchLatestManifest(), /Signatur/, 'manipuliertes Manifest');

    state.manifestBytes = null; state.signature = null;
    await expectReject(source.fetchLatestManifest(), /nicht erreichbar|HTTP 404/, 'kein Release');

    const unreachable = createGithubSource({ fetchFn: fetch, publicKey: publicPem, fsImpl: fs, repositoryUrl: 'http://127.0.0.1:1/repo' });
    await expectReject(unreachable.fetchLatestManifest(), /nicht erreichbar/, 'Server nicht erreichbar');

    // Plan aus dem Manifest (GitHub: Dateien nicht vor Ort)
    {
        const evalCtx = { runningKey: KEY, installedVersion: '9.9.0', remoteFiles: true, getFileSize: () => null };
        const { plan } = shared.evaluateManifest(makeManifest(), evalCtx);
        assert.ok(plan);
        assert.strictEqual(plan.kind, 'asar');
        assert.strictEqual(plan.releaseTag, 'v9.9.9');

        const runtimeManifest = makeManifest({
            runtimeKey: shared.makeRuntimeKey({ electron: '44.0.0', sqlite: '12.11.1', revision: 1 }),
            runtime: { version: '9.9.5', runtimeKey: shared.makeRuntimeKey({ electron: '44.0.0', sqlite: '12.11.1', revision: 1 }),
                releaseTag: 'v9.9.5', file: 'runtime-9.9.5.zip', size: 5000, sha256: 'b'.repeat(64) }
        });
        const rt = shared.evaluateManifest(runtimeManifest, evalCtx).plan;
        assert.strictEqual(rt.kind, 'runtime');
        assert.strictEqual(rt.releaseTag, 'v9.9.5', 'Runtime-Paket kommt aus seinem eigenen (aelteren) Release');

        const badTag = shared.evaluateManifest(makeManifest({ asar: { ...makeManifest().asar, releaseTag: 'v1/../../x' } }), evalCtx);
        assert.strictEqual(badTag.plan, null);
        assert.ok(badTag.problem, 'Pfad im Tag wird als Fehler gemeldet');

        const none = shared.evaluateManifest(makeManifest({ version: '9.9.0' }), evalCtx);
        assert.strictEqual(none.plan, null, 'gleiche Version ist kein Update');
    }

    // Download
    state.files['v9.9.9/app-9.9.9.asar'] = asarBytes;
    const asset = { tag: 'v9.9.9', file: 'app-9.9.9.asar', size: asarBytes.length, sha256: asarHash, destPath: path.join(tmp, 'ok.bin') };
    await source.downloadAsset(asset);
    assert.ok(fs.readFileSync(asset.destPath).equals(asarBytes), 'Datei unveraendert gespeichert');

    await expectReject(source.downloadAsset({ ...asset, sha256: 'c'.repeat(64), destPath: path.join(tmp, 'badhash.bin') }), /Prüfsumme/, 'falscher Hash');
    assert.ok(!fs.existsSync(path.join(tmp, 'badhash.bin')), 'fehlerhafte Datei wird entfernt');
    await expectReject(source.downloadAsset({ ...asset, size: asarBytes.length - 1, destPath: path.join(tmp, 'big.bin') }), /größer/, 'groesser als Manifest');
    assert.ok(!fs.existsSync(path.join(tmp, 'big.bin')));
    await expectReject(source.downloadAsset({ ...asset, size: asarBytes.length + 1, destPath: path.join(tmp, 'small.bin') }), /Bytes/, 'kleiner als Manifest');
    assert.ok(!fs.existsSync(path.join(tmp, 'small.bin')));
    await expectReject(source.downloadAsset({ ...asset, file: 'fehlt.asar', destPath: path.join(tmp, 'missing.bin') }), /404/, 'Asset fehlt');
    await expectReject(source.downloadAsset({ ...asset, tag: 'v1/../x' }), /Release-Tag/, 'unsicherer Tag');
    await expectReject(source.downloadAsset({ ...asset, file: '../evil' }), /Dateiname/, 'unsicherer Dateiname');

    // Mindestversion
    assert.ok(shared.isBelowMinVersion('3.50.0', '3.51.0'));
    assert.ok(!shared.isBelowMinVersion('3.51.0', '3.51.0'));
    assert.ok(!shared.isBelowMinVersion('3.52.0', '3.51.0'));
    assert.ok(!shared.isBelowMinVersion('3.50.0', null), 'ohne Mindestversion nie gesperrt');
    assert.ok(!shared.isBelowMinVersion('3.50.0', 'muell'), 'ungueltige Angabe sperrt nicht');

    fs.rmSync(tmp, { recursive: true, force: true });
    server.close();
    console.log('update-github: alle Tests bestanden');
})().catch(err => { console.error(err); server.close(); process.exit(1); });
