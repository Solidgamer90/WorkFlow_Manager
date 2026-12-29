// WorkFlow Manager – Copyright © 2026 Solidgamer90. MIT-Lizenz, siehe LICENSE.
// Rechte der Nutzerkonten und Admin-Kennwort (seit 3.49.0) in der
// verschluesselten "Workflow Manager.sqlite".
//
// Warum nicht mehr accounts.sqlite bzw. config.json: Beide Dateien sind
// unverschluesselt und lassen sich im Datenordner mit einem Editor aendern.
// accounts.sqlite bekommt Adminlevel und Schreibrecht nur noch als Kopie, damit
// aeltere Programmversionen bis zum Update weiterarbeiten koennen.
//
// Fingerabdruck: accounts.sqlite bleibt unverschluesselt. Ohne Bindung koennte
// jemand dort seine eigene Kontozeile auf den Namen eines Admins umbenennen und
// sich mit dem EIGENEN Passwort unter diesem Namen anmelden. Gespeichert wird
// deshalb ein Hash ueber Name und verpackten Schluessel der Kontozeile. Passt er
// nicht, gelten die Rechte als nicht bestaetigt: kein Adminlevel, kein
// Schreibrecht, bis ein Admin sie neu setzt.
//
// Bewusst ohne Electron und ohne Dateizugriff, damit es sich direkt testen laesst.
const crypto = require('crypto');

const META_MIGRATED = 'migrated';
const META_ADMIN_PASSWORD = 'adminPasswordHash';
const META_UPDATE_SOURCE = 'updateSource';
// Gilt, solange kein Admin die Update-Quelle umgestellt hat: 'github' oder 'folder' (Netzlaufwerk).
const DEFAULT_UPDATE_SOURCE = 'github';
const NO_RIGHTS = Object.freeze({ isAdmin: false, canWrite: false, isLead: false, confirmed: false });

function ensureSchema(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS account_rights (
            username TEXT PRIMARY KEY,
            is_admin INTEGER NOT NULL DEFAULT 0,
            can_write INTEGER NOT NULL DEFAULT 0,
            fingerprint TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS account_rights_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    // Teamleitung (seit 4.4.0): Admin-Funktionen der Startseite ohne Einstellungen.
    // Aeltere Versionen kennen die Spalte nicht, dort zaehlt nur das Schreibrecht.
    if (!db.prepare('PRAGMA table_info(account_rights)').all().some(c => c.name === 'is_lead')) {
        db.exec('ALTER TABLE account_rights ADD COLUMN is_lead INTEGER NOT NULL DEFAULT 0');
    }
}

function getMeta(db, key) {
    const row = db.prepare('SELECT value FROM account_rights_meta WHERE key = ?').get(key);
    return row ? row.value : null;
}

function setMeta(db, key, value) {
    db.prepare('INSERT OR REPLACE INTO account_rights_meta (key, value) VALUES (?, ?)').run(key, String(value));
}

function cleanName(name) {
    return String(name || '').trim().toLowerCase();
}

// Hash ueber alles, was eine Kontozeile ausmacht. Aendert sich das Passwort,
// aendert sich auch der Fingerabdruck (siehe updateAccountFingerprint).
function accountFingerprint(account) {
    const parts = [
        cleanName(account.username), account.salt, account.scrypt_n, account.scrypt_r, account.scrypt_p,
        account.wrapped_key, account.iv, account.auth_tag
    ].map(value => String(value === undefined || value === null ? '' : value));
    return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex');
}

function upsert(db, account, { isAdmin, canWrite, isLead }) {
    db.prepare(`
        INSERT OR REPLACE INTO account_rights (username, is_admin, can_write, is_lead, fingerprint, updated_at)
        VALUES (?, ?, ?, ?, ?, ?)
    `).run(cleanName(account.username), isAdmin ? 1 : 0, canWrite ? 1 : 0,
        // Nie zusammen mit Adminlevel, nie ohne Schreibrecht
        isLead && canWrite && !isAdmin ? 1 : 0, accountFingerprint(account), new Date().toISOString());
}

// { isAdmin, canWrite, confirmed } fuer eine volle Zeile aus accounts.sqlite.
function getAccountRights(db, account) {
    if (!db || !account) return NO_RIGHTS;
    const row = db.prepare('SELECT * FROM account_rights WHERE username = ?').get(cleanName(account.username));
    if (!row || row.fingerprint !== accountFingerprint(account)) return NO_RIGHTS;
    return { isAdmin: !!row.is_admin, canWrite: !!row.can_write, isLead: !!row.is_lead, confirmed: true };
}

// Setzt Adminlevel, Teamleitung und/oder Schreibrecht und bestaetigt dabei den aktuellen
// Stand der Kontozeile. Nicht uebergebene Werte bleiben; bei einem nicht
// bestaetigten Konto gelten sie als "aus".
function setAccountRights(db, account, changes) {
    db.transaction(() => {
        const current = getAccountRights(db, account);
        const isAdmin = changes.isAdmin === undefined ? current.isAdmin : changes.isAdmin;
        if (changes.isLead && isAdmin) {
            const err = new Error('Ein Konto kann nicht gleichzeitig Adminlevel und Teamleitung haben.');
            err.isUserError = true;
            throw err;
        }
        upsert(db, account, {
            isAdmin,
            // Teamleitung schliesst Schreibrechte ein
            canWrite: changes.isLead ? true : (changes.canWrite === undefined ? current.canWrite : changes.canWrite),
            isLead: changes.isLead === undefined ? current.isLead : changes.isLead
        });
    }).immediate();
}

// Nach einem Passwortwechsel. Nur wenn der bisherige Stand bestaetigt war -
// sonst koennte ein umbenanntes Konto so die Rechte des echten uebernehmen.
function updateAccountFingerprint(db, previousAccount, nextAccount) {
    db.transaction(() => {
        const current = getAccountRights(db, previousAccount);
        if (current.confirmed) upsert(db, nextAccount, current);
    }).immediate();
}

function removeAccount(db, username) {
    db.prepare('DELETE FROM account_rights WHERE username = ?').run(cleanName(username));
}

function getAdminPasswordHash(db) {
    return getMeta(db, META_ADMIN_PASSWORD) || null;
}

function setAdminPasswordHash(db, hash) {
    setMeta(db, META_ADMIN_PASSWORD, hash);
}

// Update-Quelle (seit 3.50.4 hier statt in config.json): Der Ordner "update"
// prueft keine Signatur. Liesse sich die Quelle mit einem Editor umstellen,
// koennte jemand den Schutz der signierten GitHub-Updates umgehen.
function getUpdateSource(db) {
    const value = getMeta(db, META_UPDATE_SOURCE);
    return value === 'github' || value === 'folder' ? value : DEFAULT_UPDATE_SOURCE;
}

function setUpdateSource(db, source) {
    if (source !== 'github' && source !== 'folder') throw new Error('Ungültige Update-Quelle.');
    setMeta(db, META_UPDATE_SOURCE, source);
}

// Einmalige Uebernahme aus accounts.sqlite und config.json. Danach werden beide
// fuer die Rechte nie wieder gelesen. legacyAdminHash: bisheriger Hash aus
// config.json oder null. Rueckgabe: true, wenn gerade uebernommen wurde.
function migrateOnce(db, accounts, legacyAdminHash) {
    return db.transaction(() => {
        if (getMeta(db, META_MIGRATED) === '1') return false;
        accounts.forEach(account => upsert(db, account, { isAdmin: !!account.is_admin, canWrite: !!account.can_write }));
        if (legacyAdminHash) setAdminPasswordHash(db, legacyAdminHash);
        setMeta(db, META_MIGRATED, '1');
        return true;
    }).immediate();
}

// Ersteinrichtung oder Wiederherstellung mit der Key.txt: Das gerade angelegte
// erste Konto wird Admin, Rechte frueherer Konten entfallen. Ein bereits
// gespeichertes Admin-Kennwort bleibt.
function startWithFirstAccount(db, account, legacyAdminHash) {
    db.transaction(() => {
        const alreadyMigrated = getMeta(db, META_MIGRATED) === '1';
        db.prepare('DELETE FROM account_rights').run();
        upsert(db, account, { isAdmin: true, canWrite: true });
        if (!alreadyMigrated && legacyAdminHash) setAdminPasswordHash(db, legacyAdminHash);
        setMeta(db, META_MIGRATED, '1');
    }).immediate();
}

// Tabelle "Rechte" (seit 4.5.4, Einstellungen > Nutzerkonten): je Funktion die
// niedrigste Rolle, die sie nutzen darf. 'read' = alle Konten, 'write' = ab
// Schreibrechten, 'lead' = nur Teamleitung und Admin. Die beiden duerfen immer alles.
// Liegt als JSON in app_settings der verschluesselten Hauptdatenbank.
// Hier stehen die erlaubten Stufen je Funktion.
const ROLE_RIGHTS = Object.freeze({
    print: ['read', 'write', 'lead'],
    centralPrint: ['read', 'write', 'lead'],
    measureExport: ['read', 'write', 'lead'],
    masterEntries: ['read', 'write', 'lead'],
    masterHistory: ['write', 'lead'],
    masterStatusWindow: ['write', 'lead'],
    masterStatusChange: ['write', 'lead'],
    multiCopy: ['write', 'lead']
});

function readAppSetting(db, key) {
    const row = db.prepare('SELECT value FROM app_settings WHERE key = ?').get(key);
    return row ? row.value : null;
}

function parseObject(json) {
    try { return Object(JSON.parse(json)); } catch (err) { return {}; }
}

// Stand aus den Einstellungen vor 4.5.4 (Datenbank und config.json), solange
// noch niemand die Tabelle geaendert hat.
function getLegacyRoleRights(db, config) {
    const report = parseObject(readAppSetting(db, 'report_settings'));
    const cfg = config || {};
    return {
        print: report.printWriteOnly === true ? 'write' : 'read',
        centralPrint: report.centralWriteOnly === true ? 'write' : 'read',
        measureExport: 'lead',
        masterEntries: readAppSetting(db, 'hide_master_entries') === '1' ? 'lead' : 'read',
        masterHistory: 'write',
        masterStatusWindow: 'lead',
        masterStatusChange: cfg.masterStatusRequiresAdmin === true ? 'lead' : 'write',
        multiCopy: cfg.multiCopyRequiresAdmin !== false ? 'lead' : 'write'
    };
}

// Ausgeblendete Master kann niemand umstellen. Gespeichert bleibt die eigene Stufe,
// sie gilt wieder, sobald Master sichtbar sind.
function applyRightDependencies(rights) {
    return rights.masterEntries === 'lead' ? { ...rights, masterStatusChange: 'lead' } : rights;
}

// Die Stufen, die tatsaechlich gelten.
function getRoleRights(db, readConfig) {
    return applyRightDependencies(readRoleRights(db, readConfig));
}

// readConfig wird nur aufgerufen, wenn etwas noch nicht gespeichert ist.
function readRoleRights(db, readConfig) {
    const stored = parseObject(readAppSetting(db, 'role_rights'));
    const keys = Object.keys(ROLE_RIGHTS);
    const known = key => ROLE_RIGHTS[key].includes(stored[key]);
    const legacy = keys.every(known) ? null : getLegacyRoleRights(db, readConfig());
    return Object.fromEntries(keys.map(key => [key, known(key) ? stored[key] : legacy[key]]));
}

// Speichert immer alle Stufen. Ohne changes wird nur der bisherige Stand
// festgehalten, bevor die alten Einstellungen ueberschrieben werden.
function saveRoleRights(db, readConfig, changes = {}) {
    for (const [key, level] of Object.entries(changes)) {
        if (!Object.hasOwn(ROLE_RIGHTS, key) || !ROLE_RIGHTS[key].includes(level)) throw new Error('Ungültige Angabe für die Rechte.');
    }
    return db.transaction(() => {
        const rights = { ...readRoleRights(db, readConfig), ...changes };
        db.prepare(`
            INSERT INTO app_settings (key, value) VALUES ('role_rights', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(JSON.stringify(rights));
        return applyRightDependencies(rights);
    }).immediate();
}

module.exports = {
    ROLE_RIGHTS,
    applyRightDependencies,
    getRoleRights,
    saveRoleRights,
    NO_RIGHTS,
    ensureSchema,
    accountFingerprint,
    getAccountRights,
    setAccountRights,
    updateAccountFingerprint,
    removeAccount,
    getAdminPasswordHash,
    setAdminPasswordHash,
    DEFAULT_UPDATE_SOURCE,
    getUpdateSource,
    setUpdateSource,
    migrateOnce,
    startWithFirstAccount
};
