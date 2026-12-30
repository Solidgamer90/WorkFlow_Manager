/**
 * Test "Normal und Pflicht": mehrere Programme mit unterschiedlichem Stand an
 * EINER Datenbank und das Update-Fenster.
 *
 *   npm run test:update-kinds
 *
 * Die beteiligten Funktionen kommen aus main.js in eine vm, die Datenbanken sind
 * echte Dateien in einem temporaeren Ordner, GitHub wird nachgestellt.
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const dbFunctions = require('../db');
const updateShared = require('../update-shared');
const { setKind } = require('../tools/set-update-kind');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-kinds-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');

function sliceFunction(name) {
    const match = new RegExp(`\\n(?:async )?function ${name}\\(`).exec(main);
    assert.ok(match, `Funktion ${name} nicht gefunden`);
    return main.slice(match.index + 1, main.indexOf('\n}\n', match.index + 1) + 3);
}
const source = [
    main.match(/\nconst githubUpdate = \{[\s\S]*?\n\};/)[0].replace('const', 'var'),
    'var knownMinVersion = null;',
    ...['refreshGithubManifest', 'syncMinVersion', 'readMinAppVersion', 'readUpdatePlan', 'readGithubPlan', 'evaluateGithubManifest',
        'checkUpdateStatus', 'getVersionLock', 'installGithubUpdate'].map(sliceFunction)
].join('\n');

const RUNTIME = updateShared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.11.1', revision: 5 });
const NEW_BASE = updateShared.makeRuntimeKey({ electron: '44.0.0', sqlite: '12.11.1', revision: 5 });
const HASH = 'a'.repeat(64);

// Eine eigene Datenbank samt Veroeffentlichungen ("GitHub") je Ablauf
function createWorld(name) {
    const usersDb = dbFunctions.initUsersDatabase(path.join(tmp, name + '-USERS.sqlite'), 'd'.repeat(64));
    const world = { usersDb, kinds: { pflicht: [] }, latest: null };
    world.release = (version, kind) => {
        world.kinds = setKind(world.kinds, version, kind);
        world.latest = { schema: 1, version, runtimeKey: RUNTIME, changelog: 'Neu ' + version, kinds: world.kinds,
            asar: { file: `app-${version}.asar`, size: 10, sha256: HASH }, publishedAt: '2026-12-27T08:00:00.000Z', ...(kind === 'pflicht' ? { mandatory: { graceDays: 0 } } : {}) };
    };
    world.client = (version, runtime = RUNTIME) => {
        const installed = [];
        const install = async plan => { installed.push(plan.version); return { success: true }; };
        const context = vm.createContext({
            console: { warn() {}, log() {}, error() {} }, Date, Promise, fs, os, path, process: { pid: process.pid + Math.floor(Math.random() * 1e6) },
            app: { isPackaged: true, getVersion: () => version }, getUpdateSource: () => 'github', updateShared, dbFunctions, usersDb,
            lastLoggedUpdateProblem: '', GITHUB_FIRST_CHECK_WAIT_MS: 2000, delayMs: wait,
            getRunningRuntimeKey: () => runtime, removeQuietly: p => fs.rmSync(p, { recursive: true, force: true }),
            getGithubSource: () => ({ fetchLatestManifest: async () => ({ manifest: world.latest }), downloadAsset: async () => {} }),
            installAsarUpdate: install, installRuntimeUpdate: install
        });
        vm.runInContext(source, context);
        return { installed,
            // Stand nach der naechsten stuendlichen Abfrage: [Version, blockiert?] oder null
            async status() {
                await context.refreshGithubManifest();
                const s = await context.checkUpdateStatus();
                return s.available ? [s.newVersion, s.mandatory] : null;
            },
            locked: () => { const lock = context.getVersionLock(); return lock && [lock.newVersion, lock.currentVersion]; },
            install: () => context.installGithubUpdate() };
    };
    world.min = () => dbFunctions.getMinAppVersion(usersDb);
    return world;
}

async function testFlow() {
    const w = createWorld('ablauf');
    w.release('4.3.0', 'normal');
    await w.client('4.3.0').status();
    assert.equal(w.min(), null);

    w.release('4.4.0', 'pflicht');
    assert.deepEqual([await w.client('4.3.0').status(), w.min()], [['4.4.0', true], null], 'noch auf keinem PC gestartet');
    // Laufendes altes Programm: merkt die Mindestversion ohne neue Abfrage bei GitHub
    const running = w.client('4.3.0');
    assert.equal(running.locked(), null);
    await w.client('4.4.0').status();
    assert.equal(w.min(), '4.4.0');
    assert.deepEqual([running.locked(), w.client('4.4.0').locked()], [['4.4.0', '4.3.0'], null]);

    // Normales Update danach: Pflicht nur fuer Programme unter der Pflichtversion
    w.release('4.5.0', 'normal');
    assert.deepEqual([await w.client('4.4.0').status(), await w.client('4.3.0').status()], [['4.5.0', false], ['4.5.0', true]]);
    const old = w.client('4.3.0');
    await old.status();
    assert.deepEqual([(await old.install()).success, old.installed], [true, ['4.5.0']]);
    assert.deepEqual([await w.client('4.5.0').status(), w.min()], [null, '4.4.0']);
    w.usersDb.close();
    console.log('PASS: Normal und Pflicht, Mindestversion in der Datenbank');
}

// Neue Programmbasis: Wer noch die alte hat, bekommt zuerst das grosse Paket
async function testRuntimeBase() {
    const w = createWorld('basis');
    w.release('4.5.1', 'pflicht');
    w.release('4.5.2', 'normal');
    w.latest.runtimeKey = NEW_BASE;
    w.latest.runtime = { version: '4.5.0', runtimeKey: NEW_BASE, releaseTag: 'v4.5.0', file: 'runtime-4.5.0.zip', size: 10, sha256: HASH };
    const pc = w.client('4.4.0');
    assert.deepEqual(await pc.status(), ['4.5.0', true], 'auch der Zwischenschritt ist Pflicht');
    assert.deepEqual([(await pc.install()).success, pc.installed], [true, ['4.5.0']]);
    w.usersDb.close();
    console.log('PASS: neue Programmbasis mit Pflichtupdate');
}

async function testUi() {
    const win = new BrowserWindow({ width: 1200, height: 900, show: false,
        webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
    const errors = [];
    win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
    await win.loadFile(path.join(root, 'workflow-manager.html'));
    await wait(2000);
    const r = await win.webContents.executeJavaScript(`(async () => {
        const $ = id => document.getElementById(id), vis = id => $(id).offsetHeight > 0, calls = [];
        let upd = { available: true, kind: 'asar', source: 'github', newVersion: '4.5.0', currentVersion: '4.4.0', changelog: 'Neu', mandatory: false };
        const real = window.electronAPI;
        window.electronAPI = new Proxy(real, { get: (t, k) => ({
            checkUpdateStatus: async () => structuredClone(upd),
            installUpdate: async () => { calls.push('install'); return { success: false, error: 'Kein Platz' }; } })[k] || t[k] });
        const state = () => ({ fenster: vis('updateAvailableModal'), pille: !$('headerUpdateBtn').classList.contains('hidden'),
            knoepfe: ['updateLaterBtn', 'installUpdateBtn'].filter(vis).map(id => $(id).textContent) });
        const o = {};
        await checkForUpdate(); o.normal = state();
        $('updateLaterBtn').click(); await checkForUpdate(); o.spaeter = state();
        $('headerUpdateBtn').click(); $('installUpdateBtn').click(); await new Promise(r => setTimeout(r, 200));
        o.fehler = [calls.length, $('updateErrorText').textContent, $('installUpdateBtn').disabled, state().knoepfe];
        upd = { ...upd, mandatory: true }; await checkForUpdate(); o.pflicht = state();
        const texts = () => ['updateAvailableTitle', 'updateAvailableText', 'updateMandatoryText'].map(id => $(id).textContent).join('|');
        upd = { ...upd, forced: true, unavailableReason: 'Ordner leer' }; await checkForUpdate();
        o.fehlt = [state().knoepfe, texts(), vis('updateRestartHint')];
        $('installUpdateBtn').click(); await new Promise(r => setTimeout(r, 200)); o.nochmal = [calls.length, state().knoepfe, $('installUpdateBtn').disabled];
        upd = { ...upd, unavailableReason: '' }; $('installUpdateBtn').click(); await new Promise(r => setTimeout(r, 200));
        o.wiederDa = [calls.length, state().knoepfe, texts(), vis('updateRestartHint')];
        upd = { available: false }; await checkForUpdate(); o.weg = state().pille;
        // Mindestversion: laeuft von selbst alle 5 Sekunden, Update-Suche erst bei einer Sperre
        $('updateAvailableModal').classList.add('hidden');
        let locked = null, asked = 0, searched = 0, answer = null;
        const before = window.electronAPI, sleep = ms => new Promise(r => setTimeout(r, ms));
        window.electronAPI = new Proxy(before, { get: (t, k) => ({ getVersionLock: async () => { asked++; return locked; },
            checkUpdateStatus: async () => { searched++; await new Promise(r => { answer = r; }); return structuredClone(upd); } })[k] || t[k] });
        startUpdatePolling();
        await sleep(5400); o.frei = [asked, searched, state().fenster];
        dbReachable = false; await checkMinVersion(); dbReachable = true; o.offline = asked;
        locked = { newVersion: '4.6.0', currentVersion: '4.4.0' }; upd = { available: true, kind: 'asar', source: 'github', newVersion: '4.6.0', currentVersion: '4.4.0', changelog: '', mandatory: true, forced: true, unavailableReason: '' };
        // GitHub antwortet noch nicht: trotzdem schon gesperrt, Ergebnis kommt nach
        await sleep(5000); o.sucht = [asked, searched, state().fenster, state().knoepfe, $('installUpdateBtn').disabled, texts()];
        refreshUpdateUnsavedState(); o.suchtWeiter = [state().knoepfe, $('installUpdateBtn').disabled];
        answer(); await sleep(50); o.gesperrt = [state().fenster, state().knoepfe, $('installUpdateBtn').disabled, texts()];
        await checkMinVersion(); o.danach = asked;
        // Suche ohne Ergebnis (Datenordner gerade weg): bleibt gesperrt, "Erneut versuchen"
        pendingUpdateInfo = null; $('updateAvailableModal').classList.add('hidden');
        const lost = checkMinVersion(); dbReachable = false; await lost; dbReachable = true;
        o.unterbrochen = [searched, state().fenster, state().knoepfe, $('installUpdateBtn').disabled, texts()];
        return o;
    })()`);
    assert.deepEqual(r.normal, { fenster: true, pille: false, knoepfe: ['Später', 'Jetzt installieren'] });
    assert.deepEqual([r.spaeter.fenster, r.spaeter.pille], [false, true]);
    assert.deepEqual(r.fehler, [1, 'Kein Platz', false, ['Später', 'Jetzt installieren']]);
    assert.deepEqual([r.pflicht.fenster, r.pflicht.knoepfe], [true, ['Jetzt installieren']]);
    assert.deepEqual([r.fehlt[0], r.fehlt[2]], [['Erneut versuchen'], false]);
    assert.match(r.fehlt[1], /^Update erforderlich\|Mindestens Version 4\.5\.0 .*4\.4\.0.*nicht abgerufen[^]*Ordner leer$/);
    assert.deepEqual(r.nochmal, [1, ['Erneut versuchen'], false], 'sucht neu, installiert nicht');
    assert.deepEqual([r.wiederDa[0], r.wiederDa[1], r.wiederDa[3]], [1, ['Jetzt installieren'], true]);
    assert.match(r.wiederDa[2], /^Update verfügbar\|Version 4\.5\.0 ist verfügbar/);
    assert.equal(r.weg, false);
    assert.deepEqual([r.frei, r.offline], [[1, 0, false], 1], 'frei: nur die Mindestversion lesen');
    assert.deepEqual(r.sucht.slice(0, 5), [2, 1, true, ['Es wird gesucht …'], true], 'gesperrt nach der naechsten Abfrage, ohne auf GitHub zu warten');
    assert.match(r.sucht[5], /^Update erforderlich\|Mindestens Version 4\.6\.0 .*4\.4\.0.*\|Pflichtupdate: Es wird gerade gesucht/);
    assert.deepEqual(r.suchtWeiter, [['Es wird gesucht …'], true], 'Knopf bleibt waehrend der Suche gesperrt');
    assert.deepEqual([r.gesperrt.slice(0, 3), r.danach], [[true, ['Jetzt installieren'], false], 2]);
    assert.match(r.gesperrt[3], /^Update verfügbar\|Version 4\.6\.0 ist verfügbar/);
    assert.deepEqual(r.unterbrochen.slice(0, 4), [1, true, ['Erneut versuchen'], false]);
    assert.match(r.unterbrochen[4], /nicht abgerufen[^]*Die Suche wurde unterbrochen\.$/);
    assert.deepEqual(errors, []);
    console.log('PASS: Update-Fenster für Normal und Pflicht, Sperre nach 5 Sekunden');
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        await testFlow();
        await testRuntimeBase();
        await testUi();
    } catch (err) {
        console.error(err);
        code = 1;
    }
    app.exit(code);
});
