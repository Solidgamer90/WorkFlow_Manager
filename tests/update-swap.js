/**
 * Test des Ordner-Tauschs fuer Runtime-Updates (Windows, ohne Electron).
 *
 *   node tests/update-swap.js
 *
 * Baut Fake-Programmordner in %TEMP%, fuehrt die echte Batch-Datei aus
 * update-shared.js genau so aus wie die App (losgeloest, stdio "ignore") und prueft:
 *   1. Erfolg:    alle Dateien sind neu, local-settings.json/Key.txt bleiben,
 *                 Aufraeumen und Neustart der App klappen.
 *   2. Rollback:  ist ein Ordner gesperrt, bleibt die komplette ALTE Version erhalten.
 *   3. Ungueltige Namen werden abgelehnt.
 *   4. Kleines Update (app.asar): Erfolg und gesperrte Datei samt Ergebnis-Kuerzel.
 *   5. Erkennung weiterer Instanzen und Meldungstexte.
 */
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');
const { buildRuntimeSwapBatch, buildAsarSwapBatch, findOtherInstances, describeUpdateFailure } = require('../update-shared');

if (process.platform !== 'win32') {
    console.log('Uebersprungen: nur unter Windows.');
    process.exit(0);
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(predicate, timeoutMs, what) {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
        if (predicate()) return;
        await sleep(200);
    }
    throw new Error('Zeitueberschreitung beim Warten auf: ' + what);
}

function write(file, content) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, content);
}

function makeScenario(name) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), `wfm-swap-${name}-`));
    const install = path.join(root, 'Workflow Manager');
    const stage = path.join(install, '_wfm_update_new');
    const old = path.join(install, '_wfm_update_old');

    // ALTER Stand
    write(path.join(install, 'Workflow Manager.exe'), 'old-exe');
    write(path.join(install, 'resources', 'app.asar'), 'old-asar');
    write(path.join(install, 'resources', 'app.asar.unpacked', 'native.node'), 'old-native');
    write(path.join(install, 'locales', 'de.pak'), 'old-de');
    write(path.join(install, 'chrome.dll'), 'old-chrome');
    write(path.join(install, 'local-settings.json'), 'LOCAL-SETTINGS');
    write(path.join(install, 'Key.txt'), 'SECRET-KEY');

    // NEUER Stand (entpacktes Zip)
    write(path.join(stage, 'Workflow Manager.exe'), 'new-exe');
    write(path.join(stage, 'resources', 'app.asar'), 'new-asar');
    write(path.join(stage, 'resources', 'app.asar.unpacked', 'native.node'), 'new-native');
    write(path.join(stage, 'locales', 'de.pak'), 'new-de');
    write(path.join(stage, 'locales', 'en.pak'), 'new-en');
    write(path.join(stage, 'chrome.dll'), 'new-chrome');

    // Fake-"EXE" fuer den Neustart: schreibt nur eine Markierung.
    const relaunchCmd = path.join(root, 'relaunch.cmd');
    write(relaunchCmd, '@echo off\r\necho gestartet> "%~dp0relaunched.txt"\r\nexit\r\n');

    return { root, install, stage, old, relaunchCmd, marker: path.join(root, 'relaunched.txt'), log: path.join(root, 'update.log') };
}

function runBatch(s, options) {
    const batchPath = path.join(s.root, 'swap.bat');
    const items = fs.readdirSync(s.stage);
    items.sort((a, b) => (a.endsWith('.exe') ? -1 : b.endsWith('.exe') ? 1 : a.localeCompare(b)));
    fs.writeFileSync(batchPath, buildRuntimeSwapBatch({ items, ...options }), 'ascii');
    spawn('cmd.exe', ['/c', batchPath], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
        cwd: os.tmpdir(),
        env: {
            ...process.env,
            WFM_UPDATE_INSTALL: s.install,
            WFM_UPDATE_STAGE: s.stage,
            WFM_UPDATE_OLD: s.old,
            WFM_UPDATE_EXE: s.relaunchCmd,
            WFM_UPDATE_LOG: s.log,
            WFM_UPDATE_RESULT: path.join(s.root, 'result.txt')
        }
    }).unref();
    return batchPath;
}

const read = file => fs.readFileSync(file, 'utf-8');

async function testSuccess() {
    const s = makeScenario('ok');
    const started = Date.now();
    const batchPath = runBatch(s, { initialWaitSeconds: 1, retries: 3 });
    await waitFor(() => fs.existsSync(s.marker), 60000, 'Neustart (Erfolg)');
    await waitFor(() => !fs.existsSync(batchPath), 10000, 'Selbstloeschung der Batch-Datei');

    assert.strictEqual(read(path.join(s.install, 'Workflow Manager.exe')), 'new-exe');
    assert.strictEqual(read(path.join(s.install, 'resources', 'app.asar')), 'new-asar');
    assert.strictEqual(read(path.join(s.install, 'resources', 'app.asar.unpacked', 'native.node')), 'new-native');
    assert.strictEqual(read(path.join(s.install, 'locales', 'de.pak')), 'new-de');
    assert.strictEqual(read(path.join(s.install, 'locales', 'en.pak')), 'new-en');
    assert.strictEqual(read(path.join(s.install, 'chrome.dll')), 'new-chrome');
    assert.strictEqual(read(path.join(s.install, 'local-settings.json')), 'LOCAL-SETTINGS', 'local-settings.json muss erhalten bleiben');
    assert.strictEqual(read(path.join(s.install, 'Key.txt')), 'SECRET-KEY', 'Key.txt muss erhalten bleiben');
    assert.ok(!fs.existsSync(s.old), 'Backup-Ordner muss entfernt sein');
    assert.ok(!fs.existsSync(s.stage), 'Staging-Ordner muss entfernt sein');
    assert.ok(/erfolgreich/.test(read(s.log)), 'Log muss Erfolg melden');
    assert.ok(!fs.existsSync(path.join(s.root, 'result.txt')), 'Erfolg schreibt kein Fehler-Kuerzel');
    console.log(`OK  Erfolgsfall (${Date.now() - started} ms)`);
    fs.rmSync(s.root, { recursive: true, force: true });
}

async function testRollback() {
    const s = makeScenario('rollback');

    // Ein Prozess, dessen Arbeitsverzeichnis in "locales" liegt, sperrt das
    // Umbenennen dieses Ordners - genau wie ein noch laufender Prozess/Virenscanner.
    const locker = spawn('cmd.exe', ['/c', 'ping -n 60 127.0.0.1 >nul'], {
        cwd: path.join(s.install, 'locales'),
        stdio: 'ignore',
        windowsHide: true
    });
    await sleep(500);

    const started = Date.now();
    runBatch(s, { initialWaitSeconds: 1, retries: 2 });
    await waitFor(() => fs.existsSync(s.marker), 60000, 'Neustart (Rollback)');
    await waitFor(() => !fs.existsSync(s.stage), 10000, 'Aufraeumen des Staging-Ordners');

    try { locker.kill(); } catch (err) { /* egal */ }
    spawn('taskkill', ['/PID', String(locker.pid), '/T', '/F'], { stdio: 'ignore' });

    assert.strictEqual(read(path.join(s.install, 'Workflow Manager.exe')), 'old-exe', 'EXE muss wieder die alte sein');
    assert.strictEqual(read(path.join(s.install, 'resources', 'app.asar')), 'old-asar');
    assert.strictEqual(read(path.join(s.install, 'resources', 'app.asar.unpacked', 'native.node')), 'old-native');
    assert.strictEqual(read(path.join(s.install, 'locales', 'de.pak')), 'old-de');
    assert.strictEqual(read(path.join(s.install, 'chrome.dll')), 'old-chrome');
    assert.ok(!fs.existsSync(path.join(s.install, 'locales', 'en.pak')), 'Neue Datei darf nach Rollback nicht existieren');
    assert.strictEqual(read(path.join(s.install, 'local-settings.json')), 'LOCAL-SETTINGS');
    assert.strictEqual(read(path.join(s.install, 'Key.txt')), 'SECRET-KEY');
    assert.ok(!fs.existsSync(s.old), 'Backup-Ordner muss entfernt sein');
    assert.ok(/fehlgeschlagen/.test(read(s.log)), 'Log muss den Rollback melden');
    assert.strictEqual(read(path.join(s.root, 'result.txt')).trim(), 'rollback');
    console.log(`OK  Rollback bei gesperrtem Ordner (${Date.now() - started} ms)`);
    await sleep(1500);
    try { fs.rmSync(s.root, { recursive: true, force: true }); } catch (err) { /* Sperr-Prozess evtl. noch aktiv - Temp-Ordner, unkritisch */ }
}

function testRejectsBadNames() {
    for (const bad of ['a&b.dll', 'x"y', '..', '%PATH%', 'local-settings.json', 'Key.txt', 'ä.dll']) {
        assert.throws(() => buildRuntimeSwapBatch({ items: [bad] }), undefined, `"${bad}" muss abgelehnt werden`);
    }
    const batch = buildRuntimeSwapBatch({ items: ['Workflow Manager.exe', 'resources'] });
    assert.ok(/^[\x00-\x7F]*$/.test(batch), 'Batch-Datei darf nur ASCII enthalten');
    console.log('OK  Ungueltige Namen werden abgelehnt, Batch ist reines ASCII');
}

async function testAsar(locked) {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wfm-asar-'));
    const file = name => path.join(root, name);
    write(file('app.asar'), 'old-asar');
    write(file('app.asar.update'), 'new-asar');
    write(file('relaunch.cmd'), '@echo off\r\necho gestartet> "%~dp0relaunched.txt"\r\nexit\r\n');
    write(file('swap.bat'), buildAsarSwapBatch({ initialWaitSeconds: 1, retries: 2 }));

    // Sperre wie durch ein noch laufendes Programm: Datei ohne Freigabe geoeffnet.
    let locker = null;
    if (locked) {
        locker = spawn('powershell.exe', ['-NoProfile', '-Command',
            "$f = [IO.File]::Open($env:WFM_LOCK, 'Open', 'Read', 'Read'); Write-Output bereit; Start-Sleep 40"],
        { env: { ...process.env, WFM_LOCK: file('app.asar') }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
        await new Promise(resolve => locker.stdout.once('data', resolve));
    }
    spawn('cmd.exe', ['/c', file('swap.bat')], {
        detached: true, stdio: 'ignore', windowsHide: true, cwd: os.tmpdir(),
        env: {
            ...process.env,
            WFM_UPDATE_CURRENT: file('app.asar'), WFM_UPDATE_STAGED: file('app.asar.update'), WFM_UPDATE_BACKUP: file('app.asar.bak'),
            WFM_UPDATE_EXE: file('relaunch.cmd'), WFM_UPDATE_RESULT: file('result.txt')
        }
    }).unref();
    await waitFor(() => fs.existsSync(file('relaunched.txt')), 30000, 'Neustart (app.asar)');
    if (locker) {
        const ended = new Promise(resolve => locker.once('exit', resolve));
        locker.kill();
        await ended;
    }
    assert.strictEqual(read(file('app.asar')), locked ? 'old-asar' : 'new-asar');
    assert.ok(!fs.existsSync(file('app.asar.update')), 'Geladene Datei muss weg sein');
    assert.ok(!fs.existsSync(file('app.asar.bak')), 'Backup muss weg sein');
    assert.strictEqual(fs.existsSync(file('result.txt')) ? read(file('result.txt')).trim() : '', locked ? 'locked' : '');
    console.log(`OK  Kleines Update, ${locked ? 'gesperrte app.asar bleibt erhalten' : 'Erfolgsfall'}`);
    await sleep(500);
    try { fs.rmSync(root, { recursive: true, force: true }); } catch (err) { /* Temp-Ordner, unkritisch */ }
}

function testInstances() {
    // 100 = diese App, 101/102 ihre Hilfsprozesse
    const own = '100;1;main\r\n101;100;child\r\n102;55;child\r\n';
    assert.strictEqual(findOtherInstances(own, 100, [100, 101, 102]), null);
    assert.strictEqual(findOtherInstances(own + '200;1;main\r\n201;200;child', 100, [100, 101, 102]), 'window');
    assert.strictEqual(findOtherInstances(own + '201;200;child', 100, [100, 101, 102]), 'background');
    assert.strictEqual(findOtherInstances('', 100), null);
    assert.strictEqual(findOtherInstances('unerwartete Ausgabe', 100), null);
    for (const code of ['locked', 'rollback', 'move', '']) {
        assert.match(describeUpdateFailure('3.60.0', code), /3\.60\.0 konnte nicht installiert werden/);
    }
    console.log('OK  Weitere Instanzen werden erkannt, Meldungen vorhanden');
}

(async () => {
    testRejectsBadNames();
    testInstances();
    // Unabhaengige Temp-Ordner, daher gleichzeitig
    await Promise.all([testSuccess(), testRollback(), testAsar(false), testAsar(true)]);
    console.log('Alle Tausch-Tests bestanden.');
})().catch(err => {
    console.error('FEHLER:', err.message);
    process.exit(1);
});
