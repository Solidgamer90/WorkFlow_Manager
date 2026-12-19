/**
 * Test des Entpackens fuer Runtime-Updates (Windows, ohne Electron).
 *
 *   node tests/update-unzip.js
 *
 * Das Zip entsteht wie in publish-update.js mit der tar.exe von Windows.
 */
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const { extractZip } = require('../update-unzip');

if (process.platform !== 'win32') {
    console.log('Uebersprungen: nur unter Windows.');
    process.exit(0);
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wfm-unzip-'));
const files = {
    'Workflow Manager.exe': crypto.randomBytes(3 * 1024 * 1024),
    'resources/app.asar': Buffer.from('asar-inhalt '.repeat(50000)),
    'resources/app.asar.unpacked/node_modules/x/native.node': crypto.randomBytes(1000),
    'locales/de.pak': Buffer.from('de'),
    'leer.txt': Buffer.alloc(0)
};

(async () => {
    try {
        const source = path.join(root, 'quelle');
        for (const [name, content] of Object.entries(files)) {
            fs.mkdirSync(path.dirname(path.join(source, name)), { recursive: true });
            fs.writeFileSync(path.join(source, name), content);
        }
        const zip = path.join(root, 'paket.zip');
        const tar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
        execFileSync(tar, ['-a', '-c', '-f', zip, '-C', source, ...fs.readdirSync(source)]);

        // 1. Alle Dateien kommen unveraendert an (Zielordner mit Umlaut und Leerzeichen).
        const good = path.join(root, 'Ziel für Jörg');
        fs.mkdirSync(good);
        await extractZip(fs, zip, good);
        for (const [name, content] of Object.entries(files)) {
            assert.ok(fs.readFileSync(path.join(good, name)).equals(content), name);
        }
        assert.deepStrictEqual(fs.readdirSync(good).sort(), fs.readdirSync(source).sort());

        // 2. Beschaedigter Inhalt und abgeschnittenes Zip werden erkannt.
        const bytes = fs.readFileSync(zip);
        const broken = Buffer.from(bytes);
        const at = broken.indexOf('Workflow Manager.exe') + 1024 * 1024;
        broken[at] ^= 0xff;
        const bad = path.join(root, 'kaputt.zip');
        fs.writeFileSync(bad, broken);
        await assert.rejects(extractZip(fs, bad, path.join(root, 'z2')));
        fs.writeFileSync(bad, bytes.subarray(0, bytes.length / 2));
        await assert.rejects(extractZip(fs, bad, path.join(root, 'z3')), /Inhaltsverzeichnis/);

        // 3. Pfade, die aus dem Zielordner herausfuehren, werden abgelehnt, bevor etwas geschrieben wird.
        for (const evil of ['../x/de.pak', 'C:/ales/de.pak', 'local\\s/de.pak', '/ocales/de.pak']) {
            const name = evil.slice(0, 'locales/de.pak'.length).padEnd('locales/de.pak'.length, 'x');
            fs.writeFileSync(bad, Buffer.from(bytes.toString('latin1').replaceAll('locales/de.pak', name), 'latin1'));
            const target = path.join(root, 'z4');
            await assert.rejects(extractZip(fs, bad, target), /Unzulässiger Pfad/, evil);
            assert.ok(!fs.existsSync(target), 'nichts geschrieben');
        }
        console.log('OK: Entpacken des Runtime-Pakets');
    } finally {
        fs.rmSync(root, { recursive: true, force: true });
    }
})().catch(err => { console.error(err); process.exit(1); });
