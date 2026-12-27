/**
 * Test "Update mit Admin-Freigabe" (seit 4.4.0): mehrere Programme mit
 * unterschiedlichem Stand an EINER Datenbank, Startpruefung und Fenster.
 *
 *   npm run test:update-approval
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
const userRights = require('../userRights');
const updateShared = require('../update-shared');
const { setKind } = require('../tools/set-update-kind');

const root = path.join(__dirname, '..');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-approval-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const outDir = process.env.APPROVAL_OUT || tmp;
const wait = ms => new Promise(r => setTimeout(r, ms));
const main = fs.readFileSync(path.join(root, 'main.js'), 'utf8').replace(/\r\n/g, '\n');

function sliceFunction(name) {
    const match = new RegExp(`\\n(?:async )?function ${name}\\(`).exec(main);
    assert.ok(match, `Funktion ${name} nicht gefunden`);
    return main.slice(match.index + 1, main.indexOf('\n}\n', match.index + 1) + 3);
}
const decideStart = main.indexOf("ipcMain.handle('update:decide'");
const source = [
    main.match(/\nconst githubUpdate = \{[\s\S]*?\n\};/)[0].replace('const', 'var'),
    ...['refreshGithubManifest', 'syncMinVersion', 'readRequiredVersion', 'loadMinVersionManifest', 'getDecisionFor', 'requireUpdateAdmin', 'readMinAppVersion',
        'readGithubPlan', 'evaluateGithubManifest', 'checkGithubStatus', 'approveForMandatory', 'installGithubUpdate', 'confirmStartupApproval', 'createUserError'].map(sliceFunction),
    main.slice(decideStart, main.indexOf('\n}));\n', decideStart) + 5)
].join('\n');

const KEY = 'd'.repeat(64);
const RUNTIME = updateShared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.11.1', revision: 5 });
const HASH = 'a'.repeat(64);

// Ein eigener Datenordner samt Veroeffentlichungen ("GitHub") je Ablauf
async function createWorld(name) {
    const DB_PATH = path.join(tmp, name + '.sqlite'), USERS_DB_PATH = path.join(tmp, name + '-USERS.sqlite');
    const accounts = { chef: { username: 'chef', wrapped_key: '1' }, max: { username: 'max', wrapped_key: '2' } };
    const db = dbFunctions.initDatabase(DB_PATH, KEY), usersDb = dbFunctions.initUsersDatabase(USERS_DB_PATH, KEY);
    userRights.setAccountRights(db, accounts.chef, { isAdmin: true });
    userRights.setAccountRights(db, accounts.max, { canWrite: true });
    const world = { db, usersDb, kinds: { pflicht: [], freigabe: [] }, releases: {}, latest: null, kindsOf: {} };

    world.release = (version, kind) => {
        world.kinds = setKind(world.kinds, version, kind);
        world.kindsOf[version] = world.kinds;
        world.releases[version] = world.latest = { schema: 1, version, runtimeKey: RUNTIME, changelog: 'Neu ' + version, kinds: world.kinds,
            asar: { file: `app-${version}.asar`, size: 10, sha256: HASH }, publishedAt: '2026-12-27T08:00:00.000Z', ...(kind === 'pflicht' ? { mandatory: { graceDays: 0 } } : {}) };
    };
    world.client = (version, username) => {
        const handlers = {}, installed = [], prompts = [];
        const context = vm.createContext({
            console: { warn() {}, log() {}, error() {} }, Date, Promise, fs, os, path, process: { pid: process.pid + Math.floor(Math.random() * 1e6) },
            app: { isPackaged: true, getVersion: () => version }, updateShared, dbFunctions, userRights, UPDATE_KINDS: world.kindsOf[version] || {},
            DB_PATH, USERS_DB_PATH, databaseKey: KEY, usersDb, loggedInUsername: username, loginAccountRow: accounts[username],
            adminSessionUnlocked: username === 'chef', loggedInIsAdminAccount: username === 'chef',
            requireAdminSession: async () => {}, refreshLoggedInAdminAccountStatus: async () => username === 'chef',
            getCurrentUsername: () => username, getRunningRuntimeKey: () => RUNTIME, getUpdateSource: () => userRights.getUpdateSource(db),
            lastLoggedUpdateProblem: '', APP_STARTED_AT: 0, GITHUB_FIRST_CHECK_WAIT_MS: 2000, delayMs: wait, removeQuietly: p => fs.rmSync(p, { recursive: true, force: true }),
            getGithubSource: () => ({
                fetchLatestManifest: async () => ({ manifest: world.latest }),
                fetchManifestOf: async v => { if (!world.releases[v]) throw new Error('HTTP 404'); return { manifest: world.releases[v] }; },
                downloadAsset: async () => {}
            }),
            installAsarUpdate: async plan => { installed.push(plan.version); return { success: true }; },
            showStartupMessageBox: async options => { prompts.push(options); return { response: context.answer }; }, answer: 0,
            safeDbCall: async fn => { try { return { success: true, data: await fn() }; } catch (err) { return { success: false, error: err.message }; } },
            ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } }
        });
        vm.runInContext(source, context);
        return { context, installed, prompts,
            // Stand nach der naechsten stuendlichen Abfrage: [Version, blockiert?, Freigabe] oder null
            async status() {
                await context.refreshGithubManifest();
                const s = await context.checkGithubStatus();
                return s.available ? [s.newVersion, !!(s.mandatory && s.mandatory.blocking), s.approval && s.approval.state] : null;
            },
            decide: (v, decision) => handlers['update:decide']({}, { version: v, decision }),
            install: () => context.installGithubUpdate(),
            start: () => context.confirmStartupApproval() };
    };
    world.min = () => dbFunctions.getMinAppVersion(usersDb);
    world.close = () => { db.close(); usersDb.close(); };
    return world;
}

async function testFlow() {
    const w = await createWorld('ablauf');
    w.release('4.4.0', 'pflicht');
    const chef = w.client('4.4.0', 'chef'), max = w.client('4.4.0', 'max');
    assert.deepEqual([await chef.status(), w.min()], [null, '4.4.0']);

    // Angeboten: nur der Admin sieht es, nichts springt auf, ohne Freigabe keine Installation
    w.release('4.5.0', 'freigabe');
    assert.deepEqual([await chef.status(), await max.status()], [['4.5.0', false, 'open'], null]);
    assert.match((await chef.install()).error, /noch nicht freigegeben/);
    await assert.rejects(max.install(), /nur ein Admin/);
    assert.match((await max.decide('4.5.0', 'approved')).error, /nur ein Admin/);
    assert.match((await chef.decide('4.4.9', 'approved')).error, /Stand des Updates/);
    assert.equal(dbFunctions.getUpdateDecision(w.usersDb), null);

    // Uebersprungen: gilt fuer alle, auch die kleine Version danach bleibt aus
    assert.equal((await chef.decide('4.5.0', 'skipped')).data.state, 'skipped');
    w.release('4.5.1', 'normal');
    assert.deepEqual([await chef.status(), await max.status(), w.min()], [['4.5.1', false, 'skipped'], null, '4.4.0']);
    console.log('PASS: nur Admins sehen es, Überspringen hält auch kleinere Updates zurück');

    // Naechstes grosses Update: wieder eine Entscheidung. Freigegeben, aber noch nirgends gestartet: niemand ist gesperrt
    w.release('5.0.0', 'freigabe');
    assert.deepEqual(await chef.status(), ['5.0.0', false, 'open']);
    const approved = (await chef.decide('5.0.0', 'approved')).data;
    assert.deepEqual([approved.state, approved.by, !!Date.parse(approved.at)], ['approved', 'chef', true]);
    assert.deepEqual([await chef.status(), await max.status(), w.min()], [['5.0.0', false, 'approved'], null, '4.4.0']);
    assert.deepEqual([(await chef.install()).success, chef.installed], [true, ['5.0.0']]);
    // Der PC des Admins startet neu: ohne Rueckfrage, danach Pflicht fuer alle anderen
    const chefNew = w.client('5.0.0', 'chef');
    assert.deepEqual([await chefNew.start(), chefNew.prompts.length, await chefNew.status(), w.min()], [true, 0, null, '5.0.0']);
    assert.deepEqual([await max.status(), await chef.status()], [['5.0.0', true, null], ['5.0.0', true, null]]);
    assert.deepEqual([(await max.install()).success, max.installed], [true, ['5.0.0']]);
    // Danach laufen kleine Updates wieder normal
    w.release('5.0.1', 'normal');
    assert.deepEqual(await w.client('5.0.0', 'max').status(), ['5.0.1', false, null]);
    console.log('PASS: Freigabe sperrt erst, wenn die neue Version auf einem PC gestartet ist');

    // Ein normales Pflichtupdate schlaegt ein uebersprungenes, auch noch in der naechsten kleinen Version
    w.release('5.1.0', 'freigabe');
    const later = w.client('5.0.1', 'max'), laterChef = w.client('5.0.1', 'chef');
    await laterChef.status(); await laterChef.decide('5.1.0', 'skipped');
    w.release('5.2.0', 'pflicht');
    assert.deepEqual(await later.status(), ['5.2.0', true, null]);
    w.release('5.2.1', 'normal');
    assert.deepEqual([await later.status(), w.min()], [['5.2.1', true, null], '5.0.0']);
    assert.equal(await w.client('5.2.1', 'max').start(), true);
    w.close();
    console.log('PASS: Pflichtupdate geht vor');
}

async function testMinVersion() {
    const w = await createWorld('mindest');
    w.release('4.4.5', 'pflicht');
    await w.client('4.4.5', 'max').status();
    w.release('4.5.0', 'freigabe');
    // Lange ausgeschalteter PC: bekommt die Pflichtversion, nicht das nicht freigegebene Update
    const old = w.client('4.4.0', 'chef');
    assert.deepEqual([w.min(), await old.status()], ['4.4.5', ['4.4.5', true, null]]);
    assert.deepEqual([(await old.install()).success, old.installed], [true, ['4.4.5']]);
    delete w.releases['4.4.5'];
    const lost = w.client('4.4.0', 'max');
    await lost.context.refreshGithubManifest();
    const s = await lost.context.checkGithubStatus();
    assert.deepEqual([s.newVersion, s.forced, /404/.test(s.unavailableReason)], ['4.4.5', true, true]);
    w.close();
    console.log('PASS: Programme unter der Mindestversion bekommen genau diese');
}

// Pflichtupdate und kurz danach eine Freigabe, ohne dass hier jemand das Pflichtupdate gestartet hat
async function testHiddenMandatory() {
    const w = await createWorld('verdeckt');
    w.release('4.4.0', 'pflicht');
    await w.client('4.4.0', 'max').status();
    w.release('4.5.1', 'pflicht');
    w.release('4.6.0', 'freigabe');
    const max = w.client('4.4.0', 'max'), chef = w.client('4.4.0', 'chef');
    assert.deepEqual([await max.status(), await chef.status(), w.min()], [['4.5.1', true, null], ['4.5.1', true, null], '4.4.0']);
    assert.match((await chef.decide('4.6.0', 'skipped')).error, /Stand des Updates/, 'erst das Pflichtupdate');
    assert.deepEqual([(await max.install()).success, max.installed, dbFunctions.getUpdateDecision(w.usersDb)], [true, ['4.5.1'], null]);
    // Danach wie gewohnt: Die Freigabe sehen nur Admins
    const maxNew = w.client('4.5.1', 'max'), chefNew = w.client('4.5.1', 'chef');
    assert.deepEqual([await maxNew.start(), await maxNew.status(), await chefNew.status(), w.min()], [true, null, ['4.6.0', false, 'open'], '4.5.1']);
    w.close();
    console.log('PASS: Pflichtupdate hinter einer Freigabe wird trotzdem verlangt');
}

async function testStartup() {
    const w = await createWorld('start');
    w.kindsOf['4.5.0'] = { pflicht: [], freigabe: ['4.5.0'] };
    const max = w.client('4.5.0', 'max'), chef = w.client('4.5.0', 'chef');
    assert.deepEqual([await max.start(), max.prompts[0].buttons.join()], [false, 'Beenden']);
    chef.context.answer = 1;
    assert.deepEqual([await chef.start(), dbFunctions.getUpdateDecision(w.usersDb)], [false, null]);
    // Netzlaufwerk: Kopieren ist die Freigabe
    userRights.setUpdateSource(w.db, 'folder');
    assert.equal(await max.start(), true);
    userRights.setUpdateSource(w.db, 'github');
    chef.context.answer = 0;
    assert.deepEqual([await chef.start(), dbFunctions.getUpdateDecision(w.usersDb).decision, await max.start(), max.prompts.length], [true, 'approved', true, 1]);
    // Noch nicht veroeffentlicht: andere duerfen nicht gesperrt werden, sie kaemen an nichts heran
    w.release('4.4.0', 'normal');
    await chef.status();
    assert.equal(w.min(), null);
    w.release('4.5.0', 'freigabe');
    await chef.status();
    assert.equal(w.min(), '4.5.0');
    assert.equal(await w.client('4.4.0', 'max').start(), true, 'Versionen ohne Freigabe starten immer');
    w.close();
    console.log('PASS: von Hand installierte Version startet erst nach der Freigabe');
}

// Neue Programmbasis: Wer noch die alte hat, bekommt zuerst das grosse Paket (4.5.0)
// und erst danach die neueste Version.
async function testRuntimeBase() {
    const NEW_BASE = updateShared.makeRuntimeKey({ electron: '44.0.0', sqlite: '12.11.1', revision: 5 });
    for (const later of ['4.5.1', '4.5.2', '4.6.0']) {
        const w = await createWorld('basis-' + later);
        const release = (version, kind) => {
            w.release(version, kind);
            w.latest.runtimeKey = NEW_BASE;
            w.latest.runtime = { version: '4.5.0', runtimeKey: NEW_BASE, releaseTag: 'v4.5.0', file: 'runtime-4.5.0.zip', size: 10, sha256: HASH };
        };
        const pc = (version, username) => {
            const c = w.client(version, username);
            c.context.getRunningRuntimeKey = () => (version === '4.4.0' ? RUNTIME : NEW_BASE);
            c.context.installRuntimeUpdate = async plan => { c.installed.push(plan.version); return { success: true }; };
            return c;
        };
        w.release('4.4.0', 'pflicht');
        await pc('4.4.0', 'max').status();
        release('4.5.0', 'freigabe');
        const chef = pc('4.4.0', 'chef'), max = pc('4.4.0', 'max');
        await chef.status();
        await chef.decide('4.5.0', 'skipped');
        // Ohne Pflicht bleibt es bei der Entscheidung der Admins
        assert.equal(await max.status(), null);
        release('4.5.1', 'pflicht');
        if (later === '4.5.2') release('4.5.2', 'normal'); // eine kleine Version danach hebt die Pflicht nicht auf
        if (later === '4.6.0') release('4.6.0', 'freigabe'); // auch nicht eine neue Freigabe
        assert.deepEqual(await max.status(), ['4.5.0', true, null]);
        assert.equal(dbFunctions.getUpdateDecision(w.usersDb).decision, 'skipped');
        assert.deepEqual([(await max.install()).success, max.installed], [true, ['4.5.0']]);
        const decision = dbFunctions.getUpdateDecision(w.usersDb);
        assert.deepEqual([decision.version, decision.decision, decision.by], ['4.5.0', 'approved', 'Pflichtupdate']);
        const next = pc('4.5.0', 'max');
        const wanted = later === '4.6.0' ? '4.5.1' : later;
        assert.deepEqual([await next.start(), next.prompts.length, await next.status(), w.min()], [true, 0, [wanted, true, null], '4.5.0']);
        w.close();
    }
    console.log('PASS: neue Programmbasis, spaeteres Pflichtupdate sperrt niemanden aus');
}

async function testUi() {
    const win = new BrowserWindow({ width: 1200, height: 900, show: false,
        webPreferences: { preload: path.join(root, 'tools/preview/stub-preload.js'), contextIsolation: false, sandbox: false, offscreen: true } });
    const errors = [];
    win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
    await win.loadFile(path.join(root, 'workflow-manager.html'));
    await wait(2000);
    const page = js => win.webContents.executeJavaScript(`(async () => { ${js} })()`);
    const shot = async name => { await wait(400); fs.writeFileSync(path.join(outDir, name), (await win.webContents.capturePage()).toPNG()); };
    await page(`window.$$ = id => document.getElementById(id); window.vis = id => $$(id).offsetHeight > 0; window.calls = [];
        window.upd = { available: true, kind: 'asar', source: 'github', newVersion: '4.5.0', currentVersion: '4.4.0', changelog: 'Neu:\\n- Großes', mandatory: null, approval: { version: '4.5.0', state: 'open', by: '', at: null } };
        const real = window.electronAPI; window.decideResult = null; window.installResult = { success: false, error: 'Kein Platz' };
        window.electronAPI = new Proxy(real, { get: (t, k) => ({
            checkUpdateStatus: async () => structuredClone(window.upd),
            decideUpdate: async (version, decision) => { calls.push([version, decision]); if (decideResult) return decideResult; upd.approval = { version, state: decision, by: 'chef', at: '2026-12-27T09:15:00.000Z' }; return { success: true, data: { ...upd.approval } }; },
            installUpdate: async () => { calls.push('install'); return installResult; } })[k] || t[k] });
        window.state = () => ({ fenster: vis('updateAvailableModal'), pille: !$$('headerUpdateBtn').classList.contains('hidden'),
            knoepfe: ['updateLaterBtn', 'installUpdateBtn', 'updateSkipBtn'].filter(vis).map(id => $$(id).textContent), karte: $$('updateApprovalBox').classList.contains('hidden') ? '' : $$('updateApprovalText').textContent });`);

    let r = await page(`await checkForUpdate(); return state();`);
    assert.deepEqual(r, { fenster: false, pille: true, knoepfe: [], karte: 'Version 4.5.0 wartet auf die Freigabe durch einen Admin.' });
    r = await page(`$$('headerUpdateBtn').click(); return [state(), $$('updateAvailableTitle').textContent, $$('updateMandatoryText').textContent.includes('kleinere Updates')];`);
    assert.deepEqual([r[0].fenster, r[0].knoepfe, r[1], r[2]], [true, ['Später', 'Freigeben und installieren', 'Update überspringen'], 'Update braucht deine Freigabe', true]);
    await shot('approval-modal.png');
    r = await page(`$$('updateLaterBtn').click(); await checkForUpdate(); return [state(), updateReminderDeferred, calls.length];`);
    assert.deepEqual([r[0].fenster, r[0].pille, r[1], r[2]], [false, true, false, 0], 'Später: Knopf bleibt, nichts wird entschieden');

    // Ueberspringen und spaeter aus den Einstellungen freigeben
    r = await page(`$$('headerUpdateBtn').click(); $$('updateSkipBtn').click(); await new Promise(r => setTimeout(r, 100)); await checkForUpdate(); return [state(), calls];`);
    assert.deepEqual([r[0].fenster, r[0].pille, r[1]], [false, false, [['4.5.0', 'skipped']]]);
    assert.match(r[0].karte, /^Version 4\.5\.0 wurde von chef am 27\.12\.26, \d\d:15 übersprungen\. Du kannst sie trotzdem noch freigeben\.$/);
    r = await page(`isAdminLoggedIn = true; isAdminLevelActive = true; updateAdminLevelUI(); switchView('admin'); toggleAdminCard('updateSource'); $$('updateApprovalBox').scrollIntoView({ block: 'center' }); return vis('updateApprovalBox');`);
    assert.equal(r, true);
    await shot('approval-card.png');
    r = await page(`$$('updateApprovalBox').querySelector('button').click(); const before = state(); calls.length = 0; $$('installUpdateBtn').click(); await new Promise(r => setTimeout(r, 200));
        return [before.knoepfe, calls, state(), $$('updateErrorText').textContent, $$('installUpdateBtn').disabled, $$('updateSkipBtn').disabled];`);
    assert.deepEqual([r[0], r[1]], [['Später', 'Freigeben und installieren'], [['4.5.0', 'approved'], 'install']]);
    assert.deepEqual([r[2].fenster, r[2].knoepfe, r[3], r[4], r[5]], [true, ['Später', 'Jetzt installieren', 'Update überspringen'], 'Kein Platz', false, false], 'Installation gescheitert: Freigabe bleibt, neuer Versuch moeglich');
    r = await page(`calls.length = 0; $$('installUpdateBtn').click(); await new Promise(r => setTimeout(r, 100)); return calls;`);
    assert.deepEqual(r, ['install'], 'nicht erneut freigeben');

    // Freigabe abgelehnt (z.B. kein Admin mehr): keine Installation
    r = await page(`upd.approval = { version: '4.5.0', state: 'open', by: '', at: null }; await checkForUpdate(); decideResult = { success: false, error: 'Nein' }; calls.length = 0; $$('installUpdateBtn').click(); await new Promise(r => setTimeout(r, 100));
        return [calls, $$('updateErrorText').textContent, $$('installUpdateBtn').textContent];`);
    assert.deepEqual(r, [[['4.5.0', 'approved']], 'Nein', 'Freigeben und installieren']);
    // Nach einer kleinen Version danach: Die Karte nennt die Version, ueber die entschieden wurde
    r = await page(`decideResult = null; const texts = []; for (const state of ['skipped', 'approved', 'open']) { upd = { ...upd, newVersion: '4.5.1', approval: { version: '4.5.0', state, by: 'chef', at: null } }; await checkForUpdate(); texts.push($$('updateApprovalText').textContent); }
        upd = { ...upd, newVersion: '4.5.0' }; return texts;`);
    assert.deepEqual(r, ['Version 4.5.0 wurde von chef übersprungen. Du kannst sie trotzdem noch freigeben. Installiert wird dabei die neueste Version 4.5.1.',
        'Version 4.5.0 wurde von chef freigegeben, läuft aber noch auf keinem PC. Installiert wird dabei die neueste Version 4.5.1.',
        'Version 4.5.1 wartet auf die Freigabe durch einen Admin.']);
    // Admin Level aus: Fenster und Knopf verschwinden. Danach ein normales Update und ein Pflichtupdate wie bisher
    r = await page(`const good = upd; upd = { available: false }; await checkForUpdate(); const weg = state();
        upd = { ...good, approval: null }; await checkForUpdate(); const normal = [state(), $$('updateAvailableTitle').textContent]; $$('updateLaterBtn').click();
        upd = { ...upd, mandatory: { blocking: true, deadline: null } }; await checkForUpdate(); return [weg, normal, state()];`);
    assert.deepEqual(r, [{ fenster: false, pille: false, knoepfe: [], karte: '' },
        [{ fenster: true, pille: false, knoepfe: ['Später', 'Jetzt installieren'], karte: '' }, 'Update verfügbar'],
        { fenster: true, pille: true, knoepfe: ['Jetzt installieren'], karte: '' }]);
    assert.deepEqual(errors, []);
    console.log('PASS: Knopf, Fenster, Überspringen, Einstellungen und Fehlerfälle');
}

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        await testFlow();
        await testMinVersion();
        await testStartup();
        await testRuntimeBase();
        await testHiddenMandatory();
        await testUi();
    } catch (err) {
        console.error(err);
        code = 1;
    }
    app.exit(code);
});
