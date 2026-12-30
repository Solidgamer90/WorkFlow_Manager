/**
 * Test "Pflichtupdate vor dem Oeffnen der Datenbanken":  npm run test:startup-update
 *
 * Die Funktionen kommen aus main.js in eine vm, Datenbanken und Update-Ordner sind
 * echte Dateien in einem temporaeren Ordner. GitHub und Startfenster werden nachgestellt.
 */
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const dbFunctions = require('../db');
const updateShared = require('../update-shared');
const userRights = require('../userRights');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-startup-'));
app.setPath('userData', path.join(tmp, 'userdata'));
const wait = ms => new Promise(r => setTimeout(r, ms));
const main = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8').replace(/\r\n/g, '\n');
const KEY = 'c'.repeat(64);
const RUNTIME = updateShared.makeRuntimeKey({ electron: '43.2.0', sqlite: '12.11.1', revision: 5 });

function sliceFunction(name) {
    const match = new RegExp(`\\n(?:async )?function ${name}\\(`).exec(main);
    assert.ok(match, `Funktion ${name} nicht gefunden`);
    return main.slice(match.index + 1, main.indexOf('\n}\n', match.index + 1) + 3);
}
const source = [
    main.match(/\nconst githubUpdate = \{[\s\S]*?\n\};/)[0].replace('const', 'var'),
    'var knownMinVersion = null, db = null, chatDb = null, usersDb = null, reconnectInProgress = null, lastLoggedUpdateProblem = "";',
    ...['refreshGithubManifest', 'syncMinVersion', 'readMinAppVersion', 'peekDatabase', 'readMinAppVersionFromFile',
        'updateBeforeOpeningDatabases', 'readUpdatePlan', 'readManifestPlan', 'readPublishedManifest', 'readGithubPlan',
        'evaluateGithubManifest', 'checkUpdateStatus', 'getUpdatePaths', 'tryReopenDb', 'tryReopenChatDb', 'tryReopenUsersDb',
        'reconnectDatabases'].map(sliceFunction)
].join('\n');

const manifestFor = (version, pflicht) => ({ schema: 1, version, runtimeKey: RUNTIME, changelog: 'Neu ' + version, kinds: { pflicht },
    asar: { file: `app-${version}.asar`, size: 3, sha256: 'a'.repeat(64) } });

// Datenordner, wie ihn eine NEUERE Version hinterlaesst: "later" kennt dieses Programm
// nicht, und eine Tabelle fehlt - beim normalen Oeffnen wuerde es sie wieder anlegen.
function createFolder(name, { min = null, updateSource = 'github' } = {}) {
    const dir = path.join(tmp, name);
    fs.mkdirSync(path.join(dir, 'update'), { recursive: true });
    const files = { db: path.join(dir, 'Workflow Manager.sqlite'), chat: path.join(dir, 'Chat.sqlite'), users: path.join(dir, 'USERS.sqlite') };
    const db = dbFunctions.initDatabase(files.db, KEY);
    db.exec('ALTER TABLE datasets ADD COLUMN later TEXT; DROP TABLE templates;');
    userRights.setUpdateSource(db, updateSource);
    db.close();
    dbFunctions.initChatDatabase(files.chat, KEY).close();
    const users = dbFunctions.initUsersDatabase(files.users, KEY);
    if (min) users.prepare("INSERT INTO app_meta VALUES ('min_app_version', ?)").run(min);
    users.close();
    const hash = () => Object.values(files).map(f => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')).join();
    const publish = manifest => {
        fs.writeFileSync(path.join(dir, 'update', manifest.asar.file), 'abc');
        fs.writeFileSync(path.join(dir, 'update', 'manifest.json'), JSON.stringify(manifest));
    };
    return { dir, files, hash, publish };
}

function createClient(folder, version, { github, answers = [], install, packaged = true, failure = '' } = {}) {
    const prompts = [], installs = [];
    const context = vm.createContext({
        console: { warn() {}, log() {}, error() {} }, Date, Promise, setTimeout, clearTimeout, fs, path, originalFs: require('original-fs'),
        app: { isPackaged: packaged, getVersion: () => version }, updateShared, userRights, dbFunctions, databaseKey: KEY, dataDir: folder.dir,
        DB_PATH: folder.files.db, CHAT_DB_PATH: folder.files.chat, USERS_DB_PATH: folder.files.users,
        GITHUB_FIRST_CHECK_WAIT_MS: 300, STARTUP_UPDATE_WAIT_MS: 300, UPDATE_MANIFEST_MAX_BYTES: 256 * 1024, cachedUpdateSource: '',
        delayMs: wait, getRunningRuntimeKey: () => RUNTIME, tryReopenAccountsDb: () => true,
        getGithubSource: () => ({ fetchLatestManifest: async () => {
            const manifest = await github();
            return { manifest };
        } }),
        setStartupStatus: async () => {}, ensureStartupWindowVisible() {}, getLastUpdateFailure: () => failure,
        showStartupMessageBox: async options => { prompts.push(options); return { response: answers.length ? answers.shift() : 1 }; },
        runUpdateInstall: async () => { installs.push(version); return install ? install(installs.length) : { success: true }; }
    });
    context.getUpdateSource = () => context.cachedUpdateSource;
    vm.runInContext(source, context);
    return { context, prompts, installs, start: () => context.updateBeforeOpeningDatabases() };
}

const offline = async () => { throw new Error('offline'); };
const live = async () => manifestFor('5.0.0', ['4.9.0']);
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log('PASS: ' + name); };

app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
    let code = 0;
    try {
        await test('Unter der Mindestversion: Update sofort, Datenbanken bleiben Byte fuer Byte gleich', async () => {
            const folder = createFolder('min', { min: '4.9.0' });
            const before = folder.hash();
            const c = createClient(folder, '4.6.0', { github: live, answers: [0] });
            assert.equal(await c.start(), false);
            assert.deepEqual([c.installs.length, c.prompts.length, c.prompts[0].buttons[0]], [1, 1, 'Jetzt installieren']);
            assert.match(c.prompts[0].message, /5\.0\.0.*4\.6\.0/);
            assert.deepEqual([c.prompts[0].notes, c.prompts[0].detail], ['Neu 5.0.0', ''], 'Update-Notes gehen in den eigenen Kasten');
            assert.equal(folder.hash(), before);
            assert.deepEqual([c.context.db, c.context.usersDb], [null, null]);
        });

        await test('Pflichtupdate nur im Manifest (noch auf keinem PC): kommt ebenfalls sofort', async () => {
            const folder = createFolder('manifest');
            const c = createClient(folder, '4.6.0', { github: live });
            assert.equal(await c.start(), false, 'Beenden');
            assert.deepEqual([c.prompts.length, c.installs.length], [1, 0]);
        });

        await test('Normales Update, neuestes Programm und Entwicklungsmodus starten ohne Rueckfrage', async () => {
            const folder = createFolder('normal', { min: '4.9.0' });
            for (const [version, options] of [['4.9.0', { github: live }], ['5.0.0', { github: live }], ['4.6.0', { github: live, packaged: false }]]) {
                const c = createClient(folder, version, options);
                assert.deepEqual([await c.start(), c.prompts.length], [true, 0], version);
            }
        });

        await test('Ohne Internet: neu genug startet, zu alt bleibt gesperrt mit "Erneut versuchen"', async () => {
            const folder = createFolder('offline', { min: '4.9.0' });
            assert.equal(await createClient(folder, '4.9.0', { github: offline }).start(), true);
            let online = false;
            const c = createClient(folder, '4.6.0', { github: () => { if (!online) { online = true; throw new Error('offline'); } return online === 2 ? live() : offline(); }, answers: [0, 0] });
            c.context.showStartupMessageBox = async options => { c.prompts.push(options); online = 2; return { response: 0 }; };
            assert.equal(await c.start(), false);
            assert.deepEqual(c.prompts.map(p => p.buttons[0]), ['Erneut versuchen', 'Jetzt installieren']);
            assert.match(c.prompts[0].error, /offline/);
        });

        await test('GitHub antwortet nicht: Start haengt nicht', async () => {
            const folder = createFolder('haengt');
            const started = Date.now();
            assert.equal(await createClient(folder, '4.6.0', { github: () => new Promise(() => {}) }).start(), true);
            assert.ok(Date.now() - started < 3000);
        });

        await test('Mindestversion steigt waehrend der Suche: gesperrt, Datenbanken bleiben gleich', async () => {
            const folder = createFolder('waehrend');
            let before;
            const c = createClient(folder, '4.6.0', { github: () => new Promise(() => {
                if (before) return;
                const users = dbFunctions.initUsersDatabase(folder.files.users, KEY);
                users.prepare("INSERT INTO app_meta VALUES ('min_app_version', '4.9.0')").run();
                users.close();
                before = folder.hash();
            }) });
            assert.equal(await c.start(), false);
            assert.deepEqual(c.prompts.map(p => p.buttons[0]), ['Erneut versuchen']);
            assert.match(c.prompts[0].message, /4\.9\.0.*4\.6\.0/);
            assert.equal(folder.hash(), before);
        });

        await test('Fehlgeschlagene Installation wird angezeigt und laesst sich wiederholen', async () => {
            const folder = createFolder('fehler', { min: '4.9.0' });
            const c = createClient(folder, '4.6.0', { github: live, answers: [0, 0], failure: 'Letztes Mal gesperrt',
                install: n => n === 1 ? { success: false, error: 'Kein Platz' } : { success: true } });
            assert.equal(await c.start(), false);
            assert.deepEqual(c.prompts.map(p => p.error), ['Letztes Mal gesperrt', 'Kein Platz']);
        });

        await test('Netzlaufwerk: Pflichtupdate sofort, neue Version traegt die Mindestversion ein', async () => {
            const folder = createFolder('ordner', { updateSource: 'folder' });
            folder.publish(manifestFor('5.0.0', ['4.9.0']));
            const old = createClient(folder, '4.6.0', { github: offline });
            const before = folder.hash();
            assert.deepEqual([await old.start(), old.prompts.length], [false, 1]);
            assert.equal(folder.hash(), before);

            const fresh = createClient(folder, '5.0.0', { github: offline });
            assert.equal(await fresh.start(), true);
            fresh.context.usersDb = dbFunctions.initUsersDatabase(folder.files.users, KEY);
            await fresh.context.syncMinVersion(fresh.context.readPublishedManifest());
            assert.equal(dbFunctions.getMinAppVersion(fresh.context.usersDb), '4.9.0');
            fresh.context.usersDb.close();

            fs.rmSync(path.join(folder.dir, 'update', 'manifest.json'));
            const locked = createClient(folder, '4.6.0', { github: offline });
            assert.deepEqual([await locked.start(), locked.prompts[0].buttons[0]], [false, 'Erneut versuchen'], 'gesperrt auch ohne Paket');
        });

        await test('Fehlende oder unlesbare USERS.sqlite sperrt niemanden aus', async () => {
            const folder = createFolder('kaputt');
            const old = async () => manifestFor('4.6.0', []);
            fs.writeFileSync(folder.files.users, crypto.randomBytes(4096));
            assert.equal(await createClient(folder, '4.6.0', { github: old }).start(), true);
            fs.rmSync(folder.files.users);
            assert.equal(await createClient(folder, '4.6.0', { github: old }).start(), true);
            assert.equal(fs.existsSync(folder.files.users), false, 'wird nicht angelegt');
        });

        await test('Wiederverbinden: zu alt oeffnet ohne Migration und kann noch speichern', async () => {
            const folder = createFolder('verbinden', { min: '4.9.0' });
            const hasTemplates = db => db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'templates'").get().n === 1;
            const old = createClient(folder, '4.6.0', { github: live }).context;
            assert.equal(await old.reconnectDatabases(), true);
            assert.equal(hasTemplates(old.db), false);
            await dbFunctions.addEntry(old.db, { barcode: '123456', title: 'noch gespeichert' });
            assert.equal((await dbFunctions.getAllDatasets(old.db)).length, 1);
            const current = createClient(folder, '4.9.0', { github: live }).context;
            await current.reconnectDatabases();
            assert.equal(hasTemplates(current.db), true);
            for (const c of [old, current]) for (const handle of [c.db, c.chatDb, c.usersDb]) handle.close();
        });

        await test('Beschaedigte Update-Datei: verstaendliche Meldung ohne Pruefsummen', async () => {
            const context = vm.createContext({ originalFs: require('original-fs'), crypto, console: { warn() {} }, Promise, delayMs: async () => {},
                UPDATE_COPY_RETRY_ATTEMPTS: 2, UPDATE_COPY_RETRY_DELAY_MS: 0 });
            vm.runInContext(['sha256File', 'copyUpdateFileWithRetry'].map(sliceFunction).join('\n'), context);
            const from = path.join(tmp, 'defekt.bin'), to = path.join(tmp, 'kopie.bin');
            fs.writeFileSync(from, 'abc');
            const result = await context.copyUpdateFileWithRetry(from, to, { size: 3, sha256: 'a'.repeat(64) });
            assert.deepEqual([result.success, fs.existsSync(to)], [false, false]);
            assert.match(result.error, /beschädigt/);
            assert.doesNotMatch(result.error, /[0-9a-f]{20}/);
        });

        await test('Reihenfolge in main.js: Pruefung, Mindestversion, dann Migration', async () => {
            const init = sliceFunction('initializeApp');
            const order = ['await updateBeforeOpeningDatabases()', 'initUsersDatabase(', 'await syncMinVersion(', 'initDatabase(DB_PATH', 'initializeAccountRights()', 'runBackupCheck'].map(s => init.indexOf(s));
            assert.ok(order.every((pos, i) => pos > (i ? order[i - 1] : 0)), order.join());
        });
        await test('Startfenster: Update-Notes im eigenen Rahmen, nur dieser scrollt, andere Meldungen ohne', async () => {
            const root = path.join(__dirname, '..');
            const options = main.match(/startupWindow = new BrowserWindow\(\{\s*width: (\d+),[\s\S]*?height: (\d+),/);
            for (const theme of ['light', 'dark']) {
                const win = new BrowserWindow({ width: Number(options[1]), height: Number(options[2]), show: false, autoHideMenuBar: true,
                    webPreferences: { preload: path.join(root, 'startup-preload.js'), contextIsolation: true, offscreen: true } });
                await win.loadFile(path.join(root, 'startup.html'), { query: { theme } });
                const show = async (name, payload) => {
                    win.webContents.send('startup:prompt', { id: 1, type: 'warning', title: 'Pflichtupdate', message: 'Version 5.0.0 muss installiert werden, bevor du weiterarbeiten kannst (installiert: 4.6.0).',
                        buttons: ['Jetzt installieren', 'Beenden'], defaultId: 0, ...payload });
                    await wait(250);
                    if (process.env.STARTUP_TEST_OUT) fs.writeFileSync(path.join(process.env.STARTUP_TEST_OUT, `${theme}-${name}.png`), (await win.webContents.capturePage()).toPNG());
                    return win.webContents.executeJavaScript(`(() => { const $ = id => document.getElementById(id), box = $('modalNotes'), r = box.getBoundingClientRect(), s = getComputedStyle(box);
                        return { shown: box.offsetHeight > 0, text: $('modalNotesText').textContent, border: s.borderTopWidth, contrast: s.backgroundColor !== getComputedStyle($('modal')).backgroundColor,
                            scrolls: box.scrollHeight > box.clientHeight, outer: $('modalScroll').scrollHeight > $('modalScroll').clientHeight,
                            fits: r.bottom <= $('modalButtons').getBoundingClientRect().top, error: $('modalError').getBoundingClientRect().bottom <= $('modalButtons').getBoundingClientRect().top }; })()`);
                };
                const long = fs.readFileSync(path.join(root, 'update-notes.txt'), 'utf8').slice(0, updateShared.CHANGELOG_MAX_CHARS);
                const framed = { shown: true, border: '1px', contrast: true, outer: false, fits: true, error: true };
                assert.deepEqual(await show('kurz', { notes: 'Neu 5.0.0' }), { ...framed, text: 'Neu 5.0.0', scrolls: false });
                assert.deepEqual(await show('lang', { notes: long }), { ...framed, text: long, scrolls: true });
                assert.deepEqual(await show('fehler', { notes: long, error: 'Die Update-Datei ist beschädigt. Bitte später erneut versuchen.' }), { ...framed, text: long, scrolls: true });
                const plain = await show('ohne', { detail: 'Das Update kann gerade nicht abgerufen werden.' });
                assert.deepEqual([plain.shown, plain.text], [false, '']);
                win.destroy();
            }
        });
        console.log(`startup-update: alle ${passed} Tests bestanden`);
    } catch (err) {
        console.error(err);
        code = 1;
    }
    app.exit(code);
});
