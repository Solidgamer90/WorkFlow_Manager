/**
 * Test der Rechte von Nutzerkonten und des Admin-Kennworts (seit 3.49.0).
 *
 *   npm run test:account-rights
 *
 * Zieht die beteiligten Funktionen und IPC-Handler aus main.js in eine vm.
 * config.json, accounts.sqlite und die verschluesselte Hauptdatenbank sind echte
 * Dateien in einem temporaeren Ordner, echte Daten werden nicht beruehrt.
 */
const { app } = require('electron');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const dbFunctions = require('../db');
const userRights = require('../userRights');

const main = fs.readFileSync(path.join(__dirname, '../main.js'), 'utf8').replace(/\r\n/g, '\n');

function sliceFunction(name) {
    const match = new RegExp(`\\n(?:async )?function ${name}\\(`).exec(main);
    assert.ok(match, `Funktion ${name} nicht gefunden`);
    return main.slice(match.index + 1, main.indexOf('\n}\n', match.index + 1) + 3);
}
function sliceHandler(channel) {
    const start = main.indexOf(`ipcMain.handle('${channel}'`);
    assert.ok(start >= 0, `Handler ${channel} nicht gefunden`);
    return main.slice(start, main.indexOf('\n});\n', start) + 5);
}
const source = [
    main.match(/const MIN_ACCOUNT_PASSWORD_LENGTH = \d+;/)[0].replace('const', 'var'),
    main.match(/const ADMIN_HASH_PLACEHOLDER = .*;/)[0].replace('const', 'var'),
    main.match(/\nconst DEFAULT_CONFIG = \{[\s\S]*?\n\};/)[0].replace('const', 'var'),
    ...['hashPassword', 'isValidPasswordHashFormat', 'verifyPasswordHash', 'normalizeConfigObject', 'getConfigSwapPaths',
        'recoverConfigSwapIfNeeded', 'readConfigStrict', 'loadConfig', 'saveConfig', 'loadConfigReadOnly',
        'acquireConfigWriteLock', 'releaseConfigWriteLock', 'getLegacyAdminHash', 'grantFirstAccountRights',
        'initializeAccountRights', 'removeAdminPasswordFromConfig', 'getOwnAccountRights', 'requireAccount',
        'getRememberedUsername', 'setRememberedUsername', 'getRememberedPassword', 'setRememberedPassword', 'updateRememberedPassword',
        'assertPasswordLength', 'saveAccountRights', 'assertNotLastAdmin', 'changeAccountPassword',
        'tryLoginWithCredentials', 'createUserError', 'clearAdminSession', 'refreshLoggedInAdminAccountStatus',
        'requireAdminSession', 'requireWriteAccess', 'getUpdateSource'].map(sliceFunction),
    ...['admin:login', 'admin:autoUnlock', 'admin:changePassword', 'accounts:list', 'accounts:create',
        'accounts:resetPassword', 'accounts:setCanWrite', 'accounts:setIsAdmin', 'accounts:setIsLead', 'accounts:delete',
        'account:changeOwnPassword', 'config:setUpdateSource'].map(sliceHandler)
].join('\n');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'workflow-manager-rights-test-'));
const key = crypto.randomBytes(32).toString('hex');
const rawKey = Buffer.from(key, 'hex');
const PW = 'passwort-1';
const CONFIG_PATH = path.join(dir, 'config.json');
const DB_PATH = path.join(dir, 'Workflow Manager.sqlite');
const opened = [];

// Eine laufende App-Instanz mit eigenen Verbindungen und eigener Sitzung.
function createInstance() {
    const handlers = {};
    // Auf diesem PC gespeicherter Nutzer (local-settings.json), "verschluesselt" als Klartext
    let localSettings = {};
    const context = vm.createContext({
        console: { error() {}, warn() {}, log() {} },
        fs, os, crypto, Buffer, process, Date, CONFIG_PATH, DB_PATH, dbFunctions, userRights,
        lastUpdateSourceRead: 0, cachedUpdateSource: userRights.DEFAULT_UPDATE_SOURCE, UPDATE_SOURCE_REREAD_MS: 0,
        refreshGithubIfEnabled() {},
        loadLocalSettings: () => localSettings,
        saveLocalSettings: changes => { localSettings = { ...localSettings, ...changes }; },
        safeStorage: { isEncryptionAvailable: () => true, encryptString: text => Buffer.from(text), decryptString: data => data.toString() },
        databaseKey: key, db: null, accountsDb: null, currentConfig: null,
        loggedInUsername: null, loggedInCanWrite: false, loginAccountRow: null, loginRightsConfirmed: false,
        loggedInIsAdminAccount: false, adminSessionUnlocked: false, adminSessionSource: null,
        safeDbCall: async fn => {
            try { return { success: true, data: await fn() }; } catch (err) { return { success: false, error: err.message }; }
        },
        ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } }
    });
    vm.runInContext(source, context);
    context.accountsDb = dbFunctions.initAccountsDatabase(path.join(dir, 'accounts.sqlite'));
    opened.push(context);
    return { context, call: (channel, ...args) => handlers[channel]({}, ...args) };
}

// Wie ein App-Start: anmelden, Datenbank oeffnen, Rechte feststellen.
async function start(username, password) {
    const app = createInstance();
    const c = app.context;
    const session = await c.tryLoginWithCredentials(c.accountsDb, username, password);
    assert.ok(session, `Anmeldung ${username}`);
    c.loggedInUsername = session.username;
    c.loginAccountRow = session.account;
    c.currentConfig = c.loadConfig();
    c.db = dbFunctions.initDatabase(DB_PATH, session.key);
    await c.initializeAccountRights();
    app.canWrite = () => c.requireWriteAccess().then(() => true, () => false);
    app.ok = async (channel, ...args) => {
        const result = await app.call(channel, ...args);
        assert.equal(result.success, true, `${channel}: ${result.error}`);
        return result.data;
    };
    app.fails = async (pattern, channel, ...args) => {
        const result = await app.call(channel, ...args);
        assert.equal(result.success, false, `${channel} haette scheitern muessen`);
        if (pattern) assert.match(result.error, pattern);
    };
    return app;
}
const readConfig = () => JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8'));

app.whenReady().then(async () => {
    let exitCode = 0;
    try {
        // Stand vor 3.49.0: Rechte in accounts.sqlite, Kennwort in config.json.
        const accountsDb = dbFunctions.initAccountsDatabase(path.join(dir, 'accounts.sqlite'));
        for (const [username, isAdmin, canWrite] of [['chef', true, true], ['anna', false, true], ['leser', false, false]]) {
            await dbFunctions.createAccount(accountsDb, { username, password: PW, dbKeyBuffer: rawKey, isAdmin, canWrite });
        }
        dbFunctions.initDatabase(DB_PATH, key).close();
        const helper = createInstance().context;
        const oldHash = helper.hashPassword('123456');
        fs.writeFileSync(CONFIG_PATH, JSON.stringify({ adminPasswordHash: oldHash, headerInfoText: 'Halle 3' }));

        // 1. Uebernahme
        const anna = await start('anna', PW);
        const placeholder = helper.ADMIN_HASH_PLACEHOLDER;
        assert.equal(readConfig().adminPasswordHash, placeholder, 'Hash aus config.json entfernt');
        assert.equal(readConfig().headerInfoText, 'Halle 3', 'uebrige Einstellungen bleiben');
        assert.ok(helper.isValidPasswordHashFormat(placeholder), 'Version 3.48 startet nur mit formal gueltigem Hash');
        assert.equal(await anna.canWrite(), true);
        await anna.fails(null, 'admin:autoUnlock');
        assert.equal((await anna.call('admin:login', 'falsch')).success, false);
        assert.deepEqual({ ...(await anna.call('admin:login', '123456')) }, { success: true, isDefaultPassword: true });
        const chef = await start('chef', PW);
        assert.equal(chef.context.adminSessionSource, 'account');
        const leser = await start('leser', PW);
        assert.equal(await leser.canWrite(), false);
        assert.ok(!fs.readFileSync(DB_PATH).includes(Buffer.from('account_rights')), 'Datenbank ist verschluesselt');
        console.log('PASS: rights and admin password move into the encrypted database');

        // Update-Quelle: nur ein Admin stellt um, config.json zaehlt nicht
        const sourceOf = app => { app.context.lastUpdateSourceRead = 0; return app.context.getUpdateSource(); };
        const configBefore = fs.readFileSync(CONFIG_PATH);
        assert.equal(sourceOf(leser), userRights.DEFAULT_UPDATE_SOURCE, 'ohne Eintrag gilt der Standard');
        await leser.fails(/Admin Level/, 'config:setUpdateSource', 'folder');
        await chef.fails(/Ungültige/, 'config:setUpdateSource', 'sonstwo');
        await chef.ok('config:setUpdateSource', 'github');
        fs.writeFileSync(CONFIG_PATH, JSON.stringify({ ...JSON.parse(configBefore), updateSource: 'folder' }));
        leser.context.currentConfig = leser.context.loadConfig();
        assert.equal(sourceOf(leser), 'github', 'Eintrag in config.json wird ignoriert');
        fs.writeFileSync(CONFIG_PATH, configBefore);
        await chef.ok('config:setUpdateSource', 'folder');
        assert.equal(sourceOf(leser), 'folder', 'Umstellung kommt bei anderen Instanzen an');
        console.log('PASS: update source lives in the encrypted database');

        // 2. Manipulation von accounts.sqlite und config.json wirkt nicht
        accountsDb.prepare("UPDATE accounts SET is_admin = 1, can_write = 1 WHERE username = 'leser'").run();
        fs.writeFileSync(CONFIG_PATH, JSON.stringify({ ...readConfig(), adminPasswordHash: helper.hashPassword('angreifer') }));
        const attacker = await start('leser', PW);
        assert.equal(await attacker.canWrite(), false);
        await attacker.fails(null, 'admin:autoUnlock');
        assert.equal((await attacker.call('admin:login', 'angreifer')).success, false);
        assert.equal(readConfig().adminPasswordHash, placeholder);
        await attacker.fails(/Admin Level/, 'accounts:setIsAdmin', { username: 'leser', isAdmin: true });
        await attacker.fails(/Admin Level/, 'admin:changePassword', 'neues-kennwort');

        // Eigene Kontozeile auf den Admin umbenennen, anmelden, echte Zeile zurueck.
        const rename = accountsDb.prepare('UPDATE accounts SET username = ? WHERE username = ?');
        rename.run('chef-weg', 'chef');
        rename.run('chef', 'leser');
        const impostor = await start('chef', PW);
        assert.equal(impostor.context.loginRightsConfirmed, false);
        await impostor.fails(null, 'admin:autoUnlock');
        await impostor.ok('account:changeOwnPassword', { oldPassword: PW, newPassword: 'passwort-2' });
        await impostor.fails(null, 'admin:autoUnlock');
        rename.run('leser', 'chef');
        rename.run('chef', 'chef-weg');
        await impostor.fails(null, 'admin:autoUnlock');
        assert.equal(await impostor.canWrite(), false);
        await chef.ok('admin:autoUnlock');
        console.log('PASS: edited accounts.sqlite and config.json grant nothing');

        // 3. Nicht bestaetigtes Konto (Passwort an der App vorbei geaendert) neu bestaetigen
        let list = await chef.ok('accounts:list');
        assert.deepEqual(list.map(r => [r.username, r.is_admin, r.can_write, r.rights_confirmed]),
            [['anna', 0, 1, true], ['chef', 1, 1, true], ['leser', 0, 0, false]]);
        assert.ok(list.every(r => !('wrapped_key' in r)), 'keine Krypto-Felder an die Oberflaeche');
        await chef.ok('accounts:setCanWrite', { username: 'leser', canWrite: true });
        assert.equal(await (await start('leser', 'passwort-2')).canWrite(), true);

        // 4. Verwaltung: live wirksam, Passwortwechsel behaelt Rechte, Mindestlaenge
        await chef.ok('accounts:setCanWrite', { username: 'anna', canWrite: false });
        anna.context.clearAdminSession();
        assert.equal(await anna.canWrite(), false, 'wirkt in laufender Sitzung');
        await chef.ok('accounts:setIsAdmin', { username: 'anna', isAdmin: true });
        await anna.ok('admin:autoUnlock');
        // Gespeichertes Passwort zieht mit: nur nach Erfolg und nur beim eigenen Konto
        anna.context.setRememberedUsername('Anna');
        anna.context.setRememberedPassword(PW);
        await anna.fails(/ist falsch/, 'account:changeOwnPassword', { oldPassword: 'falsch-falsch', newPassword: 'passwort-3' });
        assert.equal(anna.context.getRememberedPassword(), PW, 'Fehlversuch aendert nichts');
        await anna.ok('account:changeOwnPassword', { oldPassword: PW, newPassword: 'passwort-3' });
        assert.equal(anna.context.getRememberedPassword(), 'passwort-3', 'gespeichertes Passwort zieht mit');
        await anna.ok('admin:autoUnlock');
        chef.context.setRememberedUsername('anna');
        chef.context.setRememberedPassword('passwort-3');
        await chef.ok('accounts:resetPassword', { username: 'anna', password: 'passwort-4' });
        assert.equal(chef.context.getRememberedPassword(), 'passwort-3', 'fremdes Konto zuruecksetzen speichert nichts');
        chef.context.setRememberedPassword('');
        await chef.ok('accounts:resetPassword', { username: 'chef', password: PW });
        assert.equal(chef.context.getRememberedPassword(), '', 'ohne gespeichertes Passwort wird keines angelegt');
        chef.context.setRememberedUsername('chef');
        chef.context.setRememberedPassword('veraltet-1');
        await chef.ok('accounts:resetPassword', { username: 'chef', password: PW });
        assert.equal(chef.context.getRememberedPassword(), PW, 'eigenes Konto ueber die Kontenliste');
        assert.equal((await start('anna', 'passwort-4')).context.adminSessionSource, 'account');
        await chef.fails(/mindestens 8/, 'accounts:create', { username: 'neu', password: 'kurz' });
        await chef.ok('accounts:create', { username: 'Neu', password: 'passwort-5' });
        const neu = await start('neu', 'passwort-5');
        assert.equal(await neu.canWrite(), true);
        assert.equal(neu.context.adminSessionUnlocked, false);
        await chef.fails(/mindestens 8/, 'admin:changePassword', '1234567');
        await chef.ok('admin:changePassword', 'neues-kennwort');
        assert.equal((await neu.call('admin:login', '123456')).success, false);
        assert.deepEqual({ ...(await neu.call('admin:login', 'neues-kennwort')) }, { success: true, isDefaultPassword: false });
        assert.equal(readConfig().adminPasswordHash, placeholder);

        // Fingerabdruck nicht speicherbar: altes Passwort und Rechte bleiben
        const original = userRights.updateAccountFingerprint;
        userRights.updateAccountFingerprint = () => { throw new Error('Netzlaufwerk weg'); };
        await chef.fails(/Netzlaufwerk/, 'account:changeOwnPassword', { oldPassword: PW, newPassword: 'passwort-9' });
        assert.equal(chef.context.getRememberedPassword(), PW, 'zurueckgenommene Aenderung laesst auch das gespeicherte Passwort');
        userRights.updateAccountFingerprint = original;
        assert.equal((await start('chef', PW)).context.adminSessionSource, 'account');
        console.log('PASS: account management keeps rights in sync');

        // 5. Letztes Admin-Konto bleibt, mit und ohne Admin-Kennwort
        await chef.ok('accounts:delete', 'anna'); // Admin, aber nicht der letzte
        await chef.ok('accounts:delete', 'leser');
        const byPassword = await start('neu', 'passwort-5');
        await byPassword.ok('admin:login', 'neues-kennwort');
        for (const instance of [chef, byPassword]) {
            await instance.fails(/letzte Konto mit Adminlevel/, 'accounts:setIsAdmin', { username: 'chef', isAdmin: false });
            await instance.fails(/letzte Konto mit Adminlevel/, 'accounts:delete', 'chef');
        }
        chef.context.db.prepare("DELETE FROM account_rights_meta WHERE key = 'adminPasswordHash'").run();
        await neu.fails(/kein Admin-Kennwort festgelegt/, 'admin:login', 'neues-kennwort');
        await chef.fails(/letzte Konto mit Adminlevel/, 'accounts:delete', 'chef');
        await chef.ok('admin:changePassword', 'neues-kennwort');
        await chef.ok('accounts:setIsAdmin', { username: 'neu', isAdmin: true });
        assert.equal((await chef.ok('accounts:setIsAdmin', { username: 'chef', isAdmin: false })).currentSessionLocked, true);
        // Eigenes Adminlevel in einem Schritt gegen Teamleitung tauschen und zurueck
        const own = await start('neu', 'passwort-5');
        const ownRights = () => userRights.getAccountRights(byPassword.context.db, accountsDb.prepare("SELECT * FROM accounts WHERE username = 'neu'").get());
        await own.fails(/letzte Konto mit Adminlevel/, 'accounts:setIsLead', { username: 'neu', isLead: true });
        await byPassword.ok('accounts:setIsAdmin', { username: 'chef', isAdmin: true });
        assert.equal((await own.ok('accounts:setIsLead', { username: 'neu', isLead: true })).currentSessionLocked, true);
        assert.deepEqual([ownRights().isAdmin, ownRights().isLead, ownRights().canWrite], [false, true, true]);
        assert.deepEqual([own.context.adminSessionUnlocked, own.context.loggedInIsLeadAccount, own.context.leadSessionActive], [false, true, true]);
        assert.equal(accountsDb.prepare("SELECT is_admin FROM accounts WHERE username = 'neu'").get().is_admin, 0, 'Kopie fuer aeltere Versionen');
        await own.fails(/Admin Level/, 'accounts:setIsLead', { username: 'neu', isLead: false });
        await own.ok('admin:login', 'neues-kennwort');
        assert.equal((await own.ok('accounts:setIsAdmin', { username: 'neu', isAdmin: true })).currentSessionLocked, false);
        assert.deepEqual([ownRights().isAdmin, ownRights().isLead, own.context.loggedInIsLeadAccount, own.context.leadSessionActive], [true, false, false, false]);
        await byPassword.ok('accounts:setIsAdmin', { username: 'chef', isAdmin: false });
        console.log('PASS: own admin level can be swapped for team lead and back');
        // Letztes Konto ueberhaupt
        await byPassword.ok('accounts:delete', 'chef');
        await byPassword.fails(/letzte verbleibende Konto/, 'accounts:delete', 'neu');
        console.log('PASS: last admin account and last account are protected');

        // Backup: Datenbankschluessel darf nicht in der Konsole landen
        const logged = [];
        const originalWarn = console.warn;
        console.warn = (...args) => logged.push(args.join(' '));
        try {
            await dbFunctions.backupEncryptedDatabase(byPassword.context.db, path.join(dir, 'backup.sqlite'), key);
        } finally {
            console.warn = originalWarn;
        }
        assert.deepEqual(logged, [], 'Backup ohne Warnungen');
        assert.notEqual(fs.readFileSync(path.join(dir, 'backup.sqlite')).subarray(0, 15).toString(), 'SQLite format 3', 'Backup ist verschluesselt');
        // Regelmeldungen sind Nutzerhinweise (safeDbCall: kein "Datenbankfehler:")
        await assert.rejects(dbFunctions.createAccount(accountsDb, { username: 'neu', password: PW, dbKeyBuffer: rawKey }),
            err => err.isUserError === true && /existiert bereits/.test(err.message));
        dbFunctions.initDatabase(path.join(dir, 'backup.sqlite'), key).close();
        console.log('PASS: backup works and does not log the database key');

        // 6. Wiederherstellung mit der Key.txt: neues erstes Konto, alte Rechte weg
        accountsDb.prepare('DELETE FROM accounts').run();
        await dbFunctions.createAccount(accountsDb, { username: 'neu', password: PW, dbKeyBuffer: rawKey });
        await helper.accountsDb.close();
        helper.accountsDb = dbFunctions.initAccountsDatabase(path.join(dir, 'accounts.sqlite'));
        await helper.grantFirstAccountRights(key, 'neu');
        const restored = await start('neu', PW);
        assert.equal(restored.context.adminSessionSource, 'account');
        assert.equal(await restored.canWrite(), true);
        assert.equal((await restored.call('admin:login', 'neues-kennwort')).success, true, 'Admin-Kennwort bleibt');
        console.log('PASS: recovery with Key.txt creates a working admin account');
        accountsDb.close();
    } catch (err) {
        console.error(err);
        exitCode = 1;
    } finally {
        opened.forEach(c => { for (const handle of [c.db, c.accountsDb]) { try { if (handle) handle.close(); } catch (err) { /* egal */ } } });
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (err) { /* egal */ }
        app.exit(exitCode);
    }
});
