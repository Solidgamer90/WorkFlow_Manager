// WorkFlow Manager – Copyright © 2026 Solidgamer90. MIT-Lizenz, siehe LICENSE.
const Database = require('better-sqlite3-multiple-ciphers');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const userRights = require('./userRights.js');
const trash = require('./trash.js');
const measurementExport = require('./measurementExport.js');

// Die zehn Stammdaten-Felder eines Datensatzes (Spalten der Tabelle datasets).
// Ihr sichtbarer Name kommt aus stammdaten_field_settings.custom_label,
// ohne eigenen Namen heissen sie "Feld 1" bis "Feld 10" (Frontend).
const STAMMDATEN_FIELD_KEYS = ['feld1', 'feld2', 'feld3', 'feld4', 'feld5', 'feld6', 'feld7', 'feld8', 'feld9', 'feld10'];

// Standard fuer "nur mit Admin Level aenderbar", solange ein Admin das nicht
// im Admin Bereich anders festgelegt hat.
const DEFAULT_FIELD_ADMIN_REQUIREMENT = {
    feld1: 1, feld2: 1, feld3: 1, feld4: 1, feld5: 1,
    feld6: 1, feld7: 1,
    feld8: 0, feld9: 0, feld10: 0
};

// Pflichtfelder (seit 3.47.0 im Admin Bereich per Checkbox einstellbar). Seit
// 4.3.1 startet eine neue Datenbank ohne Pflichtfelder (nur die Kennung ist
// noetig). Diese frueher fest verdrahteten Felder gelten nur noch beim
// Nachruesten alter Datenbanken, damit sich dort nichts aendert.
const DEFAULT_FIELD_REQUIRED = {
    feld1: 1, feld2: 0, feld3: 1, feld4: 1, feld5: 1,
    feld6: 0, feld7: 1,
    feld8: 0, feld9: 0, feld10: 0
};

// Spalten in der Uebersicht "Alle Datensaetze" (Admin Bereich, pro Feld
// einstellbar, hoechstens MAX_OVERVIEW_COLUMNS). Standard = die bis dahin
// fest angezeigten Spalten.
const DEFAULT_FIELD_SHOW_IN_OVERVIEW = {
    feld1: 1, feld3: 1, feld4: 1, feld7: 1
};
const MAX_OVERVIEW_COLUMNS = 8;

// ==========================================
// MEHRBENUTZERBETRIEB AUF NETZLAUFWERK
// ==========================================
// Diese Datei liegt (zusammen mit der .sqlite-Datei) auf einem Netzlaufwerk,
// auf das mehrere Nutzer GLEICHZEITIG mit jeweils eigener EXE-Instanz zugreifen.
//
// WICHTIG: WAL-Modus wird hier bewusst NICHT verwendet. WAL benötigt
// Shared-Memory-Dateien (-wal/-shm) zwischen den Prozessen, was über
// Netzwerk-Dateisysteme (SMB/CIFS) oft nicht zuverlässig funktioniert.
// SQLite selbst rät davon ab. Wir bleiben daher beim klassischen
// Rollback-Journal (Standard), das über Netzlaufwerke deutlich robuster ist.
//
// Zusätzliche Absicherungen:
// - busy_timeout: SQLite wartet intern bis zu X ms, statt sofort mit
//   "database is locked" abzubrechen, wenn ein anderer Nutzer gerade schreibt.
// - withRetry(): zusätzliche Wiederholungsversuche auf Anwendungsebene,
//   falls busy_timeout nicht ausreicht (z.B. bei kurzfristigen Locking-
//   Eigenheiten des Netzwerk-Dateisystems).

const BUSY_TIMEOUT_MS = 8000;   // SQLite wartet intern bis zu 8s auf einen freien Lock
const RETRY_ATTEMPTS = 5;       // zusätzliche Versuche auf Anwendungsebene
const RETRY_DELAY_MS = 250;     // Wartezeit zwischen den Versuchen


// ==========================================
// SQLCIPHER / DATENBANK-VERSCHLUESSELUNG
// ==========================================
// better-sqlite3-multiple-ciphers behaelt die synchrone better-sqlite3-API bei,
// verwendet aber SQLite3MultipleCiphers als SQLite-Unterbau. Fuer diese App wird
// gezielt der SQLCipher-AES-256-Modus in der SQLCipher-v4-kompatiblen Konfiguration
// verwendet. Der eigentliche Schluessel wird in main.js verwaltet und bei JEDEM
// Oeffnen einer Verbindung als 64-stelliger Hex-String uebergeben. Dieser wird als
// echter 32-Byte-Raw-Key an SQLCipher uebergeben.
//
// WICHTIG: Reihenfolge ist zwingend: cipher -> legacy -> key -> erster DB-Zugriff.
// Erst der Zugriff auf sqlite_master prueft wirklich, ob der Schluessel stimmt.
const SQLCIPHER_CIPHER = 'sqlcipher';
const SQLCIPHER_LEGACY_VERSION = 4;
const SQLITE_HEADER = Buffer.from('SQLite format 3\0', 'binary');


// Schema-Migrationen werden beim Start jeder App-Instanz ausgefuehrt. Auf dem
// gemeinsamen Netzlaufwerk koennen mehrere PCs nahezu gleichzeitig starten.
// Ohne einen kurzen, dateibasierten Init-Lock koennten zwei Prozesse denselben
// fehlenden ALTER-TABLE-Schritt gleichzeitig sehen und einer davon mit
// "duplicate column" abbrechen. Das wx-Flag erzeugt die Lock-Datei atomar.
const SCHEMA_LOCK_STALE_MS = 5 * 60 * 1000;
const SCHEMA_LOCK_WAIT_MS = 30 * 1000;
const SCHEMA_LOCK_POLL_MS = 100;
const schemaSleepArray = new Int32Array(new SharedArrayBuffer(4));

function sleepSync(ms) {
    Atomics.wait(schemaSleepArray, 0, 0, ms);
}

function acquireSchemaInitLock(dbPath) {
    const lockPath = `${dbPath}.schema-init.lock`;
    const deadline = Date.now() + SCHEMA_LOCK_WAIT_MS;
    const token = `${process.pid}|${os.hostname()}|${crypto.randomUUID()}`;

    while (Date.now() < deadline) {
        if (fs.existsSync(lockPath)) {
            try {
                if (Date.now() - fs.statSync(lockPath).mtimeMs > SCHEMA_LOCK_STALE_MS) {
                    fs.unlinkSync(lockPath);
                }
            } catch (err) { /* Race: Lock wurde gerade entfernt */ }
        }

        try {
            fs.writeFileSync(lockPath, token, { flag: 'wx', encoding: 'utf-8' });
            return { path: lockPath, token };
        } catch (err) {
            if (!err || err.code !== 'EEXIST') throw err;
        }
        sleepSync(SCHEMA_LOCK_POLL_MS);
    }

    throw new Error(`Datenbank-Initialisierung ist seit mehr als ${Math.round(SCHEMA_LOCK_WAIT_MS / 1000)} Sekunden durch eine andere Instanz gesperrt: ${path.basename(dbPath)}`);
}

function releaseSchemaInitLock(lockInfo) {
    if (!lockInfo) return;
    try {
        if (fs.readFileSync(lockInfo.path, 'utf-8') === lockInfo.token) fs.unlinkSync(lockInfo.path);
    } catch (err) { /* best effort / Lock bereits verschwunden oder ersetzt */ }
}

function normalizeDbKey(dbKey) {
    const key = String(dbKey || '').trim();
    if (!/^[0-9a-fA-F]{64}$/.test(key)) {
        throw new Error('Ungueltiger Datenbank-Schluessel: erwartet werden genau 64 Hex-Zeichen (256 Bit).');
    }
    return key.toLowerCase();
}

function applySqlCipherKey(db, dbKey, mode = 'raw') {
    const key = normalizeDbKey(dbKey);
    db.pragma(`cipher='${SQLCIPHER_CIPHER}'`);
    db.pragma(`legacy=${SQLCIPHER_LEGACY_VERSION}`);

    if (mode === 'raw') {
        // x'<64 Hex-Zeichen>' bedeutet bei SQLCipher: exakt diese 32 Byte als
        // Raw-Key verwenden (kein zweites Ableiten aus einer Text-Passphrase).
        db.pragma(`key="x'${key}'"`);
    } else if (mode === 'legacy-passphrase') {
        // Kompatibilität mit dem kurzzeitig erzeugten 3.27.0-Teststand: dort
        // wurde derselbe 64-stellige Zufallswert als Text-Passphrase gesetzt.
        db.pragma(`key='${key}'`);
    } else if (mode === 'legacy-hexkey') {
        // Kompatibilitaet mit einem kurzzeitig erzeugten Review-Zwischenstand,
        // der Klartext-Datenbanken per PRAGMA hexrekey migrierte. Sollte eine
        // solche DB bereits existieren, kann der gleiche 64-stellige Key hier
        // mit der korrespondierenden hexkey-Semantik noch geoeffnet werden.
        db.pragma(`hexkey='${key}'`);
    } else {
        throw new Error(`Unbekannter SQLCipher-Key-Modus: ${mode}`);
    }

    // Temporaere Tabellen/Indizes nicht als unverschluesselte Temp-Dateien ablegen.
    db.pragma('temp_store = MEMORY');

    // PRAGMA key selbst meldet auch bei einem falschen Schluessel keinen Fehler.
    // Ein echter Lesezugriff ist deshalb zwingend fuer die Validierung.
    db.prepare('SELECT count(*) AS count FROM sqlite_master').get();
    return key;
}

function tryOpenEncryptedDatabase(dbPath, dbKey, options, mode) {
    const db = new Database(dbPath, { timeout: BUSY_TIMEOUT_MS, ...options });
    try {
        applySqlCipherKey(db, dbKey, mode);
        return db;
    } catch (err) {
        try { db.close(); } catch (closeErr) { /* nichts mehr zu retten */ }
        throw err;
    }
}

function openEncryptedDatabase(dbPath, dbKey, options = {}) {
    // Neue/aktuelle Datenbanken immer mit echtem 32-Byte-Raw-Key öffnen.
    try {
        return tryOpenEncryptedDatabase(dbPath, dbKey, options, 'raw');
    } catch (rawError) {
        // Falls eine DB bereits mit dem ersten 3.27.0-Teststand erzeugt wurde,
        // darf das Nachprüfungsupdate sie nicht aussperren. Deshalb genau einmal
        // mit der damaligen Text-Passphrase-Semantik versuchen.
        try {
            const db = tryOpenEncryptedDatabase(dbPath, dbKey, options, 'legacy-passphrase');
            console.warn(`[SQLCipher] ${dbPath} verwendet noch den 3.27.0-Kompatibilitätsmodus (Text-Passphrase).`);
            return db;
        } catch (legacyError) {
            // Ein sehr kurzer 3.27.5-Review-Zwischenstand verwendete fuer die
            // Klartextmigration hexrekey. Falls damit bereits eine Test-DB
            // erzeugt wurde, diese ebenfalls nicht aussperren. Neue Migrationen
            // verwenden ab jetzt durchgaengig die SQLCipher-Raw-Key-Notation.
            try {
                const db = tryOpenEncryptedDatabase(dbPath, dbKey, options, 'legacy-hexkey');
                console.warn(`[SQLCipher] ${dbPath} verwendet noch den 3.27.5-Kompatibilitätsmodus (hexkey).`);
                return db;
            } catch (hexKeyError) {
                // Der Raw-Fehler ist normalerweise die aussagekräftigere SQLite-Meldung.
                throw rawError;
            }
        }
    }
}

function isPlaintextDatabaseFile(dbPath) {
    if (!fs.existsSync(dbPath)) return false;
    const stat = fs.statSync(dbPath);
    if (stat.size < SQLITE_HEADER.length) return false;

    const fd = fs.openSync(dbPath, 'r');
    try {
        const header = Buffer.alloc(SQLITE_HEADER.length);
        const bytesRead = fs.readSync(fd, header, 0, header.length, 0);
        return bytesRead === SQLITE_HEADER.length && header.equals(SQLITE_HEADER);
    } finally {
        fs.closeSync(fd);
    }
}

function verifyEncryptedDatabase(dbPath, dbKey) {
    if (!fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) {
        return { success: false, error: 'Datenbankdatei fehlt oder ist leer.' };
    }

    try {
        const db = openEncryptedDatabase(dbPath, dbKey, { fileMustExist: true });
        try {
            db.prepare('SELECT count(*) AS count FROM sqlite_master').get();
        } finally {
            db.close();
        }
        return { success: true };
    } catch (err) {
        return { success: false, error: err.message || String(err) };
    }
}

function encryptPlainDatabaseInPlace(dbPath, dbKey) {
    const key = normalizeDbKey(dbKey);

    if (!fs.existsSync(dbPath) || fs.statSync(dbPath).size === 0) {
        return { encrypted: false, skipped: true };
    }

    // Bereits verschluesselt? Dann nur sicherstellen, dass der angegebene Key passt.
    if (!isPlaintextDatabaseFile(dbPath)) {
        const verified = verifyEncryptedDatabase(dbPath, key);
        if (!verified.success) {
            throw new Error(`Datei ist nicht als unverschluesselte SQLite-Datenbank erkennbar und konnte auch mit dem Schluessel nicht geoeffnet werden: ${dbPath}\n${verified.error}`);
        }
        return { encrypted: false, alreadyEncrypted: true };
    }

    const db = new Database(dbPath, { timeout: BUSY_TIMEOUT_MS, fileMustExist: true });
    try {
        // Den Cipher fuer die NAECHSTE rekey-Operation direkt nach dem Oeffnen
        // festlegen. Ohne Key bleibt die bestehende Quelldatei bis zum rekey
        // weiterhin eine normale, lesbare Klartext-SQLite-Datenbank.
        db.pragma(`cipher='${SQLCIPHER_CIPHER}'`);
        db.pragma(`legacy=${SQLCIPHER_LEGACY_VERSION}`);

        // Erst sicherstellen, dass die Quelldatei als normale SQLite-DB lesbar ist.
        db.prepare('SELECT count(*) AS count FROM sqlite_master').get();
        db.pragma('journal_mode = DELETE');
        db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
        db.pragma('temp_store = MEMORY');

        // Dieselbe SQLCipher-Raw-Key-Notation verwenden wie beim spaeteren
        // Oeffnen: x'<64 Hex-Zeichen>' steht fuer exakt 32 Byte Key-Material
        // ohne erneute Passphrase-Ableitung. So sind Migration und Reopen
        // garantiert semantisch identisch.
        db.pragma(`rekey="x'${key}'"`);

        // Der geoeffnete Handle muss danach weiterhin lesbar sein.
        db.prepare('SELECT count(*) AS count FROM sqlite_master').get();
    } finally {
        try { db.close(); } catch (err) { /* Fehler wird durch Reopen-Pruefung erkannt */ }
    }

    // Nach dem Schliessen bewusst noch einmal mit einem FRISCHEN Handle testen.
    const verified = verifyEncryptedDatabase(dbPath, key);
    if (!verified.success || isPlaintextDatabaseFile(dbPath)) {
        throw new Error(`Verschluesselung konnte nicht verifiziert werden: ${dbPath}${verified.error ? `\n${verified.error}` : ''}`);
    }

    return { encrypted: true };
}

async function createEncryptedMigrationBackup(sourcePath, destinationPath, dbKey) {
    const key = normalizeDbKey(dbKey);
    const localTempDir = path.join(
        os.tmpdir(),
        `workflow-manager-sqlcipher-migration-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    );
    const localTempDb = path.join(localTempDir, path.basename(destinationPath));

    fs.mkdirSync(localTempDir, { recursive: true });
    try {
        // Den konsistenten Snapshot zuerst NUR lokal im Temp-Verzeichnis erzeugen.
        // So liegt auch waehrend der Migration keine zusaetzliche Klartext-Kopie
        // dauerhaft im gemeinsamen Netzwerk-Backup-Ordner.
        const source = new Database(sourcePath, { timeout: BUSY_TIMEOUT_MS, fileMustExist: true });
        try {
            source.pragma('temp_store = MEMORY');
            source.prepare('SELECT count(*) AS count FROM sqlite_master').get();
            await source.backup(localTempDb);
        } finally {
            try { source.close(); } catch (err) { /* ignorieren */ }
        }

        encryptPlainDatabaseInPlace(localTempDb, key);
        const verifiedLocal = verifyEncryptedDatabase(localTempDb, key);
        if (!verifiedLocal.success || isPlaintextDatabaseFile(localTempDb)) {
            throw new Error(`Lokale Migrationssicherung konnte nicht als verschluesselt verifiziert werden: ${verifiedLocal.error || localTempDb}`);
        }

        fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
        if (fs.existsSync(destinationPath)) fs.unlinkSync(destinationPath);
        fs.copyFileSync(localTempDb, destinationPath);

        const verifiedDest = verifyEncryptedDatabase(destinationPath, key);
        if (!verifiedDest.success || isPlaintextDatabaseFile(destinationPath)) {
            try { fs.unlinkSync(destinationPath); } catch (err) { /* ignorieren */ }
            throw new Error(`Verschluesselte Migrationssicherung konnte am Ziel nicht verifiziert werden: ${verifiedDest.error || destinationPath}`);
        }

        return destinationPath;
    } finally {
        try { fs.rmSync(localTempDir, { recursive: true, force: true }); } catch (err) { /* best effort */ }
    }
}

function vacuumInto(sourceDb, destination) {
    // VACUUM INTO akzeptiert laut SQLite-Dokumentation einen skalaren Ausdruck
    // als Dateinamen. Ein gebundener Parameter vermeidet Probleme mit Apostrophen
    // und Sonderzeichen in Windows-/Netzwerkpfaden. Die Zieldatei darf vorher
    // nicht existieren.
    sourceDb.prepare('VACUUM INTO ?').run(destination);
}

async function backupEncryptedDatabase(sourceDb, destinationPath, dbKey) {
    const key = normalizeDbKey(dbKey);
    const localTempDir = path.join(
        os.tmpdir(),
        `workflow-manager-sqlcipher-backup-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    );
    const localTempDb = path.join(localTempDir, path.basename(destinationPath));

    fs.mkdirSync(localTempDir, { recursive: true });
    try {
        // WICHTIG: better-sqlite3s Online-Backup-API kann bei SQLite3 Multiple
        // Ciphers eine verschluesselte Quelle nicht in den intern neu geoeffneten
        // (zunaechst unverschluesselten) Ziel-Handle sichern. Das endet mit:
        //   "backup is not supported with incompatible source and target databases"
        // Deshalb verwenden wir fuer laufende verschluesselte Datenbanken
        // VACUUM INTO. SQLite garantiert dabei einen konsistenten Snapshot.
        //
        // Die Zieldatei uebernimmt dabei Cipher und Schluessel der Quelle, es
        // entsteht also keine Klartext-Sicherung. Fuer den Fall, dass ein anderer
        // SQLite-Unterbau das nicht tut, wird sofort nachverschluesselt; geprueft
        // wird in jedem Fall. Die Temp-Datei entfernt der finally-Block.
        vacuumInto(sourceDb, localTempDb);
        if (isPlaintextDatabaseFile(localTempDb)) encryptPlainDatabaseInPlace(localTempDb, key);

        const verifiedTemp = verifyEncryptedDatabase(localTempDb, key);
        if (!verifiedTemp.success || isPlaintextDatabaseFile(localTempDb)) {
            throw new Error(`Lokale Backup-Zwischendatei konnte nicht als verschluesselte Datenbank verifiziert werden: ${verifiedTemp.error || localTempDb}`);
        }

        // Erst die fertig erzeugte UND gepruefte verschluesselte Datei auf das
        // Netzlaufwerk kopieren. Eine vorhandene Datei im temporaeren Tagesordner
        // darf hierbei ersetzt werden; der uebergeordnete Backup-Code veroeffentlicht
        // den gesamten Tagesordner erst nach erfolgreichem Abschluss aller DBs.
        fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
        if (fs.existsSync(destinationPath)) fs.unlinkSync(destinationPath);
        fs.copyFileSync(localTempDb, destinationPath);

        const verifiedDest = verifyEncryptedDatabase(destinationPath, key);
        if (!verifiedDest.success || isPlaintextDatabaseFile(destinationPath)) {
            try { fs.unlinkSync(destinationPath); } catch (err) { /* ignorieren */ }
            throw new Error(`Verschluesseltes Backup konnte am Ziel nicht verifiziert werden: ${verifiedDest.error || destinationPath}`);
        }

        return destinationPath;
    } finally {
        try { fs.rmSync(localTempDir, { recursive: true, force: true }); } catch (err) { /* Temp-Aufraeumen ist best effort */ }
    }
}

// Hinweis fuer den Nutzer, keine technische Stoerung: safeDbCall (main.js) reicht
// die Meldung dann ohne "Datenbankfehler:" durch.
function userError(message) {
    const err = new Error(message);
    err.isUserError = true;
    return err;
}

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

async function withRetry(fn, description) {
    let lastError;
    for (let attempt = 1; attempt <= RETRY_ATTEMPTS; attempt++) {
        try {
            return fn();
        } catch (err) {
            lastError = err;
            const isBusy = err && (err.code === 'SQLITE_BUSY' || err.code === 'SQLITE_LOCKED');
            if (!isBusy || attempt === RETRY_ATTEMPTS) {
                throw err;
            }
            console.warn(`[DB] "${description}" blockiert (Versuch ${attempt}/${RETRY_ATTEMPTS}), erneuter Versuch in ${RETRY_DELAY_MS}ms...`);
            await delay(RETRY_DELAY_MS);
        }
    }
    throw lastError;
}

// ==========================================
// NUTZERKONTEN (accounts.sqlite, seit 3.29.0)
// ==========================================
// Ersetzt die lokale Key.txt: statt den rohen SQLCipher-Schluessel auf jedem
// PC als Datei zu verteilen, bekommt jeder Nutzer ein eigenes Konto mit
// Passwort. Der echte 32-Byte-Datenbankschluessel wird EINMALIG erzeugt und
// dann pro Konto mit AES-256-GCM "verpackt" - der aus dem jeweiligen Passwort
// abgeleitete Schluessel (scrypt) ist der Verpackungsschluessel. accounts.sqlite
// selbst bleibt bewusst UNVERSCHLUESSELT (liegt im gemeinsamen Datenordner):
// ohne das richtige Passwort ist wrapped_key nur ein nutzloser Blob, bei
// ordentlichen scrypt-Parametern praktisch nicht brute-forcebar.
//
// scrypt-Parameter werden PRO KONTO in der Datenbank gespeichert (nicht fest
// verdrahtet) - so lassen sie sich spaeter erhoehen, ohne bestehende Konten
// beim naechsten Login unbenutzbar zu machen.
// N=2^17 gemessen (siehe Krypto-Rundlauf-Test): ca. 300ms Ableitungsdauer auf
// einem normalen Entwickler-PC - liegt damit im gewuenschten 200-500ms-
// Zielkorridor (spuerbar, aber nicht nervig). Nur beim Login/Passwort-Aendern
// relevant, nicht in einem haeufig durchlaufenen Pfad.
const SCRYPT_N = 2 ** 17;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const DERIVED_KEY_LENGTH = 32; // fuer AES-256
const GCM_IV_LENGTH = 12;      // GCM-Standard-Noncelaenge

function deriveKeyFromPassword(password, saltHex, n, r, p) {
    // Node begrenzt scryptSync() per Default auf 32 MB Arbeitsspeicher
    // (maxmem) - bei den hier verwendeten Kostenparametern (u.a. N=2^15,
    // r=8: rechnerisch ca. 128*N*r Byte, siehe Node-Doku zu scrypt) reicht das
    // NICHT aus und scryptSync wirft sonst sofort einen RangeError. maxmem
    // wird deshalb bewusst grosszuegig ueber dem tatsaechlichen Bedarf gesetzt.
    const requiredBytes = 128 * n * r;
    const maxmem = Math.max(64 * 1024 * 1024, requiredBytes * 2);
    return crypto.scryptSync(String(password || ''), Buffer.from(saltHex, 'hex'), DERIVED_KEY_LENGTH, { N: n, r, p, maxmem });
}

// Verpackt einen 32-Byte-DB-Schluessel mit einem Passwort. Wird sowohl beim
// Anlegen eines neuen Kontos als auch bei jeder Passwort-Aenderung (eigenes
// oder per Admin zurueckgesetztes Passwort) aufgerufen - der DB-Schluessel
// selbst aendert sich dabei NIE, nur seine Verpackung.
function wrapDbKey(dbKeyBuffer, password) {
    const salt = crypto.randomBytes(16);
    const iv = crypto.randomBytes(GCM_IV_LENGTH);
    const derivedKey = deriveKeyFromPassword(password, salt.toString('hex'), SCRYPT_N, SCRYPT_R, SCRYPT_P);
    const cipher = crypto.createCipheriv('aes-256-gcm', derivedKey, iv);
    const wrapped = Buffer.concat([cipher.update(dbKeyBuffer), cipher.final()]);
    const authTag = cipher.getAuthTag();
    return {
        salt: salt.toString('hex'),
        iv: iv.toString('hex'),
        wrappedKey: wrapped.toString('hex'),
        authTag: authTag.toString('hex'),
        scryptN: SCRYPT_N,
        scryptR: SCRYPT_R,
        scryptP: SCRYPT_P
    };
}

// Entpackt den DB-Schluessel mit dem angegebenen Passwort. Wirft bei falschem
// Passwort zuverlaessig eine Exception (GCM-Auth-Tag-Pruefung in
// decipher.final() schlaegt fehl) - das IST die eigentliche "Passwort
// falsch"-Pruefung, kein separater Hash-Vergleich.
function unwrapDbKey(account, password) {
    const derivedKey = deriveKeyFromPassword(password, account.salt, account.scrypt_n, account.scrypt_r, account.scrypt_p);
    const decipher = crypto.createDecipheriv('aes-256-gcm', derivedKey, Buffer.from(account.iv, 'hex'));
    decipher.setAuthTag(Buffer.from(account.auth_tag, 'hex'));
    return Buffer.concat([
        decipher.update(Buffer.from(account.wrapped_key, 'hex')),
        decipher.final() // wirft hier bei falschem Passwort/manipulierten Daten
    ]);
}

// accounts.sqlite ist bewusst eine GANZ NORMALE, unverschluesselte SQLite-
// Datenbank (kein cipher/legacy/key-Pragma) - siehe Erlaeuterung oben.
function initAccountsDatabase(dbPath) {
    const schemaLockPath = acquireSchemaInitLock(dbPath);
    let db = null;
    try {
        db = new Database(dbPath, { timeout: BUSY_TIMEOUT_MS });

        // Gleiche Netzlaufwerk-Absicherungen wie bei den verschluesselten
        // Datenbanken (siehe initDatabase).
        db.pragma('journal_mode = DELETE');
        db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
        db.pragma('synchronous = FULL');

        db.exec(`
            CREATE TABLE IF NOT EXISTS accounts (
                username TEXT PRIMARY KEY,
                salt TEXT NOT NULL,
                scrypt_n INTEGER NOT NULL,
                scrypt_r INTEGER NOT NULL,
                scrypt_p INTEGER NOT NULL,
                wrapped_key TEXT NOT NULL,
                iv TEXT NOT NULL,
                auth_tag TEXT NOT NULL,
                can_write INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL,
                password_changed_at TEXT NOT NULL
            );
        `);

        // Migration fuer bereits bestehende accounts.sqlite-Dateien (seit
        // 3.30.0): is_admin-Spalte per ALTER TABLE nachruesten, gleiches
        // Muster wie die uebrigen Spalten-Migrationen in initDatabase().
        const accountColumns = db.prepare('PRAGMA table_info(accounts)').all().map(c => c.name);
        if (!accountColumns.includes('is_admin')) {
            db.exec('ALTER TABLE accounts ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
        }

        return db;
    } catch (err) {
        try { if (db) db.close(); } catch (closeErr) { /* Originalfehler behalten */ }
        throw err;
    } finally {
        releaseSchemaInitLock(schemaLockPath);
    }
}

// Volle Zeile inkl. Krypto-Feldern - wird fuer den Login (unwrapDbKey) und
// fuer die Passwort-Aenderung gebraucht. NIEMALS direkt an den Renderer
// durchreichen (siehe listAccountsSafe fuer die ungefaehrliche Variante).
function getAccount(accountsDb, username) {
    return withRetry(() => {
        return accountsDb.prepare('SELECT * FROM accounts WHERE username = ?').get(normalizeUsername(username)) || null;
    }, `getAccount(${username})`);
}

// Fuer die Admin-Bereich-Liste ("Nutzerkonten"): absichtlich OHNE salt/iv/
// wrapped_key/auth_tag/scrypt-Parameter - die verlassen den Main-Prozess nie.
function listAccountsSafe(accountsDb) {
    return withRetry(() => {
        return accountsDb.prepare(
            'SELECT username, can_write, is_admin, created_at, password_changed_at FROM accounts ORDER BY username ASC'
        ).all();
    }, 'listAccountsSafe');
}

// Volle Zeilen aller Konten - nur fuer den Main-Prozess (Fingerabdruck der
// Rechte, siehe userRights.js), nie an den Renderer geben.
function listAccountRows(accountsDb) {
    return withRetry(() => accountsDb.prepare('SELECT * FROM accounts ORDER BY username ASC').all(), 'listAccountRows');
}

function countAccounts(accountsDb) {
    return withRetry(() => {
        return accountsDb.prepare('SELECT COUNT(*) AS cnt FROM accounts').get().cnt;
    }, 'countAccounts');
}

function createAccount(accountsDb, { username, password, dbKeyBuffer, canWrite = true, isAdmin = false }) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) throw userError('Es wurde kein Nutzername angegeben.');
        const wrapped = wrapDbKey(dbKeyBuffer, password);
        const now = new Date().toISOString();
        try {
            accountsDb.prepare(`
                INSERT INTO accounts (username, salt, scrypt_n, scrypt_r, scrypt_p, wrapped_key, iv, auth_tag, can_write, is_admin, created_at, password_changed_at)
                VALUES (@username, @salt, @scryptN, @scryptR, @scryptP, @wrappedKey, @iv, @authTag, @canWrite, @isAdmin, @createdAt, @passwordChangedAt)
            `).run({
                username: normalized,
                salt: wrapped.salt, scryptN: wrapped.scryptN, scryptR: wrapped.scryptR, scryptP: wrapped.scryptP,
                wrappedKey: wrapped.wrappedKey, iv: wrapped.iv, authTag: wrapped.authTag,
                canWrite: canWrite ? 1 : 0, isAdmin: isAdmin ? 1 : 0, createdAt: now, passwordChangedAt: now
            });
        } catch (err) {
            if (err && (err.code === 'SQLITE_CONSTRAINT_PRIMARYKEY' || err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/.test(err.message || ''))) {
                throw userError(`Ein Konto mit dem Namen "${normalized}" existiert bereits.`);
            }
            throw err;
        }
        return normalized;
    }, `createAccount(${username})`);
}

// Verpackt den DB-Schluessel neu mit dem neuen Passwort und ersetzt die
// Krypto-Felder der bestehenden Kontozeile. Wird sowohl fuer die
// Selbstbedienung ("Passwort aendern", nach Pruefung des alten Passworts) als
// auch fuer das Admin-Zuruecksetzen eines fremden Kontos verwendet.
function updateAccountPassword(accountsDb, username, { password, dbKeyBuffer }) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const wrapped = wrapDbKey(dbKeyBuffer, password);
        const now = new Date().toISOString();
        const info = accountsDb.prepare(`
            UPDATE accounts SET
                salt = @salt, scrypt_n = @scryptN, scrypt_r = @scryptR, scrypt_p = @scryptP,
                wrapped_key = @wrappedKey, iv = @iv, auth_tag = @authTag, password_changed_at = @passwordChangedAt
            WHERE username = @username
        `).run({
            username: normalized,
            salt: wrapped.salt, scryptN: wrapped.scryptN, scryptR: wrapped.scryptR, scryptP: wrapped.scryptP,
            wrappedKey: wrapped.wrappedKey, iv: wrapped.iv, authTag: wrapped.authTag, passwordChangedAt: now
        });
        if (info.changes === 0) throw userError(`Konto "${normalized}" nicht gefunden.`);
    }, `updateAccountPassword(${username})`);
}

// Setzt die Passwort-Felder auf eine zuvor gelesene Zeile zurueck - falls nach
// updateAccountPassword der Fingerabdruck der Rechte nicht gespeichert werden
// konnte (siehe changeAccountPassword in main.js).
function restoreAccountPassword(accountsDb, account) {
    return withRetry(() => {
        accountsDb.prepare(`
            UPDATE accounts SET
                salt = @salt, scrypt_n = @scrypt_n, scrypt_r = @scrypt_r, scrypt_p = @scrypt_p,
                wrapped_key = @wrapped_key, iv = @iv, auth_tag = @auth_tag, password_changed_at = @password_changed_at
            WHERE username = @username
        `).run(account);
    }, `restoreAccountPassword(${account.username})`);
}

// Nur noch Kopie fuer Programmversionen vor 3.49.0, massgeblich ist userRights.js.
function setAccountCanWrite(accountsDb, username, canWrite) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const info = accountsDb.prepare('UPDATE accounts SET can_write = ? WHERE username = ?')
            .run(canWrite ? 1 : 0, normalized);
        if (info.changes === 0) throw userError(`Konto "${normalized}" nicht gefunden.`);
    }, `setAccountCanWrite(${username})`);
}

// Nur noch Kopie fuer Programmversionen vor 3.49.0, massgeblich ist userRights.js.
function setAccountIsAdmin(accountsDb, username, isAdmin) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const info = accountsDb.prepare('UPDATE accounts SET is_admin = ? WHERE username = ?')
            .run(isAdmin ? 1 : 0, normalized);
        if (info.changes === 0) throw userError(`Konto "${normalized}" nicht gefunden.`);
    }, `setAccountIsAdmin(${username})`);
}

function deleteAccount(accountsDb, username) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const info = accountsDb.prepare('DELETE FROM accounts WHERE username = ?').run(normalized);
        if (info.changes === 0) throw userError(`Konto "${normalized}" nicht gefunden.`);
    }, `deleteAccount(${username})`);
}

// Sichert accounts.sqlite als konsistenten Snapshot im automatischen Backup
// (siehe performBackupIfNeeded in main.js). WICHTIG: accounts.sqlite ist die
// EINZIGE Stelle, an der der SQLCipher-Schluessel (verpackt) ueberhaupt noch
// existiert - ohne dieses Backup waere ein versehentliches Loeschen/Beschaedigen
// der Datei bei neu eingerichteten Datenordnern (kein Key.txt mehr vorhanden)
// nicht mehr wiederherstellbar. Anders als bei den SQLCipher-Datenbanken ist
// hier KEINE Verschluesselung noetig - ein normaler, konsistenter Snapshot
// per better-sqlite3s Online-Backup-API genuegt, erst lokal, dann auf das
// Netzlaufwerk kopiert (gleiches Vorgehen wie bei den anderen Backups, um nie
// eine unvollstaendige Datei im gemeinsamen Ordner sichtbar zu machen).
async function backupAccountsDatabase(accountsDb, destinationPath) {
    const localTempDir = path.join(
        os.tmpdir(),
        `workflow-manager-accounts-backup-${process.pid}-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`
    );
    const localTempDb = path.join(localTempDir, path.basename(destinationPath));

    fs.mkdirSync(localTempDir, { recursive: true });
    try {
        await accountsDb.backup(localTempDb);

        fs.mkdirSync(path.dirname(destinationPath), { recursive: true });
        if (fs.existsSync(destinationPath)) fs.unlinkSync(destinationPath);
        fs.copyFileSync(localTempDb, destinationPath);

        return destinationPath;
    } finally {
        try { fs.rmSync(localTempDir, { recursive: true, force: true }); } catch (err) { /* best effort */ }
    }
}

// migrate: false oeffnet nur, ohne den Aufbau anzufassen (Programm unter der Mindestversion).
// Gilt genauso fuer initChatDatabase und initUsersDatabase.
function initDatabase(dbPath, dbKey, { migrate = true } = {}) {
    const schemaLockPath = acquireSchemaInitLock(dbPath);
    let db = null;
    try {
        db = openEncryptedDatabase(dbPath, dbKey);

    // Rollback-Journal statt WAL (siehe Erläuterung oben) + langer busy_timeout
    db.pragma('journal_mode = DELETE');
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.pragma('foreign_keys = ON');
    // synchronous=FULL ist bei Netzlaufwerken die sicherste (wenn auch langsamste)
    // Einstellung - reduziert das Risiko von Korruption bei Verbindungsabbrüchen.
    db.pragma('synchronous = FULL');

    // Registriert eine kleine SQL-Funktion fuer eine echte WORT-Suche
    // (Wortgrenzen, nicht nur Teilstring) - fuer die Stichwort-Markierung in
    // getAllDatasets(). Ein reines "LIKE '%test%'" wuerde auch in "Testlauf" oder
    // "Attest" anschlagen. Kein \b, das kennt keine Umlaute und faende
    // z.B. "Öl" nie. MUSS bei JEDER neuen Verbindung neu registriert werden -
    // better-sqlite3 speichert eigene Funktionen nicht in der Datei, sondern
    // nur pro offener Connection.
    db.function('word_match', { deterministic: true }, (text, word) => {
        if (!text || !word) return 0;
        const escaped = String(word).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const re = new RegExp(`(?<![\\p{L}\\p{N}_])${escaped}(?![\\p{L}\\p{N}_])`, 'iu');
        return re.test(String(text)) ? 1 : 0;
    });

    if (!migrate) return db;

    userRights.ensureSchema(db);
    trash.ensureSchema(db);

    db.exec(`
        CREATE TABLE IF NOT EXISTS datasets (
            barcode TEXT PRIMARY KEY,
            feld1 TEXT DEFAULT '',
            feld2 TEXT DEFAULT '',
            feld3 TEXT DEFAULT '',
            feld4 TEXT DEFAULT '',
            feld5 TEXT DEFAULT '',
            feld7 TEXT DEFAULT '',
            feld8 TEXT DEFAULT '',
            feld9 TEXT DEFAULT '',
            feld6 TEXT DEFAULT '',
            feld10 TEXT DEFAULT ''
        );

        CREATE TABLE IF NOT EXISTS entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            barcode TEXT NOT NULL,
            title TEXT DEFAULT '',
            text TEXT DEFAULT '',
            status TEXT DEFAULT 'Offen',
            sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT,
            FOREIGN KEY (barcode) REFERENCES datasets(barcode) ON DELETE CASCADE
        );

        -- counts_as_done / ignore_in_progress steuern die Fortschritts-Anzeige
        -- ("Erledigt"-Spalte 3/10) in der Uebersicht "Alle Datensaetze":
        --   counts_as_done      = 1 -> Arbeitsschritte mit diesem Status gelten als erledigt
        --   ignore_in_progress  = 1 -> Arbeitsschritte mit diesem Status werden gar nicht
        --                              mitgezaehlt (z.B. reine Info-Eintraege)
        -- Es darf immer nur EINE der beiden Angaben gesetzt sein (wird sowohl im
        -- Frontend als auch hier in updateStatusFlags() erzwungen).
        CREATE TABLE IF NOT EXISTS status_options (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            color TEXT NOT NULL,
            icon TEXT NOT NULL,
            sort_order INTEGER NOT NULL,
            counts_as_done INTEGER NOT NULL DEFAULT 0,
            ignore_in_progress INTEGER NOT NULL DEFAULT 0
        );

        CREATE TABLE IF NOT EXISTS status_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL,
            field_name TEXT NOT NULL DEFAULT 'Status',
            old_value TEXT,
            new_value TEXT,
            status TEXT NOT NULL,
            changed_at TEXT NOT NULL,
            initials TEXT NOT NULL,
            entry_role TEXT DEFAULT NULL,
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS stammdaten_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            barcode TEXT NOT NULL,
            field_name TEXT NOT NULL,
            old_value TEXT,
            new_value TEXT,
            changed_at TEXT NOT NULL,
            initials TEXT NOT NULL,
            FOREIGN KEY (barcode) REFERENCES datasets(barcode) ON DELETE CASCADE
        );

        CREATE TABLE IF NOT EXISTS attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL,
            original_name TEXT NOT NULL,
            stored_name TEXT NOT NULL,
            mime_type TEXT,
            size INTEGER,
            uploaded_at TEXT NOT NULL,
            FOREIGN KEY (entry_id) REFERENCES entries(id) ON DELETE CASCADE
        );

        -- SCHREIBRECHTE (seit 3.14.0, offiziell seit 3.15.0)
        -- Liste der Windows-Anmeldenamen, die Lese- UND Schreibrechte haben.
        -- Alle anderen Nutzer bekommen beim Start ein Fenster, in dem sie sich
        -- entweder per Kennwort freischalten oder mit reinen Leserechten
        -- fortfahren koennen. Ist die Liste LEER, haben bewusst ALLE Nutzer
        -- Schreibrechte (Verhalten wie vor Einfuehrung dieser Funktion) - sonst
        -- wuerde sich beim ersten Start nach dem Update jeder selbst aussperren.
        -- Namen werden klein geschrieben gespeichert, da Windows-Anmeldenamen
        -- nicht zwischen Gross-/Kleinschreibung unterscheiden.
        CREATE TABLE IF NOT EXISTS write_access_users (
            username TEXT PRIMARY KEY,
            created_at TEXT NOT NULL
        );

        -- Kleine Schluessel/Wert-Tabelle fuer die Einstellungen rund um die
        -- Schreibrechte - aktuell nur der Hash des Ausweich-Kennworts
        -- ("password_hash"). Bewusst eine eigene Tabelle statt einer weiteren
        -- Spalte in write_access_users, da es sich um EINE globale Einstellung
        -- handelt und nicht um eine Eigenschaft eines einzelnen Nutzers.
        CREATE TABLE IF NOT EXISTS write_access_config (
            key TEXT PRIMARY KEY,
            value TEXT
        );

        -- Legt fest, ob fuer ein einzelnes Stammdaten-Feld auf der Startseite
        -- aktives Admin Level zum Aendern noetig ist, UND welchen Anzeigenamen
        -- das Feld tragen soll (z.B. "Feld 8" -> "Werksnummer").
        -- Geteilt zwischen allen Nutzern (wie status_options), damit ein Admin
        -- das zentral im Admin Bereich festlegen kann, ohne dass dafuer eine
        -- neue Version noetig ist.
        CREATE TABLE IF NOT EXISTS stammdaten_field_settings (
            field_key TEXT PRIMARY KEY,
            requires_admin INTEGER NOT NULL DEFAULT 1,
            custom_label TEXT,
            required INTEGER NOT NULL DEFAULT 0,
            show_in_overview INTEGER NOT NULL DEFAULT 0
        );

        -- Zentrale Einstellungen als Schluessel/Wert, fuer alle Nutzer gleich
        -- (seit 4.3.1: Ausdruck und PDF).
        CREATE TABLE IF NOT EXISTS app_settings (
            key TEXT PRIMARY KEY,
            value TEXT
        );

        -- Vorlagen fuer den Arbeitsschritte-Import (seit 4.4.0, vorher Dateien
        -- in einem Ordner). content hat dasselbe Zeilenformat wie die TXT-Datei,
        -- so bleiben Import und Export ohne Umwandlung moeglich.
        CREATE TABLE IF NOT EXISTS templates (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            content TEXT NOT NULL,
            updated_at TEXT NOT NULL
        );

        -- ZEITERFASSUNG (Beta, seit 3.25.0)
        -- Abrechnungszeitraeume: es gibt IMMER genau einen offenen Zeitraum
        -- (closed_at IS NULL). Ein "Reset" durch den Admin schliesst den
        -- aktuellen und legt einen neuen an - es wird dabei NIE etwas
        -- geloescht, wodurch alte Zeitraeume dauerhaft einsehbar bleiben.
        CREATE TABLE IF NOT EXISTS time_periods (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL,
            started_at TEXT NOT NULL,
            closed_at TEXT,
            closed_by TEXT
        );

        -- Eine Zeile je Arbeitsschritt + Nutzer + Abrechnungszeitraum
        -- (UNIQUE weiter unten) - beim Speichern wird der Wert ueberschrieben,
        -- nicht ergaenzt (bewusste Entscheidung: "Summe pro Nutzer" statt
        -- vieler Einzelbuchungen).
        --
        -- barcode_snapshot/entry_title_snapshot halten fest, WORAUF gebucht
        -- wurde. Absichtlich KEIN "ON DELETE CASCADE" auf entries: wird ein
        -- Arbeitsschritt spaeter geloescht, darf die bereits abgerechnete Zeit
        -- eines abgeschlossenen Zeitraums nicht mitverschwinden - die Buchung
        -- bleibt dann mit ihren Snapshot-Werten nachvollziehbar bestehen.
        CREATE TABLE IF NOT EXISTS time_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER,
            username TEXT NOT NULL,
            period_id INTEGER NOT NULL,
            minutes INTEGER NOT NULL,
            barcode_snapshot TEXT,
            entry_title_snapshot TEXT,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            FOREIGN KEY (period_id) REFERENCES time_periods(id)
        );

        CREATE UNIQUE INDEX IF NOT EXISTS idx_time_entries_unique
            ON time_entries(entry_id, username, period_id);
        CREATE INDEX IF NOT EXISTS idx_time_entries_period ON time_entries(period_id);
        CREATE INDEX IF NOT EXISTS idx_time_entries_user ON time_entries(username, period_id);

        -- Einzelbuchungen (seit 3.44.0, Testphase): jede Arbeitssitzung eines
        -- Nutzers an einem Arbeitsschritt ist eine eigene Zeile mit
        --   work_at    = Zeitstempel der Buchung (wann gearbeitet wurde; bei
        --                "Zeitstempel manuell waehlen" vom Nutzer gewaehlt)
        --   created_at = wann die Buchung erfasst wurde (immer automatisch)
        -- time_entries bleibt als SUMME je Arbeitsschritt/Nutzer/Zeitraum
        -- bestehen (siehe recomputeTimeEntryAggregate) - alle Auswertungen,
        -- Exporte und aeltere App-Versionen arbeiten unveraendert darauf.
        -- source: 'booking' = normale Buchung, 'legacy' = aus der bisherigen
        -- Summen-Erfassung uebernommen, 'correction' = Ausgleich, wenn die
        -- Summe direkt geaendert wurde (Admin-Korrektur, "Meine Zeiten" nach
        -- Abrechnungszeitraum oder eine aeltere App-Version).
        CREATE TABLE IF NOT EXISTS time_bookings (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER,
            username TEXT NOT NULL,
            period_id INTEGER NOT NULL,
            minutes INTEGER NOT NULL,
            work_at TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL,
            source TEXT NOT NULL DEFAULT 'booking'
        );
        CREATE INDEX IF NOT EXISTS idx_time_bookings_group ON time_bookings(entry_id, username, period_id);
        CREATE INDEX IF NOT EXISTS idx_time_bookings_user_work ON time_bookings(username, work_at);

        -- Der Index, der wirklich nur EINEN offenen Zeitraum erlaubt, wird
        -- bewusst erst NACH dem CREATE-TABLE-Block angelegt. Auf alten DBs
        -- koennen durch gleichzeitige Starts theoretisch bereits mehrere offene
        -- Zeitraeume vorhanden sein; diese werden direkt darunter einmalig
        -- bereinigt, bevor die harte DB-Constraint aktiviert wird.

        -- Indizes auf die Fremdschlüssel-Spalten: ohne die müsste SQLite bei
        -- z.B. "alle Arbeitsschritte zu Barcode X" jede einzelne Zeile der
        -- kompletten Tabelle durchsuchen. Bei wenigen hundert Zeilen unmerklich,
        -- bei mehreren hunderttausend/Millionen Zeilen (viele Barcodes x viele
        -- Arbeitsschritte x Verlaufseinträge) macht das einen spürbaren Unterschied.
        -- "IF NOT EXISTS" macht das Anlegen auf bereits bestehenden Datenbanken
        -- zu einem harmlosen No-Op - keine separate Migration nötig.
        CREATE INDEX IF NOT EXISTS idx_entries_barcode ON entries(barcode);
        CREATE INDEX IF NOT EXISTS idx_status_history_entry_id ON status_history(entry_id);
        CREATE INDEX IF NOT EXISTS idx_attachments_entry_id ON attachments(entry_id);
    `);

    // ZEITERFASSUNG: Durch mehrere gleichzeitig startende App-Instanzen konnte
    // der bisherige "SELECT ob offen -> INSERT"-Ablauf theoretisch zwei offene
    // Abrechnungszeitraeume erzeugen. Bereinigung UND Constraint-Anlage laufen in
    // EINER BEGIN-IMMEDIATE-Transaktion. Dadurch kann auch eine bereits laufende
    // aeltere App-Instanz nicht genau zwischen Bereinigung und Index-Anlage noch
    // einen zweiten offenen Zeitraum einschieben.
    db.exec('BEGIN IMMEDIATE');
    try {
        const openTimePeriods = db.prepare(
            'SELECT id, started_at FROM time_periods WHERE closed_at IS NULL ORDER BY id DESC'
        ).all();
        if (openTimePeriods.length > 1) {
            const keepOpen = openTimePeriods[0];
            const recoveryClosedAt = keepOpen.started_at || new Date().toISOString();
            const closeOldOpenPeriod = db.prepare(
                'UPDATE time_periods SET closed_at = ?, closed_by = ? WHERE id = ? AND closed_at IS NULL'
            );
            openTimePeriods.slice(1).forEach(row => {
                closeOldOpenPeriod.run(recoveryClosedAt, 'system-recovery', row.id);
            });
        }

        // Eine partielle UNIQUE-Constraint auf einen konstanten Ausdruck erlaubt
        // beliebig viele geschlossene Zeilen, aber exakt hoechstens eine Zeile mit
        // closed_at IS NULL. Damit ist die Regel auch bei mehreren Prozessen nicht
        // nur Anwendungslogik, sondern atomar in SQLite abgesichert.
        db.exec(`
            CREATE UNIQUE INDEX IF NOT EXISTS idx_time_periods_single_open
            ON time_periods((1))
            WHERE closed_at IS NULL;
        `);
        db.exec('COMMIT');
    } catch (err) {
        try { db.exec('ROLLBACK'); } catch (rollbackErr) { /* Originalfehler behalten */ }
        throw err;
    }

    // Migration: fehlende Stammdaten-Felder auf bereits bestehenden
    // Datenbanken nachruesten. Bestehende Datensaetze bekommen dabei einfach
    // leere Werte fuer die neuen Felder - die alte DB bleibt dadurch
    // vollstaendig nutzbar, es geht nichts verloren.
    const datasetColumns = db.prepare("PRAGMA table_info(datasets)").all().map(c => c.name);
    STAMMDATEN_FIELD_KEYS.forEach(col => {
        if (!datasetColumns.includes(col)) {
            db.exec(`ALTER TABLE datasets ADD COLUMN ${col} TEXT DEFAULT ''`);
        }
    });

    // Archiv (seit 4.4.0): nur ein Kennzeichen, der Datensatz bleibt an Ort und Stelle.
    if (!datasetColumns.includes('archived')) {
        db.exec('ALTER TABLE datasets ADD COLUMN archived INTEGER NOT NULL DEFAULT 0');
    }

    // Anlegedatum (seit 4.4.0). Bestehende Datensaetze behalten NULL: Der
    // wirkliche Tag laesst sich nicht mehr feststellen.
    if (!datasetColumns.includes('created_at')) {
        db.exec('ALTER TABLE datasets ADD COLUMN created_at TEXT');
    }

    // Migration: bei bereits bestehenden Datenbanken (vor Einführung der
    // Reihenfolge-Funktion) fehlt die sort_order-Spalte noch - nachrüsten und
    // bestehende Einträge anhand ihrer bisherigen ID-Reihenfolge nummerieren.
    const entryColumns = db.prepare("PRAGMA table_info(entries)").all().map(c => c.name);
    if (!entryColumns.includes('sort_order')) {
        db.exec('ALTER TABLE entries ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0');
        const existingEntries = db.prepare('SELECT id FROM entries ORDER BY id ASC').all();
        const updateOrder = db.prepare('UPDATE entries SET sort_order = ? WHERE id = ?');
        const migrateTxn = db.transaction(() => {
            existingEntries.forEach((row, index) => updateOrder.run(index, row.id));
        });
        migrateTxn();
    }

    // Migration: bei bereits bestehenden Datenbanken (vor Einführung der
    // Konflikt-Erkennung) fehlt die updated_at-Spalte noch - nachrüsten. Bereits
    // vorhandene Einträge bekommen KEINEN Zeitstempel (NULL) - das ist bewusst so,
    // die Konflikt-Prüfung behandelt NULL korrekt (via "IS" statt "=").
    if (!entryColumns.includes('updated_at')) {
        db.exec('ALTER TABLE entries ADD COLUMN updated_at TEXT');
    }

    // Migration: Sollzeit (geplante Zeit in Minuten je Arbeitsschritt) - wird
    // seit 3.26.0 ueber den TXT-Import gesetzt und neben der Zeiterfassung
    // angezeigt. Bestehende Arbeitsschritte bekommen 0 (= "keine Vorgabe").
    if (!entryColumns.includes('target_minutes')) {
        db.exec('ALTER TABLE entries ADD COLUMN target_minutes INTEGER NOT NULL DEFAULT 0');
    }

    // Migration: Master/Slave-Rolle eines Arbeitsschritts ('master'/'slave'/NULL).
    // Gruppierung erfolgt positionsbasiert ueber sort_order (alle Eintraege nach
    // einem Master gehoeren zu dessen Gruppe, bis der naechste Master beginnt),
    // nicht ueber eine Parent-Spalte. Bestehende Eintraege bekommen NULL (=
    // ganz normaler Arbeitsschritt, wie bisher).
    if (!entryColumns.includes('role')) {
        db.exec("ALTER TABLE entries ADD COLUMN role TEXT DEFAULT NULL");
    }

    // Migration: Kennzeichen "Protokoll" je Arbeitsschritt, unabhaengig von Master/Slave
    if (!entryColumns.includes('protocol')) {
        db.exec('ALTER TABLE entries ADD COLUMN protocol INTEGER NOT NULL DEFAULT 0');
    }

    // Migration: zusaetzliches mehrzeiliges Textfeld je Arbeitsschritt (seit
    // 4.4.0, sichtbar nur wenn in den Einstellungen aktiviert).
    if (!entryColumns.includes('extra_text')) {
        db.exec("ALTER TABLE entries ADD COLUMN extra_text TEXT NOT NULL DEFAULT ''");
    }

    // Migration: Messwerte je Arbeitsschritt (seit 4.4.0) als JSON, siehe
    // normalizeMeasurements. Die Vorgaben kommen nur aus Vorlagen.
    if (!entryColumns.includes('measurements')) {
        db.exec("ALTER TABLE entries ADD COLUMN measurements TEXT NOT NULL DEFAULT ''");
    }

    // Migration: Name der Vorlage, aus der der Schritt stammt (seit 4.4.0).
    // feld6 reicht dafuer nicht, es laesst sich von Hand aendern.
    if (!entryColumns.includes('template_name')) {
        db.exec("ALTER TABLE entries ADD COLUMN template_name TEXT NOT NULL DEFAULT ''");
    }

    // Migration: is_manual kennzeichnet Arbeitsschritte, die ueber addEntry()
    // von Hand angelegt wurden (Neuanlage, "hier einfuegen", "Kopie einfuegen"
    // - z.B. Nacharbeiten), im Unterschied zu Arbeitsschritten
    // aus dem TXT-Import (importEntries()). Grundlage fuer den Zeiterfassungs-
    // Modus "nur neue Arbeitsschritte" im Admin Bereich. Bestehende Eintraege
    // bekommen 0 (= aus dem Import bzw. vor Einfuehrung dieser Unterscheidung).
    if (!entryColumns.includes('is_manual')) {
        db.exec('ALTER TABLE entries ADD COLUMN is_manual INTEGER NOT NULL DEFAULT 0');
    }

    // Migration: bei bereits bestehenden Datenbanken (vor Erweiterung des
    // Änderungsverlaufs auf Titel/Text) fehlen die neuen Spalten in
    // status_history noch - nachrüsten. Bestehende Zeilen (reine
    // Statusänderungen) bekommen automatisch field_name='Status' (Standardwert).
    const statusHistoryColumns = db.prepare("PRAGMA table_info(status_history)").all().map(c => c.name);
    if (!statusHistoryColumns.includes('field_name')) {
        db.exec("ALTER TABLE status_history ADD COLUMN field_name TEXT NOT NULL DEFAULT 'Status'");
    }
    if (!statusHistoryColumns.includes('old_value')) {
        db.exec('ALTER TABLE status_history ADD COLUMN old_value TEXT');
    }
    if (!statusHistoryColumns.includes('new_value')) {
        db.exec('ALTER TABLE status_history ADD COLUMN new_value TEXT');
    }
    if (!statusHistoryColumns.includes('entry_role')) {
        db.exec('ALTER TABLE status_history ADD COLUMN entry_role TEXT DEFAULT NULL');
        // Fuer historische Zeilen ist die damalige Rolle nicht mehr rekonstruierbar.
        // Der aktuelle Stand ist die bestmoegliche einmalige Ausgangsbefuellung;
        // alle kuenftigen Eintraege speichern die Rolle unveraenderlich mit.
        db.exec(`
            UPDATE status_history
            SET entry_role = (SELECT e.role FROM entries e WHERE e.id = status_history.entry_id)
        `);
    }
    // Migration: "Im Master Status Verlauf anzeigen" - wird beim Protokollieren
    // eines Statuswechsels aus dem Flag des Ziel-Status (status_options.
    // show_in_master_history) festgeschrieben. Wie entry_role unveraenderlich,
    // damit spaetere Umbenennungen oder Flag-Aenderungen den Verlauf nicht
    // rueckwirkend veraendern. Alt-Zeilen bleiben bewusst 0.
    if (!statusHistoryColumns.includes('show_in_master')) {
        db.exec('ALTER TABLE status_history ADD COLUMN show_in_master INTEGER NOT NULL DEFAULT 0');
    }
    // Migration (3.44.0): Summe der erfassten Slave-Zeiten (alle Nutzer, alle
    // Abrechnungszeitraeume) im Moment der automatischen Master-Meldung, siehe
    // reconcileMasterGroups(). NULL = kein automatischer Master-Eintrag bzw.
    // Eintrag aus der Zeit vor 3.44.0.
    if (!statusHistoryColumns.includes('slave_minutes')) {
        db.exec('ALTER TABLE status_history ADD COLUMN slave_minutes INTEGER DEFAULT NULL');
    }
    // Einzelbuchungen: jede bisherige Summe ohne Einzelbuchung wird einmalig
    // als eine Buchung (source 'legacy') uebernommen. Ein einziges
    // INSERT ... SELECT, damit gleichzeitig startende Clients keine Duplikate
    // erzeugen. Spaeter von aelteren Versionen angelegte Summen gleicht
    // syncTimeBookingGroup() beim Lesen nach.
    db.exec(`
        INSERT INTO time_bookings (entry_id, username, period_id, minutes, work_at, created_at, updated_at, source)
        SELECT te.entry_id, te.username, te.period_id, te.minutes, te.updated_at, te.updated_at, te.updated_at, 'legacy'
        FROM time_entries te
        WHERE NOT EXISTS (
            SELECT 1 FROM time_bookings tb
            WHERE tb.entry_id IS te.entry_id AND tb.username = te.username AND tb.period_id = te.period_id
        )
    `);

    // Migration: bei Datenbanken, die stammdaten_field_settings bereits VOR
    // Einfuehrung der umbenennbaren Feldnamen kennen (v3.2.0/3.2.1), fehlt die
    // custom_label-Spalte noch - nachruesten. NULL bedeutet "Standardname
    // verwenden" (siehe STAMMDATEN_FIELD_LABELS im Frontend).
    const stammdatenFieldSettingsColumns = db.prepare("PRAGMA table_info(stammdaten_field_settings)").all().map(c => c.name);
    if (!stammdatenFieldSettingsColumns.includes('custom_label')) {
        db.exec('ALTER TABLE stammdaten_field_settings ADD COLUMN custom_label TEXT');
    }

    // Migration (seit 3.47.0): Pflichtfeld pro Feld einstellbar. Beim
    // Nachruesten der Spalte die bisher fest verdrahteten Pflichtfelder
    // uebernehmen, damit sich fuer bestehende Datenbanken nichts aendert.
    // Spalte und Standardwerte in EINER Transaktion: bricht es dazwischen ab,
    // fehlt die Spalte noch und der naechste Start holt beides nach.
    if (!stammdatenFieldSettingsColumns.includes('required')) {
        db.transaction(() => {
            db.exec('ALTER TABLE stammdaten_field_settings ADD COLUMN required INTEGER NOT NULL DEFAULT 0');
            const markRequired = db.prepare('UPDATE stammdaten_field_settings SET required = 1 WHERE field_key = ?');
            Object.entries(DEFAULT_FIELD_REQUIRED).forEach(([key, required]) => {
                if (required) markRequired.run(key);
            });
        }).immediate();
    }

    // Migration: Spalten-Auswahl fuer "Alle Datensaetze". Bestehende
    // Datenbanken behalten die bisher festen Spalten (Feld 1, 3, 4, 7).
    if (!stammdatenFieldSettingsColumns.includes('show_in_overview')) {
        db.transaction(() => {
            db.exec('ALTER TABLE stammdaten_field_settings ADD COLUMN show_in_overview INTEGER NOT NULL DEFAULT 0');
            const markShown = db.prepare('UPDATE stammdaten_field_settings SET show_in_overview = 1 WHERE field_key = ?');
            Object.entries(DEFAULT_FIELD_SHOW_IN_OVERVIEW).forEach(([key, shown]) => {
                if (shown) markShown.run(key);
            });
        }).immediate();
    }

    // Migration: bei bereits bestehenden Datenbanken (vor Einfuehrung der
    // Fortschritts-Anzeige "Erledigt" in der Uebersicht "Alle Datensaetze")
    // fehlen die beiden Flag-Spalten noch - nachruesten.
    const statusOptionColumns = db.prepare("PRAGMA table_info(status_options)").all().map(c => c.name);
    if (!statusOptionColumns.includes('counts_as_done')) {
        db.exec('ALTER TABLE status_options ADD COLUMN counts_as_done INTEGER NOT NULL DEFAULT 0');
        // Sinnvolle Startbelegung EINMALIG beim Nachruesten: ein bereits
        // vorhandener Status namens "Erledigt" wird direkt als erledigt-wertend
        // markiert, damit die neue Anzeige sofort etwas Brauchbares zeigt, statt
        // ueberall 0/x. Alle anderen Status bleiben unmarkiert und koennen im
        // Admin Bereich frei gesetzt werden.
        db.prepare("UPDATE status_options SET counts_as_done = 1 WHERE LOWER(name) = 'erledigt'").run();
    }
    if (!statusOptionColumns.includes('ignore_in_progress')) {
        db.exec('ALTER TABLE status_options ADD COLUMN ignore_in_progress INTEGER NOT NULL DEFAULT 0');
    }

    // Migration: Master/Slave-Feature - der EINE Status, auf den ein Master
    // automatisch springt, sobald alle seine Slaves "counts_as_done" sind.
    // Bewusst getrennt von counts_as_done (das darf mehrere Status betreffen,
    // z.B. "Erledigt" UND "Storniert") - hier darf immer nur genau ein Status
    // gleichzeitig gesetzt sein, erzwungen in setMasterDoneStatus().
    if (!statusOptionColumns.includes('master_done_status')) {
        db.exec('ALTER TABLE status_options ADD COLUMN master_done_status INTEGER NOT NULL DEFAULT 0');
    }

    // Migration: "Im Master Status Verlauf anzeigen" - wechselt ein (beliebiger)
    // Arbeitsschritt in einen Status mit diesem Flag, erscheint der Wechsel im
    // Reiter "Master Status Verlauf". Beliebig viele Status duerfen gesetzt
    // sein, seit 3.41.1 auch der Master-Ziel-Status.
    if (!statusOptionColumns.includes('show_in_master_history')) {
        db.exec('ALTER TABLE status_options ADD COLUMN show_in_master_history INTEGER NOT NULL DEFAULT 0');
    }

    // Migration (3.44.8): Statusauswahl je Art des Arbeitsschrittes.
    //   visible_for_all    = 1 -> Status steht bei JEDEM Arbeitsschritt zur Auswahl
    //                             (normal, Master und Slave)
    //   visible_for_master = 1 -> zusaetzlich/ausschliesslich bei Master-Schritten
    //   visible_for_slave  = 1 -> zusaetzlich/ausschliesslich bei Slave-Schritten
    //   visible_for_normal = 1 -> bei allen Schritten ohne Rolle (weder Master
    //                             noch Slave)
    // Mindestens eines der vier Flags ist immer gesetzt (setStatusVisibility).
    // Bestehende Status starten mit "alle" = 1, damit sich nach dem Update
    // nichts an der Auswahl aendert. Status, die ein aelterer Client anlegt,
    // bekommen ueber die Spalten-Defaults ebenfalls "alle".
    if (!statusOptionColumns.includes('visible_for_all')) {
        db.exec('ALTER TABLE status_options ADD COLUMN visible_for_all INTEGER NOT NULL DEFAULT 1');
    }
    if (!statusOptionColumns.includes('visible_for_master')) {
        db.exec('ALTER TABLE status_options ADD COLUMN visible_for_master INTEGER NOT NULL DEFAULT 0');
    }
    if (!statusOptionColumns.includes('visible_for_slave')) {
        db.exec('ALTER TABLE status_options ADD COLUMN visible_for_slave INTEGER NOT NULL DEFAULT 0');
    }
    if (!statusOptionColumns.includes('visible_for_normal')) {
        db.exec('ALTER TABLE status_options ADD COLUMN visible_for_normal INTEGER NOT NULL DEFAULT 0');
    }

    // Status-Optionen nur beim allerersten Start mit den zwei Standardwerten befüllen,
    // damit ALLE Nutzer dieselbe (geteilte) Liste sehen.
    const statusCountRow = db.prepare('SELECT COUNT(*) AS count FROM status_options').get();
    if (statusCountRow.count === 0) {
        db.prepare(`
            INSERT INTO status_options (name, color, icon, sort_order, counts_as_done, ignore_in_progress) VALUES (?, ?, ?, ?, ?, ?)
        `).run('Offen', 'bg-yellow-100 text-yellow-800 border-yellow-200', 'clock', 0, 0, 0);
        db.prepare(`
            INSERT INTO status_options (name, color, icon, sort_order, counts_as_done, ignore_in_progress) VALUES (?, ?, ?, ?, ?, ?)
        `).run('Erledigt', 'bg-green-100 text-green-800 border-green-200', 'check-circle-2', 1, 1, 0);
    }

    // Stammdaten-Feld-Einstellungen (Admin Level pro Feld) nachruesten/befuellen -
    // fehlende Felder werden mit DEFAULT_FIELD_ADMIN_REQUIREMENT ergaenzt.
    // Bereits vorhandene Zeilen (von einem Admin bereits angepasst) bleiben
    // dabei unangetastet - "INSERT OR IGNORE".
    const insertFieldSetting = db.prepare(
        'INSERT OR IGNORE INTO stammdaten_field_settings (field_key, requires_admin, required, show_in_overview) VALUES (?, ?, ?, ?)'
    );
    Object.entries(DEFAULT_FIELD_ADMIN_REQUIREMENT).forEach(([key, requiresAdmin]) => {
        insertFieldSetting.run(key, requiresAdmin, 0, DEFAULT_FIELD_SHOW_IN_OVERVIEW[key] ? 1 : 0);
    });

    // Beispiel-Datensatz nur beim allerersten Start anlegen (leere DB)
    const countRow = db.prepare('SELECT COUNT(*) AS count FROM datasets').get();
    if (countRow.count === 0) {
        db.prepare(`
            INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld6, feld7, feld8, feld9, feld10)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run('123456', 'Wert 1', 'Wert 2', 'Wert 3', 'Wert 4', 'Wert 5', '', 'Wert 7', 'Wert 8', 'Wert 9', 'Wert 10');

        db.prepare(`
            INSERT INTO entries (barcode, title, text, status) VALUES (?, ?, ?, ?)
        `).run('123456', 'Beispiel-Arbeitsschritt', 'Beispieltext.', 'Erledigt');
    }

        return db;
    } catch (err) {
        try { if (db) db.close(); } catch (closeErr) { /* Originalfehler behalten */ }
        throw err;
    } finally {
        releaseSchemaInitLock(schemaLockPath);
    }
}

function getDataset(db, barcode) {
    return withRetry(() => {
        // Vor dem Datensatz lesen: so geht keine Umbenennung dazwischen verloren.
        const rename_marker = trash.renameMarker(db);
        const dataset = db.prepare('SELECT * FROM datasets WHERE barcode = ?').get(barcode);
        if (!dataset) return null;
        const entries = db.prepare(`
            SELECT e.*,
                   (SELECT COUNT(*) FROM attachments a WHERE a.entry_id = e.id) as attachment_count
            FROM entries e
            WHERE e.barcode = ?
            ORDER BY e.sort_order ASC, e.id ASC
        `).all(barcode);
        return { ...dataset, eintraege: entries, rename_marker };
    }, `getDataset(${barcode})`);
}

// Schlanke Liste fuer die Vor-/Zurueck-Navigation auf der Startseite. Im
// Gegensatz zu getAllDatasets() werden hier bewusst keine Fortschritts-,
// Aktivitaets- oder Zeitsummen berechnet.
// activeOnly: ohne archivierte Datensaetze (Vor-/Zurueck-Navigation).
function getAllBarcodes(db, { activeOnly = false } = {}) {
    return withRetry(() => {
        return db.prepare(`SELECT barcode FROM datasets${activeOnly ? ' WHERE archived = 0' : ''}`).all().map(row => row.barcode);
    }, 'getAllBarcodes');
}

// Laedt EINEN einzelnen Arbeitsschritt frisch aus der Datenbank (statt dem
// evtl. veralteten, im Speicher gehaltenen Stand) - wird beim Anklicken
// eines Arbeitsschritts in der Liste verwendet, damit man immer den
// aktuellsten Stand sieht, auch wenn ein anderer Nutzer ihn zwischenzeitlich
// geaendert hat.
function getEntryById(db, id) {
    return withRetry(() => {
        return db.prepare(`
            SELECT e.*,
                   (SELECT COUNT(*) FROM attachments a WHERE a.entry_id = e.id) as attachment_count
            FROM entries e
            WHERE e.id = ?
        `).get(id) || null;
    }, `getEntryById(${id})`);
}

// Liefert alle Datensaetze inkl. Fortschritts-Zaehlung fuer die Spalte
// "Erledigt" (z.B. 10/20) in der Uebersicht "Alle Datensaetze":
//   progress_total = Anzahl Arbeitsschritte, deren Status NICHT als "ignorieren"
//                    markiert ist (Info-Eintraege zaehlen also gar nicht mit)
//   progress_done  = davon diejenigen, deren Status als "Erledigt" markiert ist
// Beides wird ueber die Flags in status_options gesteuert (Admin Bereich).
// LEFT JOIN, weil ein Arbeitsschritt auch einen Status tragen kann, der nicht
// (mehr) in status_options steht - z.B. der Sonderstatus "NEUANLAGE" oder ein
// zwischenzeitlich geloeschter Status. Solche Eintraege zaehlen per COALESCE
// als "nicht ignoriert, nicht erledigt", also ganz normal als offener Schritt.
function getAllDatasets(db) {
    return withRetry(() => {
        const marker = getTitleMarker(db);
        return db.prepare(`
            SELECT d.barcode, d.feld1, d.feld2, d.feld3, d.feld4, d.feld5,
                   d.feld7, d.feld8, d.feld9,
                   d.feld6, d.feld10, d.archived,
                   -- datasets besitzt historisch kein eigenes created_at-Feld.
                   -- Fuer die Sortieroption "Anlegedatum" liefern wir deshalb
                   -- die SQLite-rowid als stabile Einfuegereihenfolge mit. Bei
                   -- bestehenden und neuen Daten gilt: groessere rowid = spaeter
                   -- angelegt. So bleiben Alt-Daten ohne riskante Datumsmigration
                   -- korrekt in ihrer bisherigen Anlagereihenfolge sortierbar.
                   d.rowid AS creation_order,
                   -- Alle Arbeitsschritt-Titel (fuer die optionale Suche in
                   -- "Alle Datensaetze"), durch Zeilenumbruch getrennt.
                   (SELECT GROUP_CONCAT(e6.title, char(10)) FROM entries e6
                     WHERE e6.barcode = d.barcode) AS entry_titles,
                   -- Letzte fachliche Bearbeitung des Datensatzes: neueste
                   -- Aenderung eines Arbeitsschritts (entries.updated_at), eines
                   -- protokollierten Arbeitsschritt-Ereignisses inkl. Status/
                   -- Anhang (status_history) oder der Stammdaten
                   -- (stammdaten_history). Zeiterfassungs-Buchungen zaehlen hier
                   -- bewusst nicht als Bearbeitung des Datensatzes.
                   MAX(
                       COALESCE((SELECT MAX(e4.updated_at)
                                   FROM entries e4
                                  WHERE e4.barcode = d.barcode), ''),
                       COALESCE((SELECT MAX(sh.changed_at)
                                   FROM status_history sh
                                   JOIN entries e5 ON e5.id = sh.entry_id
                                  WHERE e5.barcode = d.barcode), ''),
                       COALESCE((SELECT MAX(sth.changed_at)
                                   FROM stammdaten_history sth
                                  WHERE sth.barcode = d.barcode), '')
                   ) AS last_modified_at,
                   (SELECT COUNT(*) FROM entries e
                      LEFT JOIN status_options so ON so.name = e.status
                     WHERE e.barcode = d.barcode
                       AND COALESCE(so.ignore_in_progress, 0) = 0) AS progress_total,
                   (SELECT COUNT(*) FROM entries e
                      LEFT JOIN status_options so ON so.name = e.status
                     WHERE e.barcode = d.barcode
                       AND COALESCE(so.ignore_in_progress, 0) = 0
                       AND COALESCE(so.counts_as_done, 0) = 1) AS progress_done,
                   -- Stichwort-Markierung in der Uebersicht "Alle Datensaetze": ein
                   -- Arbeitsschritt-Titel enthaelt das eingestellte WORT
                   -- (getTitleMarker, Wortgrenzen siehe word_match() weiter
                   -- oben - bei "Test" loest "Testlauf" NICHT aus) UND sein Status gilt NICHT als erledigt. Bewusst ueber
                   -- das Flag counts_as_done statt eines festen Status-Namens
                   -- "Erledigt" - das ist dieselbe Logik wie bei der
                   -- Fortschritts-Spalte und bleibt auch dann korrekt, wenn ein
                   -- Status umbenannt oder ein zweiter "erledigt"-artiger
                   -- Status angelegt wird.
                   EXISTS (
                      SELECT 1 FROM entries e
                      LEFT JOIN status_options so ON so.name = e.status
                      WHERE e.barcode = d.barcode
                        AND word_match(e.title, @markerWord) = 1
                        AND COALESCE(so.counts_as_done, 0) = 0
                   ) AS has_marked_step,
                   -- Gesamtzeit aller Nutzer je Barcode (Zeiterfassung, Beta).
                   -- Bewusst UEBER ALLE Abrechnungszeitraeume summiert - die
                   -- Frage "wie viel Zeit hat dieser Auftrag insgesamt
                   -- gekostet" soll nicht davon abhaengen, ob zwischendurch
                   -- ein Zeitraum abgeschlossen wurde.
                   -- COALESCE auf barcode_snapshot: so zaehlen auch Zeiten
                   -- weiter mit, deren Arbeitsschritt spaeter geloescht wurde.
                   -- Wird nur angezeigt, wenn Zeiterfassung aktiv UND Admin
                   -- Level aktiv ist (siehe Frontend) - die Spalte selbst
                   -- mitzuliefern ist unkritisch, da sie keine Zuordnung zu
                   -- einzelnen Nutzern enthaelt, sondern nur eine Summe.
                   (SELECT COALESCE(SUM(te.minutes), 0)
                      FROM time_entries te
                      LEFT JOIN entries e2 ON e2.id = te.entry_id
                     WHERE COALESCE(e2.barcode, te.barcode_snapshot) = d.barcode
                   ) AS total_minutes,
                   -- Sollzeit: Summe der geplanten Zeiten (target_minutes) aller
                   -- Arbeitsschritte dieses Barcodes - unabhaengig von der
                   -- Zeiterfassung/Abrechnungszeitraeumen, da es sich um eine
                   -- feste Eigenschaft der Arbeitsschritte selbst handelt
                   -- (siehe TXT-Import). Nur ueber entries direkt, kein
                   -- Snapshot-Mechanismus noetig - geloeschte Arbeitsschritte
                   -- zaehlen hier bewusst NICHT mehr mit (anders als bei der
                   -- Ist-Zeit), da eine Vorgabe fuer einen nicht mehr
                   -- existierenden Arbeitsschritt keinen Sinn mehr ergibt.
                   (SELECT COALESCE(SUM(e3.target_minutes), 0)
                      FROM entries e3 WHERE e3.barcode = d.barcode
                   ) AS target_minutes_total
            FROM datasets d
            -- Standard-Reihenfolge fuer Aufrufer ohne eigene Sortierung:
            -- neu angelegte Datensaetze zuerst. Das Frontend kann die geladene
            -- Liste anschliessend clientseitig nach Barcode, Anlegereihenfolge
            -- oder letzter Bearbeitung umsortieren.
            ORDER BY d.rowid DESC
        `).all({ markerWord: marker.enabled ? marker.word : '' });
    }, 'getAllDatasets');
}

function upsertStammdatenNow(db, { barcode, feld1, feld2, feld3, feld4, feld5, feld7, feld8, feld9, feld6, feld10 }) {
    db.prepare(`
        INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld7, feld8, feld9, feld6, feld10, created_at)
        VALUES (@barcode, @feld1, @feld2, @feld3, @feld4, @feld5, @feld7, @feld8, @feld9, @feld6, @feld10, @createdAt)
        ON CONFLICT(barcode) DO UPDATE SET
            feld1 = excluded.feld1,
            feld2 = excluded.feld2,
            feld3 = excluded.feld3,
            feld4 = excluded.feld4,
            feld5 = excluded.feld5,
            feld7 = excluded.feld7,
            feld8 = excluded.feld8,
            feld9 = excluded.feld9,
            feld6 = excluded.feld6,
            feld10 = excluded.feld10
    `).run({
        barcode,
        createdAt: new Date().toISOString(), // bleibt beim Aktualisieren unberuehrt
        feld1: feld1 || '', feld2: feld2 || '', feld3: feld3 || '', feld4: feld4 || '',
        feld5: feld5 || '', feld7: feld7 || '',
        feld8: feld8 || '', feld9: feld9 || '',
        feld6: feld6 || '', feld10: feld10 || ''
    });
}

function upsertStammdaten(db, data) {
    return withRetry(() => upsertStammdatenNow(db, data), `upsertStammdaten(${data && data.barcode})`);
}

// Speichert Stammdaten feldweise gegen den Stand, den der Nutzer geladen hat
// (baseline): Nur tatsaechlich geaenderte Felder werden geschrieben, Felder,
// die ein anderer Nutzer zwischenzeitlich geaendert hat und die dieser Nutzer
// nicht angefasst hat, bleiben erhalten. Haben beide DASSELBE Feld
// unterschiedlich geaendert, wird abgebrochen statt still zu ueberschreiben.
// Liefert die zusammengefuehrten Werte zurueck.
function upsertStammdatenMerge(db, { barcode, baseline, fields, labels }) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            const current = db.prepare('SELECT * FROM datasets WHERE barcode = ?').get(barcode);
            if (!current) {
                upsertStammdatenNow(db, { ...fields, barcode });
                return STAMMDATEN_FIELD_KEYS.reduce((acc, k) => { acc[k] = fields[k] || ''; return acc; }, {});
            }
            const merged = {};
            const conflicts = [];
            for (const key of STAMMDATEN_FIELD_KEYS) {
                const base = String((baseline && baseline[key]) ?? '');
                const mine = String(fields[key] ?? '');
                const theirs = String(current[key] ?? '');
                if (mine === base) {
                    merged[key] = theirs;           // nicht geaendert -> aktuellen DB-Stand behalten
                } else if (theirs !== base && theirs !== mine) {
                    conflicts.push((labels && labels[key]) || key);
                } else {
                    merged[key] = mine;             // vom Nutzer geaendert, kein Konflikt
                }
            }
            if (conflicts.length) {
                const conflictError = new Error(`Die Stammdaten wurden zwischenzeitlich von einem anderen Nutzer geändert (${conflicts.join(', ')}). Bitte den Datensatz neu laden und die Änderung erneut vornehmen.`);
                // Hinweis fuer den Nutzer, keine technische Stoerung: safeDbCall
                // reicht die Meldung dann ohne "Datenbankfehler:" durch.
                conflictError.isUserError = true;
                throw conflictError;
            }
            upsertStammdatenNow(db, { ...merged, barcode });
            return merged;
        });
        return txn.immediate();
    }, `upsertStammdatenMerge(${barcode})`);
}

// Legt den Datensatz in den Papierkorb (entries usw. werden per ON DELETE
// CASCADE mitgeloescht, stecken aber im Paket).
function deleteDataset(db, barcode, deletedBy) {
    return withRetry(() => {
        const txn = db.transaction(() => ({ trashId: trash.moveDataset(db, barcode, deletedBy) }));
        return txn.immediate();
    }, `deleteDataset(${barcode})`);
}

// Verschiebt Datensaetze ins Archiv bzw. holt sie zurueck (Fenster "Alle
// Datensaetze"). Liefert die Kennungen, die sich wirklich geaendert haben -
// inzwischen geloeschte oder schon umgestellte werden uebersprungen.
function setDatasetsArchived(db, barcodes, archived, changedBy) {
    return withRetry(() => {
        const target = archived ? 1 : 0;
        const names = [...new Set((Array.isArray(barcodes) ? barcodes : []).map(b => String(b || '')).filter(Boolean))];
        if (!names.length) throw userError('Es ist kein Datensatz ausgewählt.');
        const txn = db.transaction(() => {
            const update = db.prepare('UPDATE datasets SET archived = ? WHERE barcode = ? AND archived <> ?');
            const history = db.prepare(`
                INSERT INTO stammdaten_history (barcode, field_name, old_value, new_value, changed_at, initials)
                VALUES (?, 'Archiv', ?, ?, ?, ?)
            `);
            const now = new Date().toISOString();
            const changed = names.filter(name => update.run(target, name, target).changes > 0);
            changed.forEach(name => history.run(name, target ? 'Aktiv' : 'Archiviert', target ? 'Archiviert' : 'Aktiv', now, changedBy || ''));
            return changed;
        });
        return txn.immediate();
    }, 'setDatasetsArchived');
}

function normalizeEntryRole(role) {
    if (role === null || role === undefined || role === '') return null;
    if (role === 'master' || role === 'slave') return role;
    throw new Error('Ungueltige Master/Slave-Rolle. Erlaubt sind nur master, slave oder leer.');
}

// Bewertet Master/Slave-Gruppen ausschliesslich anhand des aktuellen DB-Stands.
// Der Aufrufer fuehrt diese Funktion immer innerhalb derselben Transaktion aus wie
// die ausloesende Aenderung. Dadurch koennen zwei PCs nicht jeweils mit einem
// veralteten Renderer-Stand entscheiden, dass der andere Slave noch offen sei.
function reconcileMasterGroups(db, barcodes) {
    const doneStatus = db.prepare(`
        SELECT name FROM status_options
        WHERE master_done_status = 1
        ORDER BY id ASC
        LIMIT 1
    `).get();
    if (!doneStatus) return [];

    let barcodeList;
    if (barcodes === undefined || barcodes === null) {
        barcodeList = db.prepare("SELECT DISTINCT barcode FROM entries WHERE role IN ('master', 'slave')").all().map(r => r.barcode);
    } else {
        barcodeList = [...new Set((Array.isArray(barcodes) ? barcodes : [barcodes]).filter(Boolean))];
    }

    const loadEntries = db.prepare(`
        SELECT e.*, COALESCE(so.counts_as_done, 0) AS counts_as_done
        FROM entries e
        LEFT JOIN status_options so ON so.name = e.status
        WHERE e.barcode = ?
        ORDER BY e.sort_order ASC, e.id ASC
    `);
    const updateMaster = db.prepare('UPDATE entries SET status = ?, updated_at = ? WHERE id = ?');
    const addAutomaticHistory = db.prepare(`
        INSERT INTO status_history (entry_id, field_name, old_value, new_value, status, changed_at, initials, entry_role, slave_minutes)
        VALUES (?, 'Status', ?, ?, ?, ?, '', 'master', ?)
    `);
    // Gesamtzeit der Slaves (alle Nutzer, alle Abrechnungszeitraeume) im
    // Moment der automatischen Meldung - wird als Stand zu diesem Zeitpunkt
    // mitgespeichert. Angezeigt wird der LIVE berechnete Wert
    // (attachMasterHistoryMinutes), da Zeiten oft erst nach der Meldung
    // erfasst werden.
    const sumSlaveMinutes = (slaveIds) => {
        const placeholders = slaveIds.map(() => '?').join(',');
        const row = db.prepare(`SELECT COALESCE(SUM(minutes), 0) AS total FROM time_entries WHERE entry_id IN (${placeholders})`).get(...slaveIds);
        return Number(row.total) || 0;
    };
    const completed = [];

    for (const barcode of barcodeList) {
        const entries = loadEntries.all(barcode);
        for (let masterIdx = 0; masterIdx < entries.length; masterIdx++) {
            const master = entries[masterIdx];
            if (master.role !== 'master' || master.status === doneStatus.name) continue;

            const slaves = [];
            for (let i = masterIdx + 1; i < entries.length; i++) {
                if (entries[i].role === 'master') break;
                if (entries[i].role === 'slave') slaves.push(entries[i]);
            }
            if (slaves.length === 0 || !slaves.every(slave => slave.counts_as_done === 1)) continue;

            const changedAt = new Date().toISOString();
            updateMaster.run(doneStatus.name, changedAt, master.id);
            addAutomaticHistory.run(master.id, master.status, doneStatus.name, doneStatus.name, changedAt, sumSlaveMinutes(slaves.map(s => s.id)));
            completed.push({ ...master, status: doneStatus.name, updated_at: changedAt });
        }
    }

    return completed;
}

// Fenster "Master Status" (seit 3.45.0, nur Admin Level), ueber ALLE Barcodes
// dieselbe Auswahl wie der Reiter "Master Status Verlauf":
//   - MASTER-Arbeitsschritte im Master-Ziel-Status (master_done_status), egal
//     ob automatisch (reconcileMasterGroups, alle Slaves erledigt) oder von
//     Hand dorthin gesetzt; Slaves/normale Schritte in diesem Status nicht,
//   - Arbeitsschritte jeder Rolle, deren aktueller Status das Flag "Im Master
//     Status Verlauf anzeigen" (show_in_master_history) traegt.
// Dazu der letzte Verlaufseintrag, der in genau diesen Status gewechselt hat:
// set_by leer = automatisch. Neueste zuerst; Schritte ohne passenden
// Verlaufseintrag (z.B. Import) stehen am Ende.
function getMasterStatusEntries(db) {
    return withRetry(() => {
        const target = db.prepare(`
            SELECT name FROM status_options
            WHERE master_done_status = 1
            ORDER BY id ASC
            LIMIT 1
        `).get();
        const historyStatusNames = db.prepare(`
            SELECT name FROM status_options
            WHERE show_in_master_history = 1
            ORDER BY sort_order ASC, id ASC
        `).all().map(r => r.name);
        const statusName = target ? target.name : null;
        if (!statusName && historyStatusNames.length === 0) {
            return { statusName: null, historyStatusNames: [], entries: [] };
        }
        const entries = db.prepare(`
            SELECT e.*,
                   (SELECT COUNT(*) FROM attachments a WHERE a.entry_id = e.id) AS attachment_count,
                   d.feld4, d.feld3, d.feld9,
                   sh.changed_at AS set_at,
                   sh.initials AS set_by
            FROM entries e
            LEFT JOIN datasets d ON d.barcode = e.barcode
            LEFT JOIN status_history sh ON sh.id = (
                SELECT MAX(h.id) FROM status_history h
                WHERE h.entry_id = e.id AND h.field_name = 'Status' AND h.new_value = e.status
            )
            WHERE COALESCE(d.archived, 0) = 0
              AND ((e.role = 'master' AND e.status = ?)
               OR e.status IN (SELECT name FROM status_options WHERE show_in_master_history = 1))
            ORDER BY (sh.changed_at IS NULL) ASC, sh.changed_at DESC, e.barcode ASC, e.sort_order ASC, e.id ASC
        `).all(statusName);

        // Zeiten wie im Master Status Verlauf (LIVE, alle Nutzer, alle
        // Abrechnungszeitraeume): total_minutes = Zeit des Arbeitsschritts,
        // slave_minutes = Summe seiner Slaves (nur Master mit Slaves, sonst
        // NULL). Der Aufruf ist ohnehin nur mit Admin Level erlaubt.
        const sumFor = (ids) => {
            const result = new Map();
            for (let i = 0; i < ids.length; i += 500) {
                const chunk = ids.slice(i, i + 500);
                if (chunk.length === 0) continue;
                db.prepare(`SELECT entry_id, COALESCE(SUM(minutes), 0) AS total FROM time_entries
                            WHERE entry_id IN (${chunk.map(() => '?').join(',')}) GROUP BY entry_id`)
                    .all(...chunk).forEach(r => result.set(r.entry_id, Number(r.total) || 0));
            }
            return result;
        };
        const totals = sumFor(entries.map(e => e.id));
        // Slaves eines Masters = Slave-Schritte nach ihm bis zum naechsten
        // Master - gleiche Regel wie reconcileMasterGroups.
        const slavesByMaster = new Map();
        const orderStmt = db.prepare('SELECT id, role FROM entries WHERE barcode = ? ORDER BY sort_order, id');
        [...new Set(entries.filter(e => e.role === 'master').map(e => e.barcode))].forEach(barcode => {
            let currentMaster = null;
            orderStmt.all(barcode).forEach(row => {
                if (row.role === 'master') {
                    currentMaster = row.id;
                    slavesByMaster.set(row.id, []);
                } else if (row.role === 'slave' && currentMaster !== null) {
                    slavesByMaster.get(currentMaster).push(row.id);
                }
            });
        });
        const slaveTotals = sumFor([...slavesByMaster.values()].flat());
        entries.forEach(e => {
            e.total_minutes = totals.get(e.id) || 0;
            const slaves = e.role === 'master' ? (slavesByMaster.get(e.id) || []) : [];
            e.slave_count = slaves.length;
            e.slave_minutes = slaves.length > 0
                ? slaves.reduce((sum, id) => sum + (slaveTotals.get(id) || 0), 0)
                : null;
        });
        return { statusName, historyStatusNames, entries };
    }, 'getMasterStatusEntries');
}

// Bis zu sechs Messwerte: [{ name, unit, min, max, value }], Zahlen als Text mit
// Komma. '' = keine.
const MAX_MEASUREMENTS = 6;
const MEASUREMENT_NUMBER = /^-?\d+(,\d+)?$/;

function parseMeasurements(input) {
    if (Array.isArray(input)) return input;
    try {
        const list = JSON.parse(input || '[]');
        return Array.isArray(list) ? list : [];
    } catch (err) {
        return [];
    }
}

function normalizeMeasurements(input) {
    const list = parseMeasurements(input).map(raw => {
        const text = key => String((raw && raw[key]) ?? '').trim();
        const number = key => text(key).replace('.', ',');
        return { name: text('name'), unit: text('unit').slice(0, 15), min: number('min'), max: number('max'), value: number('value') };
    }).filter(m => Object.values(m).some(Boolean));
    if (list.length > MAX_MEASUREMENTS) throw userError(`Höchstens ${MAX_MEASUREMENTS} Messwerte je Arbeitsschritt.`);
    for (const m of list) {
        if (!m.name) throw userError('Jeder Messwert braucht eine Bezeichnung.');
        for (const key of ['min', 'max', 'value']) {
            if (m[key] && !MEASUREMENT_NUMBER.test(m[key])) throw userError(`Messwert „${m.name}“: „${m[key]}“ ist keine Zahl.`);
        }
    }
    return list.length ? JSON.stringify(list) : '';
}

function addEntry(db, { barcode, title, text, extra_text, measurements, status, role, protocol, afterEntryId }) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            if (!db.prepare('SELECT 1 FROM datasets WHERE barcode = ?').get(barcode)) {
                throw userError('Dieser Datensatz wurde inzwischen gelöscht oder umbenannt. Bitte neu laden.');
            }
            let nextOrder;
            if (afterEntryId !== null && afterEntryId !== undefined) {
                const targetId = Number(afterEntryId);
                if (!Number.isInteger(targetId)) throw new Error('Ungueltiger Ziel-Arbeitsschritt.');

                // Vor dem positionsgenauen Einfuegen einmal stabil durchnummerieren.
                // So bleiben auch aeltere Datensaetze mit doppelten sort_order-Werten
                // eindeutig, ohne das allgemeine (Admin-)Umsortieren freizugeben.
                const orderedRows = db.prepare(`
                    SELECT id FROM entries WHERE barcode = ? ORDER BY sort_order ASC, id ASC
                `).all(barcode);
                const targetIndex = orderedRows.findIndex(row => Number(row.id) === targetId);
                if (targetIndex === -1) {
                    throw userError('Der Ziel-Arbeitsschritt wurde nicht gefunden oder gehoert zu einem anderen Datensatz. Bitte neu laden.');
                }
                const normalizeOrder = db.prepare('UPDATE entries SET sort_order = ? WHERE id = ?');
                orderedRows.forEach((row, index) => normalizeOrder.run(index, row.id));

                nextOrder = targetIndex + 1;
                db.prepare('UPDATE entries SET sort_order = sort_order + 1 WHERE barcode = ? AND sort_order >= ?')
                    .run(barcode, nextOrder);
            } else {
                const maxRow = db.prepare('SELECT MAX(sort_order) AS maxOrder FROM entries WHERE barcode = ?').get(barcode);
                nextOrder = (maxRow.maxOrder === null ? -1 : maxRow.maxOrder) + 1;
            }

            const now = new Date().toISOString();
            const result = db.prepare(`
                INSERT INTO entries (barcode, title, text, status, sort_order, updated_at, role, is_manual, extra_text, measurements, protocol) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
            `).run(barcode, title || '', text || '', status || 'Offen', nextOrder, now, normalizeEntryRole(role), extra_text || '', normalizeMeasurements(measurements), protocol ? 1 : 0);
            // WICHTIG: den kompletten, frisch angelegten Datensatz zurueckgeben (inkl.
            // updated_at) - sonst kennt der Aufrufer den echten Zeitstempel nicht und
            // die Konflikt-Pruefung beim naechsten Speichern schlaegt faelschlich an.
            return db.prepare('SELECT * FROM entries WHERE id = ?').get(result.lastInsertRowid);
        });
        return txn.immediate();
    }, `addEntry(${barcode})`);
}

// Aktualisiert einen Arbeitsschritt MIT Konflikt-Erkennung (optimistisches Locking):
// expectedUpdatedAt muss dem Zeitstempel entsprechen, den der Nutzer beim Öffnen
// des Arbeitsschritts gesehen hat. Hat ein anderer Nutzer in der Zwischenzeit
// gespeichert, stimmt der Zeitstempel nicht mehr überein - die UPDATE-Anweisung
// betrifft dann 0 Zeilen, und wir melden den Konflikt statt still zu überschreiben.
// extra_text weglassen (aeltere Aufrufe, Statuswechsel) laesst das Zusatzfeld stehen.
function updateEntry(db, { id, title, text, extra_text, measurements, status, role, protocol, expectedUpdatedAt }) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            const previous = db.prepare('SELECT role FROM entries WHERE id = ?').get(id);
            const newUpdatedAt = new Date().toISOString();
            const result = db.prepare(`
                UPDATE entries SET title = ?, text = ?, extra_text = COALESCE(?, extra_text), measurements = COALESCE(?, measurements), status = ?, role = ?, protocol = COALESCE(?, protocol), updated_at = ?
                WHERE id = ? AND updated_at IS ?
            `).run(title || '', text || '', extra_text === undefined || extra_text === null ? null : String(extra_text),
                measurements === undefined || measurements === null ? null : normalizeMeasurements(measurements),
                status || 'Offen', normalizeEntryRole(role),
                protocol === undefined || protocol === null ? null : (protocol ? 1 : 0), newUpdatedAt, id, expectedUpdatedAt ?? null);

            if (result.changes === 0) {
                const current = db.prepare('SELECT * FROM entries WHERE id = ?').get(id);
                if (!current) return { conflict: true, deleted: true };
                return { conflict: true, current };
            }

            const updated = db.prepare('SELECT * FROM entries WHERE id = ?').get(id);
            const groupStructureChanged = (previous && previous.role || null) !== (updated.role || null);
            const autoCompletedMasters = (updated.role === 'slave' || groupStructureChanged)
                ? reconcileMasterGroups(db, updated.barcode)
                : [];
            return { conflict: false, entry: updated, autoCompletedMasters };
        });
        return txn.immediate();
    }, `updateEntry(${id})`);
}

function getStatusHistory(db, entryId) {
    return withRetry(() => {
        return db.prepare(`
            SELECT * FROM status_history WHERE entry_id = ? ORDER BY id DESC
        `).all(entryId);
    }, `getStatusHistory(${entryId})`);
}

// Liefert die zuletzt protokollierte Aenderung UEBER ALLE Arbeitsschritte
// eines Barcodes hinweg (Status/Titel/Text/Anhaenge) - fuer die "Zuletzt
// geaendert"-Anzeige oberhalb der Arbeitsschritt-Liste auf der Startseite.
// hideMaster/hideMasterStatus: siehe getGlobalActivity.
function getLatestActivityForBarcode(db, barcode, { hideMaster = false, hideMasterStatus = false } = {}) {
    return withRetry(() => {
        return db.prepare(`
            SELECT sh.*, e.title AS entry_title
            FROM status_history sh
            JOIN entries e ON e.id = sh.entry_id
            WHERE e.barcode = ? AND NOT (? = 1 AND e.role IS 'master')
                AND NOT (? = 1 AND sh.field_name = 'Status' AND (e.role IS 'master' OR sh.entry_role IS 'master'))
            ORDER BY sh.id DESC
            LIMIT 1
        `).get(barcode, hideMaster ? 1 : 0, hideMasterStatus ? 1 : 0) || null;
    }, `getLatestActivityForBarcode(${barcode})`);
}

// Protokolliert eine Änderung an einem Arbeitsschritt (Status, Titel oder
// Detaillierter Text). "status" wird IMMER mit gespeichert (der zum
// Zeitpunkt der Änderung gültige Status), auch wenn sich z.B. nur der Titel
// geändert hat - das hält die Datenbank-Spalte einfach (nie NULL) und zeigt
// nebenbei informativ, welcher Status zu dem Zeitpunkt aktiv war.
function addStatusHistory(db, { entryId, fieldName, oldValue, newValue, status, initials }) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            const changedAt = new Date().toISOString();
            const entry = db.prepare('SELECT role FROM entries WHERE id = ?').get(entryId);
            if (!entry) throw userError('Arbeitsschritt wurde nicht gefunden.');
            const field = fieldName || 'Status';
            // Nur echte Statuswechsel koennen im Master Status Verlauf landen.
            // Massgeblich ist das Flag des ZIEL-Status zum Zeitpunkt des Wechsels.
            let showInMaster = 0;
            if (field === 'Status' && newValue) {
                const target = db.prepare('SELECT show_in_master_history FROM status_options WHERE name = ?').get(newValue);
                if (target && target.show_in_master_history === 1) showInMaster = 1;
            }
            const result = db.prepare(`
                INSERT INTO status_history (entry_id, field_name, old_value, new_value, status, changed_at, initials, entry_role, show_in_master)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            `).run(entryId, field, oldValue ?? null, newValue ?? null, status, changedAt, initials, entry.role || null, showInMaster);
            return result.lastInsertRowid;
        });
        return txn.immediate();
    }, `addStatusHistory(${entryId})`);
}

// Sollzeit (target_minutes) eines Arbeitsschritts direkt aendern - bisher nur
// per Import setzbar. Aenderung und Verlaufseintrag ('Sollzeit', alte/neue
// Minuten) laufen in EINER Transaktion. updated_at wird bewusst NICHT
// angefasst: die Sollzeit wird beim normalen Speichern (updateEntry) nicht
// mitgeschrieben, eine zeitgleiche Bearbeitung von Titel/Text/Status durch
// jemand anderen soll deshalb keinen unnoetigen Konflikt-Dialog ausloesen.
function updateEntryTargetMinutes(db, { id, minutes, initials }) {
    return withRetry(() => {
        const value = Number(minutes);
        if (!Number.isInteger(value) || value < 0 || value > 99999) {
            throw userError('Ungültige Sollzeit. Erlaubt sind ganze Minuten von 0 bis 99999.');
        }
        const txn = db.transaction(() => {
            const entry = db.prepare('SELECT id, status, role, target_minutes FROM entries WHERE id = ?').get(id);
            if (!entry) throw userError('Arbeitsschritt wurde nicht gefunden (evtl. von einem anderen Nutzer bereits gelöscht).');
            const oldValue = Number(entry.target_minutes) || 0;
            if (oldValue === value) return { target_minutes: value, changed: false };
            db.prepare('UPDATE entries SET target_minutes = ? WHERE id = ?').run(value, id);
            db.prepare(`
                INSERT INTO status_history (entry_id, field_name, old_value, new_value, status, changed_at, initials, entry_role)
                VALUES (?, 'Sollzeit', ?, ?, ?, ?, ?, ?)
            `).run(id, String(oldValue), String(value), entry.status, new Date().toISOString(), initials || '', entry.role || null);
            return { target_minutes: value, changed: true };
        });
        return txn.immediate();
    }, `updateEntryTargetMinutes(${id})`);
}

// ==========================================
// STAMMDATEN-ÄNDERUNGSVERLAUF (auf Datensatz-Ebene, nicht pro Arbeitsschritt)
// ==========================================
function getStammdatenHistory(db, barcode) {
    return withRetry(() => {
        return db.prepare(`
            SELECT * FROM stammdaten_history WHERE barcode = ? ORDER BY id DESC
        `).all(barcode);
    }, `getStammdatenHistory(${barcode})`);
}

// changes: Array von { fieldName, oldValue, newValue } - ein Eintrag pro
// tatsächlich geändertem Stammdaten-Feld, alle mit demselben Zeitstempel/Kürzel.
function addStammdatenHistory(db, { barcode, changes, initials }) {
    return withRetry(() => {
        const changedAt = new Date().toISOString();
        const insert = db.prepare(`
            INSERT INTO stammdaten_history (barcode, field_name, old_value, new_value, changed_at, initials)
            VALUES (?, ?, ?, ?, ?, ?)
        `);
        const insertMany = db.transaction((rows) => {
            rows.forEach(c => insert.run(barcode, c.fieldName, c.oldValue ?? null, c.newValue ?? null, changedAt, initials));
        });
        insertMany(changes);
    }, `addStammdatenHistory(${barcode})`);
}

// ==========================================
// ANHÄNGE (PDF/Bilder je Arbeitsschritt)
// ==========================================
function getAttachments(db, entryId) {
    return withRetry(() => {
        return db.prepare(`
            SELECT * FROM attachments WHERE entry_id = ? ORDER BY id ASC
        `).all(entryId);
    }, `getAttachments(${entryId})`);
}

function getAttachmentById(db, id) {
    return withRetry(() => {
        return db.prepare('SELECT * FROM attachments WHERE id = ?').get(id);
    }, `getAttachmentById(${id})`);
}

// Wird vor dem Löschen eines Arbeitsschritts/Datensatzes benötigt, damit die
// zugehörigen Dateien auch von der Festplatte entfernt werden können.
function getAttachmentsForBarcode(db, barcode) {
    return withRetry(() => {
        return db.prepare(`
            SELECT a.* FROM attachments a
            JOIN entries e ON e.id = a.entry_id
            WHERE e.barcode = ?
        `).all(barcode);
    }, `getAttachmentsForBarcode(${barcode})`);
}

// Liefert ALLE Anhang-Eintraege ueber alle Barcodes hinweg, inkl. Barcode und
// Arbeitsschritt-Titel als Kontext - fuer die Diagnose "Fehlende Anhänge
// prüfen" im Admin Bereich (siehe main.js attachments:findMissing). Das ist
// die UMGEKEHRTE Richtung zu den bereits vorhandenen "verwaisten Anhängen"
// (Datei ohne Datenbank-Eintrag): hier geht es um Datenbank-Eintraege, deren
// Datei auf der Festplatte NICHT (mehr) existiert - z.B. nach einem
// unvollstaendigen Wiederherstellen eines Backups.
function getAllAttachmentsWithContext(db) {
    return withRetry(() => {
        return db.prepare(`
            SELECT a.id, a.original_name, a.stored_name, e.title AS entry_title, e.barcode AS barcode
            FROM attachments a
            JOIN entries e ON e.id = a.entry_id
            ORDER BY e.barcode ASC, a.id ASC
        `).all();
    }, 'getAllAttachmentsWithContext');
}

// Alle Daten fuer den CSV-Gesamtexport (Admin Bereich, Karte "Datenbank"):
// Stammdaten, Arbeitsschritte (ohne Aenderungsverlauf) und Anhaenge.
function getAllDataForExport(db) {
    return withRetry(() => {
        const datasets = db.prepare('SELECT * FROM datasets ORDER BY rowid ASC').all();
        const entries = db.prepare(
            'SELECT id, barcode, title, text, extra_text, measurements, status, role, protocol, sort_order FROM entries ORDER BY barcode ASC, sort_order ASC, id ASC'
        ).all();
        const attachments = db.prepare(
            'SELECT id, entry_id, original_name, stored_name FROM attachments ORDER BY id ASC'
        ).all();
        return { datasets, entries, attachments };
    }, 'getAllDataForExport');
}

function addAttachment(db, { entryId, originalName, storedName, mimeType, size }) {
    return withRetry(() => {
        const uploadedAt = new Date().toISOString();
        const result = db.prepare(`
            INSERT INTO attachments (entry_id, original_name, stored_name, mime_type, size, uploaded_at)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(entryId, originalName, storedName, mimeType, size, uploadedAt);
        return db.prepare('SELECT * FROM attachments WHERE id = ?').get(result.lastInsertRowid);
    }, `addAttachment(${entryId})`);
}

function deleteAttachment(db, id) {
    return withRetry(() => {
        const row = db.prepare('SELECT * FROM attachments WHERE id = ?').get(id);
        db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
        return row; // wird gebraucht, um die Datei auf der Festplatte zu löschen
    }, `deleteAttachment(${id})`);
}

// discard: verworfene Neuanlage - ohne Papierkorb.
function deleteEntry(db, id, { deletedBy = '', discard = false } = {}) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            const entry = db.prepare('SELECT barcode FROM entries WHERE id = ?').get(id);
            let trashId = null;
            if (discard) db.prepare('DELETE FROM entries WHERE id = ?').run(id);
            else trashId = trash.moveEntry(db, id, deletedBy);
            return { trashId, autoCompletedMasters: entry ? reconcileMasterGroups(db, entry.barcode) : [] };
        });
        return txn.immediate();
    }, `deleteEntry(${id})`);
}

// Loescht ALLE Arbeitsschritte (inkl. der zugehoerigen Anhaenge per CASCADE)
// eines Barcodes, OHNE die Stammdaten selbst anzutasten - wird verwendet, wenn
// ein Datei-Import den kompletten alten Arbeitsplan ersetzen soll.
function deleteAllEntriesForBarcode(db, barcode, deletedBy) {
    return withRetry(() => {
        const txn = db.transaction(() => { trash.movePlan(db, barcode, deletedBy); });
        txn.immediate();
    }, `deleteAllEntriesForBarcode(${barcode})`);
}

function reorderEntries(db, orderedIds) {
    return withRetry(() => {
        const txn = db.transaction((ids) => {
            if (!Array.isArray(ids) || ids.length === 0) return { autoCompletedMasters: [] };
            const normalizedIds = ids.map(Number);
            if (normalizedIds.some(id => !Number.isInteger(id)) || new Set(normalizedIds).size !== normalizedIds.length) {
                throw new Error('Ungueltige oder doppelte Arbeitsschritt-IDs beim Umsortieren.');
            }

            const placeholders = normalizedIds.map(() => '?').join(',');
            const rows = db.prepare(`SELECT id, barcode FROM entries WHERE id IN (${placeholders})`).all(...normalizedIds);
            if (rows.length !== normalizedIds.length || new Set(rows.map(r => r.barcode)).size !== 1) {
                throw userError('Die Arbeitsschritte konnten nicht eindeutig einem Datensatz zugeordnet werden. Bitte neu laden.');
            }
            const barcode = rows[0].barcode;
            const currentIds = db.prepare('SELECT id FROM entries WHERE barcode = ?').all(barcode).map(r => Number(r.id));
            const submittedIds = new Set(normalizedIds);
            if (currentIds.length !== normalizedIds.length || currentIds.some(id => !submittedIds.has(id))) {
                throw userError('Die Arbeitsschrittliste wurde zwischenzeitlich geaendert. Bitte neu laden und erneut sortieren.');
            }

            const update = db.prepare('UPDATE entries SET sort_order = ? WHERE id = ?');
            normalizedIds.forEach((id, index) => update.run(index, id));
            return { autoCompletedMasters: reconcileMasterGroups(db, barcode) };
        });
        return txn.immediate(orderedIds);
    }, 'reorderEntries');
}

// Kern des Imports OHNE eigene Transaktion - laeuft entweder in der Transaktion
// von importEntries oder in der von replaceEntriesWithImport.
function importEntriesNow(db, barcode, rows, templateName) {
        {
            const exists = db.prepare('SELECT 1 FROM datasets WHERE barcode = ?').get(barcode);
            if (!exists) {
                db.prepare(`
                    INSERT INTO datasets (barcode, feld1, feld2, feld3, feld4, feld5, feld7, feld8, feld9, feld6, feld10, created_at)
                    VALUES (?, '', '', '', '', '', '', '', '', '', '', ?)
                `).run(barcode, new Date().toISOString());
            }

            const maxRow = db.prepare('SELECT MAX(sort_order) AS maxOrder FROM entries WHERE barcode = ?').get(barcode);
            let nextOrder = (maxRow.maxOrder === null ? -1 : maxRow.maxOrder) + 1;
            const now = new Date().toISOString();
            const insert = db.prepare(`INSERT INTO entries (barcode, title, text, status, sort_order, updated_at, target_minutes, role, extra_text, measurements, template_name, protocol) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
            const template = String(templateName || '').trim();
            const inserted = [];
            for (const row of rows) {
                // Die tatsaechlich gespeicherten (nicht die rohen Eingabe-)Werte
                // verwenden - sonst zeigt die Oberflaeche nach dem Import kurz
                // einen leeren Status/Text an, obwohl in der Datenbank bereits
                // "Offen"/'' steht (die Rueckgabe wird direkt in
                // currentDataset.eintraege uebernommen, siehe finalizeImportWithSave).
                const effectiveText = row.text || '';
                const effectiveExtra = String(row.extra_text || '');
                const measurements = normalizeMeasurements(row.measurements);
                const effectiveStatus = row.status || 'Offen';
                const targetMinutes = Math.max(0, Math.round(Number(row.target_minutes) || 0));
                const role = normalizeEntryRole(row.role);
                const result = insert.run(barcode, row.title, effectiveText, effectiveStatus, nextOrder, now, targetMinutes, role, effectiveExtra, measurements, template, row.protocol ? 1 : 0);
                inserted.push({
                    id: result.lastInsertRowid, barcode, title: row.title,
                    text: effectiveText, extra_text: effectiveExtra, measurements, status: effectiveStatus,
                    sort_order: nextOrder, updated_at: now, target_minutes: targetMinutes,
                    role, protocol: row.protocol ? 1 : 0, attachment_count: 0
                });
                nextOrder++;
            }
            return { entries: inserted, autoCompletedMasters: reconcileMasterGroups(db, barcode) };
        }
}

function importEntries(db, barcode, entries, templateName) {
    return withRetry(() => {
        const importTxn = db.transaction((rows) => importEntriesNow(db, barcode, rows, templateName));
        return importTxn.immediate(entries);
    }, `importEntries(${barcode}, ${entries.length} Zeilen)`);
}

// Ersetzt den kompletten Arbeitsplan eines Barcodes ATOMAR: alte Schritte
// loeschen, Stammdaten speichern und neue Schritte importieren laufen in EINER
// Transaktion. Scheitert ein Teil, bleibt alles beim alten Stand (Rollback).
function replaceEntriesWithImport(db, barcode, stammdaten, entries, deletedBy, templateName) {
    return withRetry(() => {
        const txn = db.transaction((rows) => {
            trash.movePlan(db, barcode, deletedBy);
            upsertStammdatenNow(db, { ...stammdaten, barcode });
            return importEntriesNow(db, barcode, rows, templateName);
        });
        return txn.immediate(entries);
    }, `replaceEntriesWithImport(${barcode}, ${entries.length} Zeilen)`);
}

// ==========================================
// STAMMDATEN-FELD-EINSTELLUNGEN (Admin Level pro Feld, geteilt zwischen allen Nutzern)
// ==========================================
function getStammdatenFieldSettings(db) {
    return withRetry(() => {
        return db.prepare('SELECT field_key, requires_admin, custom_label, required, show_in_overview FROM stammdaten_field_settings').all();
    }, 'getStammdatenFieldSettings');
}

function updateStammdatenFieldSettings(db, settings) {
    // settings: Array von { field_key, requires_admin (0/1), custom_label (string oder null),
    // required (0/1, optional), show_in_overview (0/1, optional) }. Fehlt required bzw.
    // show_in_overview (aelteres Programm), bleibt der gespeicherte Wert unveraendert.
    // Hoechstens MAX_OVERVIEW_COLUMNS Felder duerfen als
    // Spalte in "Alle Datensaetze" erscheinen.
    return withRetry(() => {
        const stmt = db.prepare('UPDATE stammdaten_field_settings SET requires_admin = ?, custom_label = ? WHERE field_key = ?');
        const stmtWithRequired = db.prepare('UPDATE stammdaten_field_settings SET requires_admin = ?, custom_label = ?, required = ? WHERE field_key = ?');
        const stmtShow = db.prepare('UPDATE stammdaten_field_settings SET show_in_overview = ? WHERE field_key = ?');
        const txn = db.transaction((rows) => {
            rows.forEach(({ field_key, requires_admin, custom_label, required, show_in_overview }) => {
                // Leerer/nur-Leerzeichen-Text wird als NULL gespeichert -> Standardname wird wieder verwendet
                const trimmedLabel = (custom_label || '').trim();
                const label = trimmedLabel === '' ? null : trimmedLabel;
                if (required === undefined) {
                    stmt.run(requires_admin ? 1 : 0, label, field_key);
                } else {
                    stmtWithRequired.run(requires_admin ? 1 : 0, label, required ? 1 : 0, field_key);
                }
                if (show_in_overview !== undefined) {
                    stmtShow.run(show_in_overview ? 1 : 0, field_key);
                }
            });
            const shown = db.prepare('SELECT COUNT(*) AS n FROM stammdaten_field_settings WHERE show_in_overview = 1').get().n;
            if (shown > MAX_OVERVIEW_COLUMNS) {
                throw userError(`Es können höchstens ${MAX_OVERVIEW_COLUMNS} Felder als Spalte in "Alle Datensätze" angezeigt werden.`);
            }
        });
        txn(settings);
    }, 'updateStammdatenFieldSettings');
}

// ==========================================
// STATUS-OPTIONEN (geteilt zwischen allen Nutzern)
// ==========================================
function getStatusOptions(db) {
    return withRetry(() => {
        return db.prepare('SELECT * FROM status_options ORDER BY sort_order ASC, id ASC').all();
    }, 'getStatusOptions');
}

function addStatusOption(db, { name, color, icon, countsAsDone, ignoreInProgress }) {
    return withRetry(() => {
        const maxRow = db.prepare('SELECT MAX(sort_order) AS maxOrder FROM status_options').get();
        const nextOrder = (maxRow.maxOrder === null ? -1 : maxRow.maxOrder) + 1;
        // Sicherheitshalber auch hier: nie beide Flags gleichzeitig setzen.
        const done = countsAsDone ? 1 : 0;
        const ignore = (!done && ignoreInProgress) ? 1 : 0;
        const result = db.prepare(`
            INSERT INTO status_options (name, color, icon, sort_order, counts_as_done, ignore_in_progress)
            VALUES (?, ?, ?, ?, ?, ?)
        `).run(name, color, icon, nextOrder, done, ignore);
        return result.lastInsertRowid;
    }, `addStatusOption(${name})`);
}

// Setzt die beiden Fortschritts-Flags eines bestehenden Status (Admin Bereich).
// Die gegenseitige Ausschliesslichkeit wird hier serverseitig erzwungen, damit
// niemals ein Zustand entstehen kann, in dem ein Status gleichzeitig als
// "erledigt" UND als "ignorieren" gilt - unabhaengig davon, was das Frontend
// schickt. Gilt - wie die gesamte status_options-Tabelle - fuer ALLE Nutzer.
function updateStatusFlags(db, id, { countsAsDone, ignoreInProgress }) {
    return withRetry(() => {
        const row = db.prepare('SELECT id FROM status_options WHERE id = ?').get(id);
        if (!row) throw userError('Status wurde nicht gefunden (evtl. von einem anderen Nutzer bereits gelöscht).');
        const done = countsAsDone ? 1 : 0;
        const ignore = (!done && ignoreInProgress) ? 1 : 0;
        const txn = db.transaction(() => {
            db.prepare('UPDATE status_options SET counts_as_done = ?, ignore_in_progress = ? WHERE id = ?')
                .run(done, ignore, id);
            return {
                counts_as_done: done,
                ignore_in_progress: ignore,
                autoCompletedMasters: reconcileMasterGroups(db)
            };
        });
        return txn.immediate();
    }, `updateStatusFlags(${id})`);
}

// Legt fest, auf welchen EINEN Status ein Master-Arbeitsschritt automatisch
// springt, sobald alle seine Slave-Arbeitsschritte "counts_as_done" sind
// (Master/Slave-Feature). Anders als counts_as_done/ignore_in_progress ist
// dieses Flag global exklusiv - beim Aktivieren wird es bei allen anderen
// Status in derselben Transaktion geleert, damit nie zwei Status gleichzeitig
// als Master-Ziel gelten koennen.
function setMasterDoneStatus(db, id, enabled) {
    return withRetry(() => {
        const row = db.prepare('SELECT id FROM status_options WHERE id = ?').get(id);
        if (!row) throw userError('Status wurde nicht gefunden (evtl. von einem anderen Nutzer bereits gelöscht).');
        const txn = db.transaction(() => {
            if (enabled) db.prepare('UPDATE status_options SET master_done_status = 0').run();
            db.prepare('UPDATE status_options SET master_done_status = ? WHERE id = ?').run(enabled ? 1 : 0, id);
            return { autoCompletedMasters: enabled ? reconcileMasterGroups(db) : [] };
        });
        return txn.immediate();
    }, `setMasterDoneStatus(${id})`);
}

// "Im Master Status Verlauf anzeigen": Wechselt ein Arbeitsschritt in einen
// Status mit diesem Flag, wird der Wechsel (siehe addStatusHistory) im Reiter
// "Master Status Verlauf" angezeigt - unabhaengig von seiner Master/Slave-Rolle.
// Beliebig viele Status duerfen das Flag tragen, auch der Master-Ziel-Status:
// dann erscheinen dort zusaetzlich Wechsel von Slaves/normalen Schritten.
// Master-Wechsel stehen ohnehin im Master Status Verlauf - der Filter im
// Frontend ist ein ODER, es entstehen also keine doppelten Zeilen.
function setStatusShowInMasterHistory(db, id, enabled) {
    return withRetry(() => {
        const row = db.prepare('SELECT id FROM status_options WHERE id = ?').get(id);
        if (!row) throw userError('Status wurde nicht gefunden (evtl. von einem anderen Nutzer bereits gelöscht).');
        db.prepare('UPDATE status_options SET show_in_master_history = ? WHERE id = ?').run(enabled ? 1 : 0, id);
        return { show_in_master_history: enabled ? 1 : 0 };
    }, `setStatusShowInMasterHistory(${id})`);
}

// Legt fest, bei welcher Art von Arbeitsschritt (Master, Slave, ohne Rolle,
// alle) ein Status zur Auswahl steht. Mindestens eine Angabe muss gesetzt
// bleiben - sonst waere der Status nirgends mehr waehlbar. Wird hier
// serverseitig erzwungen, unabhaengig vom Frontend. Wirkt nur auf die
// Auswahllisten, bestehende Arbeitsschritte behalten ihren Status.
function setStatusVisibility(db, id, { forMaster, forSlave, forNormal, forAll }) {
    return withRetry(() => {
        const row = db.prepare('SELECT id FROM status_options WHERE id = ?').get(id);
        if (!row) throw userError('Status wurde nicht gefunden (evtl. von einem anderen Nutzer bereits gelöscht).');
        const master = forMaster ? 1 : 0;
        const slave = forSlave ? 1 : 0;
        const normal = forNormal ? 1 : 0;
        const all = forAll ? 1 : 0;
        if (!master && !slave && !normal && !all) {
            throw userError('Mindestens eine Auswahl muss aktiv sein.');
        }
        db.prepare('UPDATE status_options SET visible_for_master = ?, visible_for_slave = ?, visible_for_normal = ?, visible_for_all = ? WHERE id = ?')
            .run(master, slave, normal, all, id);
        return { visible_for_master: master, visible_for_slave: slave, visible_for_normal: normal, visible_for_all: all };
    }, `setStatusVisibility(${id})`);
}

function renameStatusOption(db, id, newName) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            const row = db.prepare('SELECT name FROM status_options WHERE id = ?').get(id);
            if (!row) throw userError('Status wurde nicht gefunden (evtl. von einem anderen Nutzer bereits gelöscht).');
            const oldName = row.name;
            db.prepare('UPDATE status_options SET name = ? WHERE id = ?').run(newName, id);
            // Bestehende Prüfpunkte mit dem alten Namen ebenfalls aktualisieren
            db.prepare('UPDATE entries SET status = ? WHERE status = ?').run(newName, oldName);
            trash.renameStatus(db, oldName, newName);
            return oldName;
        });
        return txn();
    }, `renameStatusOption(${id} -> ${newName})`);
}

function deleteStatusOption(db, id) {
    return withRetry(() => {
        db.prepare('DELETE FROM status_options WHERE id = ?').run(id);
    }, `deleteStatusOption(${id})`);
}

// ==========================================
// GLOBALE AKTIVITAETS-UEBERSICHT (ueber alle Datensaetze hinweg)
// ==========================================
// Fuehrt Status-Aenderungen (inkl. Anhang hinzugefuegt/geloescht) sowie
// Titel-/Textaenderungen an Arbeitsschritten und Stammdaten-Aenderungen ueber
// ALLE Barcodes hinweg zusammen, chronologisch absteigend sortiert. Nicht
// aufgenommen werden weiterhin neu angelegte/geloeschte Arbeitsschritte selbst.
// Begrenzt auf die letzten 300 Eintraege, damit die Abfrage auch bei sehr
// aktiven Datenbanken schnell bleibt.
// Zeiten fuer Zeilen des Master Status Verlaufs (Statuswechsel mit
// "Im Master Status Verlauf anzeigen" bzw. Master-Eintraege), seit 3.44.0
// LIVE berechnet: Zeiten werden oft erst NACH dem Statuswechsel erfasst, ein
// beim Wechsel festgeschriebener Wert waere dann zu niedrig.
//   entry_minutes = Gesamtzeit des Arbeitsschritts selbst (alle Nutzer, alle
//                   Abrechnungszeitraeume)
//   slave_minutes = Summe der Gesamtzeiten seiner aktuellen Slaves (nur wenn
//                   der Arbeitsschritt aktuell Master ist)
//   target_minutes = aktuelle Sollzeit des Arbeitsschritts (nur wenn > 0)
// Alle anderen Zeilen bekommen NULL. main.js entfernt beide Werte ohne Admin
// Level (Zeiten ALLER Nutzer).
function attachMasterHistoryMinutes(db, rows) {
    const qualifies = (r) => r.kind === 'status' && r.field_name === 'Status'
        && (r.entry_role === 'master' || r.show_in_master === 1);
    const entryIds = [...new Set(rows.filter(qualifies).map(r => r.entry_id))];
    const minutesByEntry = new Map();
    const slaveMinutesByMaster = new Map();
    if (entryIds.length > 0) {
        const sumFor = (ids) => {
            const result = new Map();
            for (let i = 0; i < ids.length; i += 500) {
                const chunk = ids.slice(i, i + 500);
                db.prepare(`SELECT entry_id, COALESCE(SUM(minutes), 0) AS total FROM time_entries
                            WHERE entry_id IN (${chunk.map(() => '?').join(',')}) GROUP BY entry_id`)
                    .all(...chunk).forEach(r => result.set(r.entry_id, Number(r.total) || 0));
            }
            return result;
        };
        sumFor(entryIds).forEach((total, id) => minutesByEntry.set(id, total));

        // Slaves eines Masters = Slave-Schritte nach ihm (sort_order) bis zum
        // naechsten Master - gleiche Regel wie reconcileMasterGroups.
        const masterIds = new Set(rows.filter(r => qualifies(r) && r.current_role === 'master').map(r => r.entry_id));
        if (masterIds.size > 0) {
            const barcodes = [...new Set(rows.filter(r => masterIds.has(r.entry_id)).map(r => r.barcode))];
            const slavesByMaster = new Map();
            const orderStmt = db.prepare('SELECT id, role FROM entries WHERE barcode = ? ORDER BY sort_order, id');
            barcodes.forEach(barcode => {
                let currentMaster = null;
                orderStmt.all(barcode).forEach(e => {
                    if (e.role === 'master') {
                        currentMaster = e.id;
                        slavesByMaster.set(e.id, []);
                    } else if (e.role === 'slave' && currentMaster !== null) {
                        slavesByMaster.get(currentMaster).push(e.id);
                    }
                });
            });
            const allSlaveIds = [...slavesByMaster.values()].flat();
            const slaveTotals = sumFor(allSlaveIds);
            masterIds.forEach(id => {
                const slaves = slavesByMaster.get(id) || [];
                if (slaves.length > 0) {
                    slaveMinutesByMaster.set(id, slaves.reduce((sum, s) => sum + (slaveTotals.get(s) || 0), 0));
                }
            });
        }
    }
    rows.forEach(r => {
        const q = qualifies(r);
        r.entry_minutes = q ? (minutesByEntry.get(r.entry_id) || 0) : null;
        r.slave_minutes = q && slaveMinutesByMaster.has(r.entry_id) ? slaveMinutesByMaster.get(r.entry_id) : null;
        // Aktuelle Sollzeit des Arbeitsschritts (nur wenn eine angegeben ist) -
        // wie an der Kachel fuer alle Nutzer sichtbar, wird nicht entfernt.
        r.target_minutes = q && Number(r.target_minutes) > 0 ? Number(r.target_minutes) : null;
        delete r.current_role;
    });
}

// hideMaster: alle Zeilen heutiger Master weglassen. hideMasterStatus: nur die
// Statuswechsel von Mastern (heutige und solche, die es beim Wechsel waren).
function getGlobalActivity(db, limit = 300, { hideMaster = false, hideMasterStatus = false } = {}) {
    return withRetry(() => {
        const rows = db.prepare(`
            SELECT * FROM (
                SELECT
                    'status' AS kind,
                    sh.changed_at AS changed_at,
                    sh.initials AS initials,
                    sh.field_name AS field_name,
                    sh.old_value AS old_value,
                    sh.new_value AS new_value,
                    e.barcode AS barcode,
                    e.id AS entry_id,
                    e.title AS entry_title,
                    sh.entry_role AS entry_role,
                    sh.show_in_master AS show_in_master,
                    e.role AS current_role,
                    e.target_minutes AS target_minutes,
                    d.feld4 AS feld4,
                    d.feld3 AS feld3,
                    d.feld1 AS feld1,
                    d.feld9 AS feld9,
                    d.feld7 AS feld7
                FROM status_history sh
                JOIN entries e ON e.id = sh.entry_id
                JOIN datasets d ON d.barcode = e.barcode
                WHERE sh.field_name IN ('Status', 'Anhang hinzugefügt', 'Anhang gelöscht', 'Titel', 'Text', 'Sollzeit')
                    AND NOT (? = 1 AND e.role IS 'master')
                    AND NOT (? = 1 AND sh.field_name = 'Status' AND (e.role IS 'master' OR sh.entry_role IS 'master'))

                UNION ALL

                SELECT
                    'stammdaten' AS kind,
                    sth.changed_at AS changed_at,
                    sth.initials AS initials,
                    sth.field_name AS field_name,
                    sth.old_value AS old_value,
                    sth.new_value AS new_value,
                    sth.barcode AS barcode,
                    NULL AS entry_id,
                    NULL AS entry_title,
                    NULL AS entry_role,
                    0 AS show_in_master,
                    NULL AS current_role,
                    NULL AS target_minutes,
                    d.feld4 AS feld4,
                    d.feld3 AS feld3,
                    NULL AS feld1,
                    NULL AS feld9,
                    NULL AS feld7
                FROM stammdaten_history sth
                JOIN datasets d ON d.barcode = sth.barcode
            )
            ORDER BY changed_at DESC
            LIMIT ?
        `).all(hideMaster ? 1 : 0, hideMasterStatus ? 1 : 0, limit);
        attachMasterHistoryMinutes(db, rows);
        return rows;
    }, 'getGlobalActivity');
}

// Aendert Farbe und/oder Symbol eines bestehenden Status. Gilt - wie die
// gesamte status_options-Tabelle - fuer ALLE Nutzer gemeinsam. Der Name
// bleibt dabei unveraendert, deshalb muessen (anders als beim Umbenennen)
// auch keine bestehenden Arbeitsschritte mit angepasst werden.
function updateStatusAppearance(db, id, { color }) {
    return withRetry(() => {
        const row = db.prepare('SELECT id FROM status_options WHERE id = ?').get(id);
        if (!row) throw userError('Status wurde nicht gefunden (evtl. von einem anderen Nutzer bereits gelöscht).');
        db.prepare('UPDATE status_options SET color = ? WHERE id = ?').run(color, id);
    }, `updateStatusAppearance(${id})`);
}

// Nutzernamen werden IMMER klein geschrieben gespeichert und verglichen -
// Windows-Anmeldenamen unterschieden historisch nicht zwischen Gross- und
// Kleinschreibung; dasselbe gilt jetzt fuer Kontonamen ("Mueller" und
// "mueller" sind derselbe Nutzer).
//
// Die frueheren Schreibrechte-Funktionen (getWriteAccessUsers/addWriteAccessUser/
// removeWriteAccessUser/getWriteAccessPasswordHash/setWriteAccessPasswordHash/
// hasWriteAccess, Tabellen write_access_users/write_access_config) wurden seit
// 3.29.0 durch die Nutzerkonten (siehe initAccountsDatabase weiter oben,
// Spalte can_write) ersetzt. Die Tabellen selbst bleiben in initDatabase() aus
// Vorsicht bestehen (kein Migrationsrisiko durch DROP TABLE), werden aber
// nicht mehr verwendet.
function normalizeUsername(name) {
    return String(name || '').trim().toLowerCase();
}

// ==========================================
// TEAM-CHAT (BETA)
// ==========================================
// Eigene, separate Datenbank (Chat.sqlite), liegt neben config.json im
// gemeinsamen Datenordner. Bewusst getrennt von der Haupt-Datenbank, da es
// sich um eine Beta-Funktion handelt, die (noch) nichts mit den eigentlichen
// Workflow-Daten zu tun hat.
const CHAT_MAX_MESSAGES = 200;

function initChatDatabase(dbPath, dbKey, { migrate = true } = {}) {
    const schemaLockPath = acquireSchemaInitLock(dbPath);
    let db = null;
    try {
        db = openEncryptedDatabase(dbPath, dbKey);

    // Gleiche Netzlaufwerk-Absicherungen wie bei der Haupt-Datenbank (siehe
    // Erläuterung oben in initDatabase).
    db.pragma('journal_mode = DELETE');
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.pragma('synchronous = FULL');

    if (!migrate) return db;

    db.exec(`
        CREATE TABLE IF NOT EXISTS chat_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kuerzel TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_messages_created_at ON chat_messages(created_at);
        -- Direktchats stehen bewusst in eigenen Tabellen: Aeltere Versionen lesen
        -- chat_messages komplett und wuerden private Nachrichten sonst im Team-Chat zeigen.
        CREATE TABLE IF NOT EXISTS chat_direct_messages (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            sender TEXT NOT NULL,
            recipient TEXT NOT NULL,
            message TEXT NOT NULL,
            created_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_chat_direct_recipient ON chat_direct_messages(recipient, sender, id);
        CREATE INDEX IF NOT EXISTS idx_chat_direct_sender ON chat_direct_messages(sender, recipient, id);
        CREATE TABLE IF NOT EXISTS chat_direct_read (
            username TEXT NOT NULL,
            partner TEXT NOT NULL,
            last_read_id INTEGER NOT NULL,
            PRIMARY KEY (username, partner)
        );
    `);

        return db;
    } catch (err) {
        try { if (db) db.close(); } catch (closeErr) { /* Originalfehler behalten */ }
        throw err;
    } finally {
        releaseSchemaInitLock(schemaLockPath);
    }
}

function getChatMessages(chatDb) {
    return withRetry(() => {
        return chatDb.prepare('SELECT * FROM chat_messages ORDER BY id ASC').all();
    }, 'getChatMessages');
}

function addChatMessage(chatDb, { kuerzel, message }) {
    return withRetry(() => {
        const createdAt = new Date().toISOString();
        chatDb.prepare('INSERT INTO chat_messages (kuerzel, message, created_at) VALUES (?, ?, ?)')
            .run(kuerzel, message, createdAt);

        // Älteste Nachrichten löschen, sobald mehr als CHAT_MAX_MESSAGES vorhanden sind.
        const { cnt } = chatDb.prepare('SELECT COUNT(*) as cnt FROM chat_messages').get();
        if (cnt > CHAT_MAX_MESSAGES) {
            const excess = cnt - CHAT_MAX_MESSAGES;
            chatDb.prepare(
                'DELETE FROM chat_messages WHERE id IN (SELECT id FROM chat_messages ORDER BY id ASC LIMIT ?)'
            ).run(excess);
        }

        return chatDb.prepare('SELECT * FROM chat_messages ORDER BY id ASC').all();
    }, 'addChatMessage');
}

// Loescht nur den Team-Chat (Einstellungen, nur Admin) - Direktchats bleiben.
function clearChat(chatDb) {
    return withRetry(() => {
        chatDb.prepare('DELETE FROM chat_messages').run();
    }, 'clearChat');
}

// Beide Richtungen eines Gespraechs; Platzhalter: ich, Partner, Partner, ich.
const CHAT_PAIR = '((sender = ? AND recipient = ?) OR (sender = ? AND recipient = ?))';

function getDirectMessages(chatDb, me, partner) {
    return withRetry(() => chatDb.prepare(
        `SELECT id, sender AS kuerzel, message, created_at FROM chat_direct_messages WHERE ${CHAT_PAIR} ORDER BY id ASC`
    ).all(me, partner, partner, me), 'getDirectMessages');
}

// Alle Gespraeche eines Nutzers mit der Anzahl noch ungelesener Nachrichten.
function getDirectOverview(chatDb, me) {
    return withRetry(() => chatDb.prepare(`
        SELECT m.partner, MAX(m.id) AS lastId,
               SUM(CASE WHEN m.incoming = 1 AND m.id > COALESCE(r.last_read_id, 0) THEN 1 ELSE 0 END) AS unread
        FROM (
            SELECT id, sender AS partner, 1 AS incoming FROM chat_direct_messages WHERE recipient = ?
            UNION ALL
            SELECT id, recipient AS partner, 0 AS incoming FROM chat_direct_messages WHERE sender = ?
        ) m
        LEFT JOIN chat_direct_read r ON r.username = ? AND r.partner = m.partner
        GROUP BY m.partner ORDER BY lastId ASC
    `).all(me, me, me), 'getDirectOverview');
}

// Ungelesenes je Partner mit der neuesten Nachricht (fuer die Meldung unten rechts).
function getUnreadDirect(chatDb, me) {
    return withRetry(() => chatDb.prepare(`
        SELECT m.sender AS partner, COUNT(*) AS unread, MAX(m.id) AS lastId, m.message
        FROM chat_direct_messages m
        LEFT JOIN chat_direct_read r ON r.username = ? AND r.partner = m.sender
        WHERE m.recipient = ? AND m.id > COALESCE(r.last_read_id, 0)
        GROUP BY m.sender
    `).all(me, me), 'getUnreadDirect');
}

function addDirectMessage(chatDb, { sender, recipient, message }) {
    return withRetry(() => {
        chatDb.transaction(() => {
            chatDb.prepare('INSERT INTO chat_direct_messages (sender, recipient, message, created_at) VALUES (?, ?, ?, ?)')
                .run(sender, recipient, message, new Date().toISOString());
            // Je Gespraech bleiben die neuesten CHAT_MAX_MESSAGES Nachrichten.
            chatDb.prepare(`DELETE FROM chat_direct_messages WHERE id IN (
                SELECT id FROM chat_direct_messages WHERE ${CHAT_PAIR} ORDER BY id DESC LIMIT -1 OFFSET ?)`)
                .run(sender, recipient, recipient, sender, CHAT_MAX_MESSAGES);
        })();
        return getDirectMessages(chatDb, sender, recipient);
    }, 'addDirectMessage');
}

function markDirectRead(chatDb, me, partner, lastId) {
    return withRetry(() => {
        chatDb.prepare(`INSERT INTO chat_direct_read (username, partner, last_read_id) VALUES (?, ?, ?)
            ON CONFLICT(username, partner) DO UPDATE SET last_read_id = MAX(last_read_id, excluded.last_read_id)`)
            .run(me, partner, lastId);
    }, 'markDirectRead');
}

function clearDirectChat(chatDb, me, partner) {
    return withRetry(() => {
        chatDb.prepare(`DELETE FROM chat_direct_messages WHERE ${CHAT_PAIR}`).run(me, partner, partner, me);
    }, 'clearDirectChat');
}

// Beim Anlegen eines Kontos: Ein neues Konto darf nicht die Direktchats eines
// frueher geloeschten Kontos mit gleichem Namen uebernehmen.
function deleteDirectChatsOfUser(chatDb, username) {
    return withRetry(() => {
        chatDb.transaction(() => {
            chatDb.prepare('DELETE FROM chat_direct_messages WHERE sender = ? OR recipient = ?').run(username, username);
            chatDb.prepare('DELETE FROM chat_direct_read WHERE username = ? OR partner = ?').run(username, username);
        })();
    }, 'deleteDirectChatsOfUser');
}

// ==========================================
// ANMELDELISTE / ONLINE-STATUS (USERS.sqlite)
// ==========================================
// Eigene, separate Datenbank (USERS.sqlite), liegt neben config.json im
// gemeinsamen Datenordner - bewusst GETRENNT von der Haupt-Datenbank, weil
// hier alle 5 Minuten von JEDER laufenden App-Instanz geschrieben wird. Das
// soll die eigentlichen Workflow-Daten (Arbeitsschritte, Stammdaten) nicht
// mit zusaetzlichem Schreibverkehr belasten bzw. deren Sperren beeinflussen.
//
// Datenmodell: EINE Zeile pro Nutzer (upsert), nicht ein wachsendes Protokoll
// jeder einzelnen Anmeldung/jedes Heartbeats - sonst wuerde die Tabelle bei
// z.B. zehn Nutzern * 5-Minuten-Takt * Monaten/Jahren unnoetig gross werden,
// obwohl fuer die Anzeige ("wer war zuletzt wann da") ohnehin nur der
// JEWEILS AKTUELLSTE Zeitpunkt je Nutzer interessant ist. last_seen wird
// sowohl beim App-Start (erste "Anmeldung") als auch bei jedem weiteren
// 5-Minuten-Heartbeat aktualisiert - ist die App laenger geschlossen, bleibt
// der Wert unveraendert stehen und zeigt so zuverlaessig "zuletzt gesehen
// am ...", auch wenn das Wochen zurückliegt.
function initUsersDatabase(dbPath, dbKey, { migrate = true } = {}) {
    const schemaLockPath = acquireSchemaInitLock(dbPath);
    let db = null;
    try {
        db = openEncryptedDatabase(dbPath, dbKey);

    // Gleiche Netzlaufwerk-Absicherungen wie bei den anderen beiden
    // Datenbanken (siehe Erläuterung oben in initDatabase).
    db.pragma('journal_mode = DELETE');
    db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    db.pragma('synchronous = FULL');

    if (!migrate) return db;

    db.exec(`
        CREATE TABLE IF NOT EXISTS user_sessions (
            username TEXT PRIMARY KEY,
            last_seen TEXT NOT NULL
        );
    `);

    // Migration: bei bereits bestehenden Datenbanken (vor Einfuehrung der
    // Versionsanzeige in der Anmeldeliste) fehlt die app_version-Spalte noch -
    // nachruesten. Bestehende Zeilen bekommen NULL (= "unbekannt", bis zum
    // naechsten Heartbeat dieses Nutzers) - siehe Anzeige im Admin Bereich.
    const userSessionsColumns = db.prepare("PRAGMA table_info(user_sessions)").all().map(c => c.name);
    if (!userSessionsColumns.includes('app_version')) {
        db.exec('ALTER TABLE user_sessions ADD COLUMN app_version TEXT');
    }

    // Haelt fest, welcher Windows-Nutzer der Nutzungsvereinbarung (Protokollierung
    // von Aenderungen mit Kuerzel/Nutzername) bereits zugestimmt hat - siehe
    // hasAcceptedTerms/recordTermsAcceptance weiter unten. Liegt bewusst in
    // USERS.sqlite statt in der Config, da es sich um eine PRO NUTZER
    // gespeicherte Zustimmung handelt und nicht um eine zentrale Einstellung.
    db.exec(`
        CREATE TABLE IF NOT EXISTS terms_acceptance (
            username TEXT PRIMARY KEY,
            accepted_at TEXT NOT NULL
        );
    `);

    // Kleine Schluessel/Wert-Tabelle fuer globale App-Angaben. Aktuell nur
    // "min_app_version": Mindestversion, die nach einem Pflichtupdate (GitHub-
    // Quelle) alle Instanzen haben muessen - aeltere Apps sperren sich dann.
    db.exec(`
        CREATE TABLE IF NOT EXISTS app_meta (
            key TEXT PRIMARY KEY,
            value TEXT
        );
    `);

        return db;
    } catch (err) {
        try { if (db) db.close(); } catch (closeErr) { /* Originalfehler behalten */ }
        throw err;
    } finally {
        releaseSchemaInitLock(schemaLockPath);
    }
}

// Traegt den aktuellen Zeitpunkt fuer einen Nutzer ein (Anlegen beim ersten
// Mal, sonst Aktualisieren - "INSERT ... ON CONFLICT DO UPDATE"). Wird sowohl
// unmittelbar beim App-Start als auch danach alle 5 Minuten aufgerufen (siehe
// main.js). Nutzernamen werden - wie bei den Schreibrechten - klein
// geschrieben gespeichert, da Windows nicht zwischen Gross-/Kleinschreibung
// unterscheidet. appVersion wird bei jedem Heartbeat mit aktualisiert, damit
// die Anmeldeliste im Admin Bereich immer die Version zeigt, mit der die
// jeweilige App-Instanz zuletzt tatsaechlich lief (nicht nur die beim allerersten
// Start dieses Nutzers installierte).
function recordUserHeartbeat(usersDb, username, appVersion) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) return;
        usersDb.prepare(`
            INSERT INTO user_sessions (username, last_seen, app_version) VALUES (?, ?, ?)
            ON CONFLICT(username) DO UPDATE SET last_seen = excluded.last_seen, app_version = excluded.app_version
        `).run(normalized, new Date().toISOString(), appVersion || null);
    }, `recordUserHeartbeat(${username})`);
}

// Liefert alle Nutzer samt letztem gesehenen Zeitpunkt, neueste zuerst - fuer
// die Anzeige im Admin Bereich. Ob ein Nutzer aktuell als "aktiv" (gruener
// Punkt) gilt, wird bewusst NICHT hier in der Datenbank gespeichert, sondern
// beim Anzeigen im Frontend anhand des Zeitabstands zu "jetzt" berechnet -
// sonst muesste dieses Feld staendig aktualisiert werden, nur damit ein
// Nutzer puenktlich als "nicht mehr aktiv" markiert wird, sobald er die App
// schliesst (was ohne explizites Abmelde-Ereignis gar nicht zuverlaessig
// erkennbar ist).
function getUserSessions(usersDb) {
    return withRetry(() => {
        return usersDb.prepare('SELECT username, last_seen, app_version FROM user_sessions ORDER BY last_seen DESC').all();
    }, 'getUserSessions');
}

// Einstellungen fuer Ausdruck und PDF (seit 4.3.1) als JSON in app_settings.
// null = noch nie gespeichert, dann gelten die Standardwerte aus main.js.
function getReportSettings(db) {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'report_settings'").get();
    if (!row) return null;
    try { return JSON.parse(row.value); } catch (err) { return null; }
}

function setReportSettings(db, settings) {
    return withRetry(() => {
        db.prepare(`
            INSERT INTO app_settings (key, value) VALUES ('report_settings', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(JSON.stringify(settings));
    }, 'setReportSettings');
}

// Bezeichnungen und Regeln der Textfelder in der Detailansicht (seit 4.4.0) als
// JSON in app_settings. null = noch nie gespeichert.
function getDetailFields(db) {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'detail_fields'").get();
    if (!row) return null;
    try { return JSON.parse(row.value); } catch (err) { return null; }
}

function setDetailFields(db, fields) {
    return withRetry(() => {
        db.prepare(`
            INSERT INTO app_settings (key, value) VALUES ('detail_fields', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(JSON.stringify(fields));
    }, 'setDetailFields');
}

// Stichwort-Markierung in "Alle Datensaetze" (seit 4.4.0 einstellbar): Wort im Titel
// eines offenen Arbeitsschritts. Aus, bis ein Admin ihn einschaltet.
function getTitleMarker(db) {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'title_marker'").get();
    try {
        const saved = JSON.parse(row.value);
        return { enabled: saved.enabled === true, word: String(saved.word || '') };
    } catch (err) {
        return { enabled: false, word: '' };
    }
}

function setTitleMarker(db, { enabled, word } = {}) {
    return withRetry(() => {
        const marker = { enabled: enabled === true, word: String(word || '').replace(/\s+/g, ' ').trim().slice(0, 40).trim() };
        if (marker.enabled && !marker.word) throw userError('Bitte ein Stichwort für die Markierung eingeben.');
        db.prepare(`
            INSERT INTO app_settings (key, value) VALUES ('title_marker', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(JSON.stringify(marker));
        return marker;
    }, 'setTitleMarker');
}

// "Master-Arbeitsschritte nur fuer Admins anzeigen" (seit 4.3.1), Standard aus.
function getHideMasterEntries(db) {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'hide_master_entries'").get();
    return !!row && row.value === '1';
}

function setHideMasterEntries(db, hide) {
    return withRetry(() => {
        db.prepare(`
            INSERT INTO app_settings (key, value) VALUES ('hide_master_entries', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(hide ? '1' : '0');
    }, 'setHideMasterEntries');
}

// "Master Status Verlauf nur fuer Teamleitung / Admin Level anzeigen" (seit 4.5.4), Standard aus.
function getHideMasterHistory(db) {
    const row = db.prepare("SELECT value FROM app_settings WHERE key = 'hide_master_history'").get();
    return !!row && row.value === '1';
}

function setHideMasterHistory(db, hide) {
    return withRetry(() => {
        db.prepare(`
            INSERT INTO app_settings (key, value) VALUES ('hide_master_history', ?)
            ON CONFLICT(key) DO UPDATE SET value = excluded.value
        `).run(hide ? '1' : '0');
    }, 'setHideMasterHistory');
}

// ==========================================
// VORLAGEN (seit 4.4.0)
// ==========================================
function listTemplates(db) {
    return withRetry(() => db.prepare('SELECT id, name FROM templates').all()
        .sort((a, b) => a.name.localeCompare(b.name, 'de', { numeric: true, sensitivity: 'base' })), 'listTemplates');
}

function getTemplate(db, id) {
    return withRetry(() => db.prepare('SELECT id, name, content FROM templates WHERE id = ?').get(id) || null, `getTemplate(${id})`);
}

// Der Name ist der Schluessel: Gibt es ihn schon (Gross-/Kleinschreibung egal,
// auch bei Umlauten), wird nur mit overwrite ersetzt, sonst { exists: true }.
function saveTemplate(db, { name, content, overwrite }) {
    return withRetry(() => db.transaction(() => {
        const key = name.toLocaleLowerCase('de');
        const existing = db.prepare('SELECT id, name FROM templates').all().find(t => t.name.toLocaleLowerCase('de') === key);
        const now = new Date().toISOString();
        if (!existing) {
            const info = db.prepare('INSERT INTO templates (name, content, updated_at) VALUES (?, ?, ?)').run(name, content, now);
            return { id: Number(info.lastInsertRowid) };
        }
        if (!overwrite) return { exists: true, id: existing.id, name: existing.name };
        db.prepare('UPDATE templates SET name = ?, content = ?, updated_at = ? WHERE id = ?').run(name, content, now, existing.id);
        return { id: existing.id };
    }).immediate(), 'saveTemplate');
}

function deleteTemplate(db, id) {
    return withRetry(() => ({ deleted: db.prepare('DELETE FROM templates WHERE id = ?').run(id).changes > 0 }), `deleteTemplate(${id})`);
}

// Mindestversion nach einem Pflichtupdate (GitHub-Quelle). Wird NUR erhoeht,
// nie gesenkt - sonst koennte ein alter Rechner die Sperre aufheben.
const MIN_VERSION_PATTERN = /^(\d+)\.(\d+)\.(\d+)$/;

function compareSemver(a, b) {
    const pa = MIN_VERSION_PATTERN.exec(a);
    const pb = MIN_VERSION_PATTERN.exec(b);
    if (!pa || !pb) return null;
    for (let i = 1; i <= 3; i++) {
        const diff = Number(pa[i]) - Number(pb[i]);
        if (diff !== 0) return diff > 0 ? 1 : -1;
    }
    return 0;
}

function getMinAppVersion(usersDb) {
    const row = usersDb.prepare("SELECT value FROM app_meta WHERE key = 'min_app_version'").get();
    return row && MIN_VERSION_PATTERN.test(String(row.value)) ? String(row.value) : null;
}

// Rueckgabe: true, wenn der Wert erhoeht wurde.
function raiseMinAppVersion(usersDb, version) {
    return withRetry(() => {
        if (!MIN_VERSION_PATTERN.test(String(version))) throw new Error('Ungültige Versionsnummer: ' + version);
        const apply = usersDb.transaction(() => {
            const current = getMinAppVersion(usersDb);
            if (current && compareSemver(version, current) !== 1) return false;
            usersDb.prepare(`
                INSERT INTO app_meta (key, value) VALUES ('min_app_version', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
            `).run(String(version));
            return true;
        });
        return apply.immediate();
    }, 'raiseMinAppVersion');
}

// Oeffnet eine VORHANDENE Datenbank, ohne ihr Schema anzufassen (im Gegensatz zu
// initDatabase/initUsersDatabase), und schliesst sie danach wieder. Bewusst nicht
// "readonly": So kann SQLite einen Abbruch der letzten Sitzung noch aufraeumen.
async function withExistingDatabase(dbPath, dbKey, use) {
    const handle = openEncryptedDatabase(dbPath, dbKey, { fileMustExist: true });
    try {
        return await use(handle);
    } finally {
        handle.close();
    }
}

// Prueft, ob der uebergebene Windows-Nutzer der Nutzungsvereinbarung (siehe
// termsModal im Frontend) bereits zugestimmt hat. Wird beim App-Start pro
// Nutzer einmalig geprueft - true nach der ersten Zustimmung, danach fuer
// immer (ausser die Zeile wird manuell aus der Datenbank entfernt).
// notBefore (optional, ISO-Zeitpunkt): Eine Zustimmung VOR diesem Zeitpunkt
// gilt als zur alten Fassung und damit als nicht erteilt - so muss nach einer
// Textaenderung jeder einmal neu zustimmen, ohne die Tabelle umzubauen.
// accepted_at und notBefore sind beide toISOString()-Werte (UTC), der
// Textvergleich ist damit auch ein zeitlicher.
function hasAcceptedTerms(usersDb, username, notBefore) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) return false;
        const row = usersDb.prepare('SELECT accepted_at FROM terms_acceptance WHERE username = ?').get(normalized);
        if (!row) return false;
        return !notBefore || String(row.accepted_at || '') >= notBefore;
    }, `hasAcceptedTerms(${username})`);
}

// Traegt die Zustimmung des Nutzers ein (Anlegen beim ersten Mal, sonst den
// Zeitpunkt aktualisieren, falls aus irgendeinem Grund erneut zugestimmt
// wird). Wird ausgeloest, sobald im termsModal auf "Einverstanden" geklickt
// wurde.
function recordTermsAcceptance(usersDb, username) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) return;
        usersDb.prepare(`
            INSERT INTO terms_acceptance (username, accepted_at) VALUES (?, ?)
            ON CONFLICT(username) DO UPDATE SET accepted_at = excluded.accepted_at
        `).run(normalized, new Date().toISOString());
    }, `recordTermsAcceptance(${username})`);
}

// ==========================================
// ZEITERFASSUNG (Beta, seit 3.25.0)
// ==========================================
// Legt bei Bedarf den ersten Abrechnungszeitraum an und gibt den offenen
// zurueck. Bewusst SYNCHRON gehalten, damit die Funktion auch innerhalb der
// (synchronen) withRetry-Callbacks der anderen Zeitfunktionen verwendbar ist -
// sonst koennte z.B. setTimeEntry() beim allerersten Buchen fehlschlagen,
// weil noch gar kein Zeitraum existiert.
function ensureOpenPeriodSync(db) {
    const selectOpen = db.prepare('SELECT * FROM time_periods WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1');
    const existing = selectOpen.get();
    if (existing) return existing;

    const now = new Date();
    const name = `Zeitraum ab ${String(now.getDate()).padStart(2, '0')}.${String(now.getMonth() + 1).padStart(2, '0')}.${now.getFullYear()}`;
    try {
        const info = db.prepare('INSERT INTO time_periods (name, started_at) VALUES (?, ?)').run(name, now.toISOString());
        return db.prepare('SELECT * FROM time_periods WHERE id = ?').get(info.lastInsertRowid);
    } catch (err) {
        // Eine andere App-Instanz kann exakt zwischen unserem SELECT und INSERT
        // bereits den offenen Zeitraum angelegt haben. Die UNIQUE-Constraint
        // macht diesen Race harmlos: Gewinner erneut lesen statt einen zweiten
        // offenen Zeitraum anzulegen oder einen Fehler anzuzeigen.
        if (err && String(err.code || '').startsWith('SQLITE_CONSTRAINT')) {
            const concurrent = selectOpen.get();
            if (concurrent) return concurrent;
        }
        throw err;
    }
}

// Liefert den aktuell offenen Abrechnungszeitraum und legt beim allerersten
// Aufruf automatisch einen an, damit nirgends im Code ein Sonderfall
// "noch kein Zeitraum vorhanden" behandelt werden muss.
function getOrCreateOpenPeriod(db) {
    return withRetry(() => ensureOpenPeriodSync(db), 'getOrCreateOpenPeriod');
}

function getTimePeriods(db) {
    return withRetry(() => {
        return db.prepare('SELECT * FROM time_periods ORDER BY id DESC').all();
    }, 'getTimePeriods');
}

// Schliesst den aktuell offenen Zeitraum ab und startet einen neuen. Ab
// diesem Moment sind alle Buchungen des alten Zeitraums schreibgeschuetzt
// (siehe isPeriodEditable) - sonst koennte sich eine bereits abgerechnete
// Summe nachtraeglich aendern.
function closeCurrentPeriodAndStartNew(db, closedBy, newName) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            const open = db.prepare('SELECT * FROM time_periods WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get();
            const now = new Date();
            if (open) {
                db.prepare('UPDATE time_periods SET closed_at = ?, closed_by = ? WHERE id = ?')
                    .run(now.toISOString(), normalizeUsername(closedBy), open.id);
            }
            const name = (newName || '').trim() ||
                `Zeitraum ab ${String(now.getDate()).padStart(2, '0')}.${String(now.getMonth() + 1).padStart(2, '0')}.${now.getFullYear()}`;
            const info = db.prepare('INSERT INTO time_periods (name, started_at) VALUES (?, ?)').run(name, now.toISOString());
            return db.prepare('SELECT * FROM time_periods WHERE id = ?').get(info.lastInsertRowid);
        });
        return txn();
    }, 'closeCurrentPeriodAndStartNew');
}

// Nur der aktuell offene Zeitraum darf bearbeitet werden - gilt bewusst auch
// fuer Admins, damit abgeschlossene Abrechnungen unveraenderlich bleiben.
function isPeriodEditable(db, periodId) {
    const row = db.prepare('SELECT closed_at FROM time_periods WHERE id = ?').get(periodId);
    return !!row && row.closed_at === null;
}

// ==========================================
// Einzelbuchungen (time_bookings, seit 3.44.0 Testphase)
// ==========================================
// Eine "Gruppe" = alle Einzelbuchungen eines Nutzers an einem Arbeitsschritt
// in einem Abrechnungszeitraum. Ihre Summe steht in genau EINER
// time_entries-Zeile (wie bisher), damit Auswertungen, Exporte, Slave-Summen
// und aeltere App-Versionen unveraendert funktionieren.

const MAX_BOOKING_MINUTES = 100000;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/;

function bookingGroupSum(db, entryId, username, periodId) {
    return db.prepare(`SELECT COALESCE(SUM(minutes), 0) AS total, COUNT(*) AS count FROM time_bookings
                       WHERE entry_id IS ? AND username = ? AND period_id = ?`).get(entryId, username, periodId);
}

// Gleicht eine Gruppe mit ihrer Summe in time_entries ab - noetig, weil
// aeltere App-Versionen (und Summen-Korrekturen) nur time_entries kennen:
//  - Summe ohne Einzelbuchungen  -> eine 'legacy'-Buchung ueber die Summe
//  - Summe weicht ab             -> 'correction'-Buchung ueber die Differenz
//  - Einzelbuchungen ohne Summe  -> Summe wurde entfernt, Buchungen auch
// Muss innerhalb einer Transaktion laufen.
function syncTimeBookingGroup(db, entryId, username, periodId) {
    const te = db.prepare('SELECT minutes, updated_at FROM time_entries WHERE entry_id IS ? AND username = ? AND period_id = ?')
        .get(entryId, username, periodId);
    const sum = bookingGroupSum(db, entryId, username, periodId);
    if (!te) {
        if (sum.count > 0) {
            db.prepare('DELETE FROM time_bookings WHERE entry_id IS ? AND username = ? AND period_id = ?').run(entryId, username, periodId);
        }
        return;
    }
    const diff = te.minutes - sum.total;
    if (diff !== 0) {
        db.prepare(`INSERT INTO time_bookings (entry_id, username, period_id, minutes, work_at, created_at, updated_at, source)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(entryId, username, periodId, diff, te.updated_at, te.updated_at, te.updated_at, sum.count === 0 ? 'legacy' : 'correction');
    }
}

// Alle Gruppen eines Nutzers (optional nur eines Arbeitsschritts) abgleichen.
function syncUserTimeBookings(db, username, entryId) {
    const byEntry = entryId !== undefined && entryId !== null;
    const groups = db.prepare(`
        SELECT entry_id, period_id FROM time_entries WHERE username = ? ${byEntry ? 'AND entry_id = ?' : ''}
        UNION
        SELECT entry_id, period_id FROM time_bookings WHERE username = ? ${byEntry ? 'AND entry_id = ?' : ''}
    `).all(...(byEntry ? [username, entryId, username, entryId] : [username, username]));
    groups.forEach(g => syncTimeBookingGroup(db, g.entry_id, username, g.period_id));
}

// Schreibt die Summe einer Gruppe nach time_entries (anlegen, aendern oder -
// bei 0 - entfernen). Negative Summen sind nicht erlaubt.
function recomputeTimeEntryAggregate(db, entryId, username, periodId) {
    const { total } = bookingGroupSum(db, entryId, username, periodId);
    if (total < 0) throw userError('Die Summe deiner Buchungen an diesem Arbeitsschritt darf nicht negativ werden.');
    if (total > MAX_BOOKING_MINUTES) throw userError('Unplausibel hoher Wert.');
    const existing = db.prepare('SELECT id FROM time_entries WHERE entry_id IS ? AND username = ? AND period_id = ?')
        .get(entryId, username, periodId);
    const now = new Date().toISOString();
    if (total === 0) {
        db.prepare('DELETE FROM time_bookings WHERE entry_id IS ? AND username = ? AND period_id = ?').run(entryId, username, periodId);
        if (existing) db.prepare('DELETE FROM time_entries WHERE id = ?').run(existing.id);
        return 0;
    }
    if (existing) {
        db.prepare('UPDATE time_entries SET minutes = ?, updated_at = ? WHERE id = ?').run(total, now, existing.id);
    } else {
        const entry = db.prepare('SELECT barcode, title FROM entries WHERE id = ?').get(entryId);
        db.prepare(`INSERT INTO time_entries (entry_id, username, period_id, minutes, barcode_snapshot, entry_title_snapshot, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
            .run(entryId, username, periodId, total, entry ? entry.barcode : null, entry ? entry.title : null, now, now);
    }
    return total;
}

function normalizeBookingMinutes(minutes) {
    const mins = Math.round(Number(minutes));
    if (!Number.isFinite(mins) || mins <= 0) throw userError('Bitte eine Zeit von mindestens 1 Minute eingeben.');
    if (mins > MAX_BOOKING_MINUTES) throw userError('Unplausibel hoher Wert.');
    return mins;
}

// workAt: vom Nutzer gewaehlter Zeitstempel (UTC-ISO). Nicht in der Zukunft
// (5 Minuten Toleranz fuer abweichende Uhren) und nicht vor dem Jahr 2000.
function normalizeWorkAt(workAt) {
    if (typeof workAt !== 'string' || !ISO_TIMESTAMP_RE.test(workAt) || isNaN(new Date(workAt).getTime())) {
        throw userError('Ungültiger Zeitstempel für die Buchung.');
    }
    const ms = new Date(workAt).getTime();
    if (ms > Date.now() + 5 * 60 * 1000) throw userError('Der Zeitstempel der Buchung darf nicht in der Zukunft liegen.');
    if (ms < Date.UTC(2000, 0, 1)) throw userError('Ungültiger Zeitstempel für die Buchung.');
    return new Date(ms).toISOString();
}

// Der Zeitstempel bestimmt, in welchen Abrechnungszeitraum eine Buchung
// gehoert. Gebucht wird immer in den offenen Zeitraum - ein Zeitstempel vor
// dessen Beginn (= Ende des zuletzt abgeschlossenen Zeitraums) laege in einem
// bereits abgerechneten Zeitraum und wird deshalb abgelehnt. Solange noch kein
// Zeitraum abgeschlossen ist, gibt es keine Untergrenze (null).
function getBookableFrom(db) {
    const row = db.prepare('SELECT MAX(closed_at) AS closed FROM time_periods WHERE closed_at IS NOT NULL').get();
    return row && row.closed ? row.closed : null;
}

function formatIsoForMessage(iso) {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return String(iso);
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function assertWorkAtBookable(db, workAt) {
    const bookableFrom = getBookableFrom(db);
    if (!bookableFrom || workAt >= bookableFrom) return;
    const closed = db.prepare(`SELECT name FROM time_periods
                               WHERE closed_at IS NOT NULL AND started_at <= ? AND closed_at > ?
                               ORDER BY id DESC LIMIT 1`).get(workAt, workAt);
    throw userError((closed
        ? `Der Zeitstempel liegt im abgeschlossenen Abrechnungszeitraum „${closed.name}“ - dafür kann nicht mehr gebucht werden.`
        : 'Der Zeitstempel liegt vor dem laufenden Abrechnungszeitraum - dafür kann nicht mehr gebucht werden.')
        + ` Frühester möglicher Zeitstempel: ${formatIsoForMessage(bookableFrom)}.`);
}

function loadOwnBooking(db, id, username) {
    const row = db.prepare('SELECT * FROM time_bookings WHERE id = ?').get(id);
    if (!row) throw userError('Buchung nicht gefunden (evtl. bereits entfernt).');
    if (row.username !== username) throw userError('Diese Buchung gehört einem anderen Nutzer.');
    if (!isPeriodEditable(db, row.period_id)) {
        throw userError('Dieser Abrechnungszeitraum ist abgeschlossen und kann nicht mehr geändert werden.');
    }
    return row;
}

// Eigene Einzelbuchungen an EINEM Arbeitsschritt (alle Abrechnungszeitraeume).
function getOwnEntryBookings(db, entryId, username) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) throw userError('Kein Nutzername angegeben.');
        const txn = db.transaction(() => {
            syncUserTimeBookings(db, normalized, entryId);
            const openPeriod = db.prepare('SELECT id, name FROM time_periods WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get() || null;
            const rows = db.prepare(`
                SELECT tb.id, tb.minutes, tb.work_at, tb.created_at, tb.updated_at, tb.source, tb.period_id,
                       tp.name AS period_name, (tp.closed_at IS NULL) AS period_open
                FROM time_bookings tb
                LEFT JOIN time_periods tp ON tp.id = tb.period_id
                WHERE tb.entry_id = ? AND tb.username = ?
                ORDER BY tb.work_at DESC, tb.id DESC
            `).all(entryId, normalized);
            const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
            const openPeriodMinutes = openPeriod ? rows.filter(r => r.period_id === openPeriod.id).reduce((sum, r) => sum + r.minutes, 0) : 0;
            return { rows, totalMinutes, openPeriodMinutes, openPeriod, bookableFrom: getBookableFrom(db) };
        });
        return txn.immediate();
    }, `getOwnEntryBookings(${entryId})`);
}

// Neue Einzelbuchung im OFFENEN Abrechnungszeitraum. workAt nur, wenn der
// Admin "Zeitstempel manuell waehlen" aktiviert hat (prueft main.js) - sonst
// ist der Zeitstempel der Buchung der Zeitpunkt der Erfassung.
function addOwnTimeBooking(db, { entryId, username, minutes, workAt }) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) throw userError('Kein Nutzername angegeben.');
        const mins = normalizeBookingMinutes(minutes);
        const now = new Date().toISOString();
        const work = workAt ? normalizeWorkAt(workAt) : now;
        const txn = db.transaction(() => {
            const entry = db.prepare('SELECT id FROM entries WHERE id = ?').get(entryId);
            if (!entry) throw userError('Arbeitsschritt wurde nicht gefunden oder zwischenzeitlich gelöscht.');
            const period = ensureOpenPeriodSync(db);
            assertWorkAtBookable(db, work);
            syncTimeBookingGroup(db, entryId, normalized, period.id);
            const id = db.prepare(`INSERT INTO time_bookings (entry_id, username, period_id, minutes, work_at, created_at, updated_at, source)
                                   VALUES (?, ?, ?, ?, ?, ?, ?, 'booking')`)
                .run(entryId, normalized, period.id, mins, work, now, now).lastInsertRowid;
            const total = recomputeTimeEntryAggregate(db, entryId, normalized, period.id);
            return { id, minutes: mins, work_at: work, periodMinutes: total };
        });
        return txn.immediate();
    }, 'addOwnTimeBooking');
}

// Eigene Einzelbuchung aendern (Minuten, optional Zeitstempel - workAt
// undefined laesst ihn unveraendert). Nur im offenen Abrechnungszeitraum.
function updateOwnTimeBooking(db, { id, username, minutes, workAt }) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const mins = normalizeBookingMinutes(minutes);
        const work = workAt ? normalizeWorkAt(workAt) : null;
        const txn = db.transaction(() => {
            const row = loadOwnBooking(db, id, normalized);
            // Nur ein GEAENDERTER Zeitstempel wird geprueft - aeltere Buchungen
            // bleiben so auch dann aenderbar, wenn ihr Zeitstempel (noch vor
            // dieser Pruefung erfasst) vor dem laufenden Zeitraum liegt.
            if (work && work !== row.work_at) assertWorkAtBookable(db, work);
            syncTimeBookingGroup(db, row.entry_id, normalized, row.period_id);
            if (!db.prepare('SELECT 1 FROM time_bookings WHERE id = ?').get(id)) {
                throw userError('Buchung nicht gefunden (evtl. bereits entfernt).');
            }
            db.prepare('UPDATE time_bookings SET minutes = ?, work_at = COALESCE(?, work_at), updated_at = ? WHERE id = ?')
                .run(mins, work, new Date().toISOString(), id);
            const total = recomputeTimeEntryAggregate(db, row.entry_id, normalized, row.period_id);
            return { id, minutes: mins, periodMinutes: total };
        });
        return txn.immediate();
    }, `updateOwnTimeBooking(${id})`);
}

function deleteOwnTimeBooking(db, { id, username }) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const txn = db.transaction(() => {
            const row = loadOwnBooking(db, id, normalized);
            syncTimeBookingGroup(db, row.entry_id, normalized, row.period_id);
            db.prepare('DELETE FROM time_bookings WHERE id = ?').run(id);
            const total = recomputeTimeEntryAggregate(db, row.entry_id, normalized, row.period_id);
            return { deleted: true, periodMinutes: total };
        });
        return txn.immediate();
    }, `deleteOwnTimeBooking(${id})`);
}

// "Meine Zeiten" nach Kalenderzeitraum: eigene Einzelbuchungen, deren
// Zeitstempel (work_at) im Bereich [fromIso, toIso) liegt - ueber alle
// Abrechnungszeitraeume hinweg.
function getOwnTimeBookingsInRange(db, username, fromIso, toIso) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!ISO_TIMESTAMP_RE.test(String(fromIso)) || !ISO_TIMESTAMP_RE.test(String(toIso))) throw userError('Ungültiger Kalenderzeitraum.');
        if (fromIso >= toIso) throw userError('Das Startdatum muss vor dem Enddatum liegen.');
        const txn = db.transaction(() => {
            syncUserTimeBookings(db, normalized);
            const rows = db.prepare(`${BOOKING_LIST_SELECT}
                WHERE tb.username = ? AND tb.work_at >= ? AND tb.work_at < ?
                ORDER BY tb.work_at DESC, tb.id DESC
            `).all(normalized, fromIso, toIso);
            const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
            return { rows, totalMinutes };
        });
        return txn.immediate();
    }, 'getOwnTimeBookingsInRange');
}

// Gemeinsame Abfrage fuer das Fenster "Zeiten" (Kalender- und
// Abrechnungszeitraum): Einzelbuchungen mit Barcode/Arbeitsschritt und dem
// Zustand ihres Abrechnungszeitraums.
const BOOKING_LIST_SELECT = `
    SELECT tb.id, tb.entry_id, tb.minutes, tb.work_at, tb.created_at, tb.updated_at, tb.source, tb.period_id,
           tp.name AS period_name, (tp.closed_at IS NULL) AS period_open,
           COALESCE(e.barcode, te.barcode_snapshot) AS barcode,
           COALESCE(e.title, te.entry_title_snapshot) AS title,
           (e.id IS NULL) AS entry_deleted
    FROM time_bookings tb
    LEFT JOIN entries e ON e.id = tb.entry_id
    LEFT JOIN time_entries te ON te.entry_id IS tb.entry_id AND te.username = tb.username AND te.period_id = tb.period_id
    LEFT JOIN time_periods tp ON tp.id = tb.period_id`;

// Fenster "Zeiten" nach Abrechnungszeitraum: alle Einzelbuchungen eines
// Nutzers in diesem Zeitraum (ohne periodId der offene). Dank
// assertWorkAtBookable liegt der Zeitstempel jeder neuen Buchung im Zeitraum.
function getOwnTimeBookingsForPeriod(db, username, periodId) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) throw userError('Kein Nutzername angegeben.');
        const txn = db.transaction(() => {
            const pid = periodId || ensureOpenPeriodSync(db).id;
            syncUserTimeBookings(db, normalized);
            const rows = db.prepare(`${BOOKING_LIST_SELECT}
                WHERE tb.username = ? AND tb.period_id = ?
                ORDER BY tb.work_at DESC, tb.id DESC
            `).all(normalized, pid);
            const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
            return { rows, totalMinutes, editable: isPeriodEditable(db, pid), periodId: pid };
        });
        return txn.immediate();
    }, 'getOwnTimeBookingsForPeriod');
}

// Setzt die Zeit eines Nutzers fuer einen Arbeitsschritt im OFFENEN Zeitraum.
// minutes <= 0 loescht die Buchung wieder, damit "Meine Zeiten" nicht mit
// Nullzeilen volllaeuft. targetUsername erlaubt einem Admin, fremde Zeiten zu
// korrigieren - die Berechtigungspruefung passiert in main.js.
function setTimeEntry(db, { entryId, username, minutes }) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        if (!normalized) throw userError('Kein Nutzername angegeben.');

        const period = ensureOpenPeriodSync(db);

        const mins = Math.round(Number(minutes) || 0);
        if (mins <= 0) {
            db.prepare('DELETE FROM time_entries WHERE entry_id = ? AND username = ? AND period_id = ?')
                .run(entryId, normalized, period.id);
            db.prepare('DELETE FROM time_bookings WHERE entry_id IS ? AND username = ? AND period_id = ?')
                .run(entryId, normalized, period.id);
            return { deleted: true, minutes: 0 };
        }
        if (mins > 100000) throw userError('Unplausibel hoher Wert.');

        const entry = db.prepare('SELECT barcode, title FROM entries WHERE id = ?').get(entryId);
        if (!entry) {
            // Kein verwaister neuer Zeiteintrag, falls ein Arbeitsschritt zwischen
            // Anzeige und Speichern von einem anderen Nutzer geloescht wurde oder
            // eine manipulierte/stale IPC-Anfrage eine unbekannte ID liefert.
            throw userError('Arbeitsschritt wurde nicht gefunden oder zwischenzeitlich gelöscht.');
        }
        const now = new Date().toISOString();
        db.prepare(`
            INSERT INTO time_entries (entry_id, username, period_id, minutes, barcode_snapshot, entry_title_snapshot, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(entry_id, username, period_id) DO UPDATE SET
                minutes = excluded.minutes,
                updated_at = excluded.updated_at
        `).run(entryId, normalized, period.id, mins, entry.barcode, entry.title, now, now);
        // Einzelbuchungen an die neue Summe angleichen ('correction'/'legacy').
        syncTimeBookingGroup(db, entryId, normalized, period.id);

        return { deleted: false, minutes: mins };
    }, 'setTimeEntry');
}

// Eigene Zeit fuer EINEN Arbeitsschritt im offenen Zeitraum - fuer die
// Anzeige direkt am Arbeitsschritt.
function getOwnTimeForEntry(db, entryId, username) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const period = db.prepare('SELECT id FROM time_periods WHERE closed_at IS NULL ORDER BY id DESC LIMIT 1').get();
        if (!period) return { minutes: 0 };
        const row = db.prepare('SELECT minutes FROM time_entries WHERE entry_id = ? AND username = ? AND period_id = ?')
            .get(entryId, normalized, period.id);
        return { minutes: row ? row.minutes : 0 };
    }, 'getOwnTimeForEntry');
}

// Alle eigenen Buchungen eines Zeitraums ueber alle Barcodes hinweg
// ("Meine Zeiten"). Fehlt periodId, wird der offene Zeitraum genommen.
// COALESCE: bei geloeschten Arbeitsschritten greifen die Snapshot-Werte.
function getOwnTimeEntries(db, username, periodId) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        // Ohne ausdruecklich gewaehlten Zeitraum immer den offenen nehmen (und
        // beim allerersten Mal anlegen) - sonst meldete die Ansicht faelschlich
        // "abgeschlossen", solange noch nie ein Zeitraum existierte.
        const pid = periodId || ensureOpenPeriodSync(db).id;
        const rows = db.prepare(`
            SELECT te.id, te.entry_id, te.minutes, te.created_at, te.updated_at,
                   COALESCE(e.barcode, te.barcode_snapshot) AS barcode,
                   COALESCE(e.title, te.entry_title_snapshot) AS title,
                   (e.id IS NULL) AS entry_deleted
            FROM time_entries te
            LEFT JOIN entries e ON e.id = te.entry_id
            WHERE te.username = ? AND te.period_id = ?
            ORDER BY barcode ASC, title ASC
        `).all(normalized, pid);
        const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
        return { rows, totalMinutes, editable: isPeriodEditable(db, pid), periodId: pid };
    }, 'getOwnTimeEntries');
}

// "Meine Zeiten" nach Kalenderzeitraum (seit 3.43.0): alle eigenen Buchungen,
// deren letzte Aenderung (updated_at) im Bereich [fromIso, toIso) liegt -
// UEBER ALLE Abrechnungszeitraeume hinweg. Eine Buchung ist je Arbeitsschritt
// und Abrechnungszeitraum EINE Zeile, deren Minuten beim erneuten Erfassen
// ersetzt werden; ihr Datum ist deshalb der Zeitpunkt der letzten Aenderung.
// Die Grenzen kommen bereits als UTC-ISO-Zeitpunkte aus dem Renderer (lokale
// Tagesgrenzen dort umgerechnet), updated_at wird ueberall per toISOString()
// geschrieben - der Textvergleich ist damit ein korrekter Zeitvergleich.
// Je Zeile wird mitgeliefert, ob ihr Abrechnungszeitraum noch offen ist
// (nur dann darf sie geaendert werden, siehe isPeriodEditable).
function getOwnTimeEntriesInRange(db, username, fromIso, toIso) {
    return withRetry(() => {
        const normalized = normalizeUsername(username);
        const isIso = (v) => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{3})?Z$/.test(v);
        if (!isIso(fromIso) || !isIso(toIso)) throw userError('Ungültiger Kalenderzeitraum.');
        if (fromIso >= toIso) throw userError('Das Startdatum muss vor dem Enddatum liegen.');
        const rows = db.prepare(`
            SELECT te.id, te.entry_id, te.minutes, te.created_at, te.updated_at, te.period_id,
                   tp.name AS period_name,
                   (tp.closed_at IS NULL) AS period_open,
                   COALESCE(e.barcode, te.barcode_snapshot) AS barcode,
                   COALESCE(e.title, te.entry_title_snapshot) AS title,
                   (e.id IS NULL) AS entry_deleted
            FROM time_entries te
            LEFT JOIN entries e ON e.id = te.entry_id
            LEFT JOIN time_periods tp ON tp.id = te.period_id
            WHERE te.username = ? AND te.updated_at >= ? AND te.updated_at < ?
            ORDER BY te.updated_at DESC, te.id DESC
        `).all(normalized, fromIso, toIso);
        const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
        return { rows, totalMinutes };
    }, 'getOwnTimeEntriesInRange');
}

// Admin-Sicht "Zeiten" (Auswahl eines Nutzers): alle Nutzernamen, fuer die
// es ueberhaupt Zeiten gibt - Summen und Einzelbuchungen, alle Zeitraeume.
function listTimeUsernames(db) {
    return withRetry(() => db.prepare(`
        SELECT username FROM time_entries
        UNION
        SELECT username FROM time_bookings
        ORDER BY username ASC
    `).all().map(r => r.username), 'listTimeUsernames');
}

// Admin-Sicht: Summe je Nutzer fuer einen Zeitraum, plus Gesamtsumme.
function getTimeSummaryByUser(db, periodId) {
    return withRetry(() => {
        const pid = periodId || ensureOpenPeriodSync(db).id;
        const rows = db.prepare(`
            SELECT username, SUM(minutes) AS total_minutes, COUNT(*) AS entry_count
            FROM time_entries WHERE period_id = ?
            GROUP BY username ORDER BY total_minutes DESC
        `).all(pid);
        const totalMinutes = rows.reduce((sum, r) => sum + r.total_minutes, 0);
        return { rows, totalMinutes, periodId: pid, editable: isPeriodEditable(db, pid) };
    }, 'getTimeSummaryByUser');
}

// Admin-Sicht: alle Einzelbuchungen eines Zeitraums (optional auf einen
// Nutzer eingegrenzt) - Grundlage fuer die Detailansicht und den CSV-Export.
function getAllTimeEntries(db, periodId, username) {
    return withRetry(() => {
        const pid = periodId || ensureOpenPeriodSync(db).id;
        const normalized = username ? normalizeUsername(username) : null;
        const rows = db.prepare(`
            SELECT te.id, te.entry_id, te.username, te.minutes, te.updated_at,
                   COALESCE(e.barcode, te.barcode_snapshot) AS barcode,
                   COALESCE(e.title, te.entry_title_snapshot) AS title,
                   (e.id IS NULL) AS entry_deleted,
                   d.feld9 AS feld9
            FROM time_entries te
            LEFT JOIN entries e ON e.id = te.entry_id
            LEFT JOIN datasets d ON d.barcode = COALESCE(e.barcode, te.barcode_snapshot)
            WHERE te.period_id = ? ${normalized ? 'AND te.username = ?' : ''}
            ORDER BY te.username ASC, barcode ASC, title ASC
        `).all(...(normalized ? [pid, normalized] : [pid]));
        const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
        return { rows, totalMinutes, periodId: pid, editable: isPeriodEditable(db, pid) };
    }, 'getAllTimeEntries');
}

// CSV-Export "Detail" (Admin): alle Einzelbuchungen ALLER Nutzer eines
// Zeitraums mit Zeitstempel (work_at), Erfassung (created_at) und letzter
// Aenderung (updated_at). Vorher werden alle Gruppen des Zeitraums mit ihren
// Summen abgeglichen (bisherige Erfassung/Korrektur), damit die Summe der
// Zeilen exakt der Summe in time_entries entspricht.
function getAllTimeBookingsForPeriod(db, periodId) {
    return withRetry(() => {
        const txn = db.transaction(() => {
            const pid = periodId || ensureOpenPeriodSync(db).id;
            db.prepare(`
                SELECT entry_id, username FROM time_entries WHERE period_id = ?
                UNION
                SELECT entry_id, username FROM time_bookings WHERE period_id = ?
            `).all(pid, pid).forEach(g => syncTimeBookingGroup(db, g.entry_id, g.username, pid));
            const rows = db.prepare(`
                SELECT tb.id, tb.entry_id, tb.username, tb.minutes, tb.work_at, tb.created_at, tb.updated_at, tb.source,
                       COALESCE(e.barcode, te.barcode_snapshot) AS barcode,
                       COALESCE(e.title, te.entry_title_snapshot) AS title,
                       (e.id IS NULL) AS entry_deleted,
                       d.feld9 AS feld9
                FROM time_bookings tb
                LEFT JOIN entries e ON e.id = tb.entry_id
                LEFT JOIN time_entries te ON te.entry_id IS tb.entry_id AND te.username = tb.username AND te.period_id = tb.period_id
                LEFT JOIN datasets d ON d.barcode = COALESCE(e.barcode, te.barcode_snapshot)
                WHERE tb.period_id = ?
                ORDER BY tb.username ASC, tb.work_at ASC, tb.id ASC
            `).all(pid);
            const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
            return { rows, totalMinutes, periodId: pid };
        });
        return txn.immediate();
    }, 'getAllTimeBookingsForPeriod');
}

// Direktes Aendern/Loeschen einer einzelnen Buchung ueber ihre ID - wird von
// "Meine Zeiten" und der Admin-Korrektur genutzt. Nur im offenen Zeitraum
// erlaubt (siehe isPeriodEditable).
function updateTimeEntryById(db, id, minutes) {
    return withRetry(() => {
        const row = db.prepare('SELECT * FROM time_entries WHERE id = ?').get(id);
        if (!row) throw userError('Buchung nicht gefunden.');
        if (!isPeriodEditable(db, row.period_id)) {
            throw userError('Dieser Abrechnungszeitraum ist abgeschlossen und kann nicht mehr geändert werden.');
        }
        const mins = Math.round(Number(minutes) || 0);
        if (mins > 100000) throw userError('Unplausibel hoher Wert.');
        // Summe direkt aendern (Admin-Korrektur, "Meine Zeiten" nach
        // Abrechnungszeitraum): vorhandene Abweichungen zuerst als Buchung
        // uebernehmen, dann die Differenz als 'correction'-Buchung festhalten.
        const txn = db.transaction(() => {
            syncTimeBookingGroup(db, row.entry_id, row.username, row.period_id);
            if (mins <= 0) {
                db.prepare('DELETE FROM time_entries WHERE id = ?').run(id);
                db.prepare('DELETE FROM time_bookings WHERE entry_id IS ? AND username = ? AND period_id = ?')
                    .run(row.entry_id, row.username, row.period_id);
                return { deleted: true, minutes: 0 };
            }
            db.prepare('UPDATE time_entries SET minutes = ?, updated_at = ? WHERE id = ?')
                .run(mins, new Date().toISOString(), id);
            syncTimeBookingGroup(db, row.entry_id, row.username, row.period_id);
            return { deleted: false, minutes: mins };
        });
        return txn.immediate();
    }, 'updateTimeEntryById');
}

// Ausdrueckliches Entfernen einer einzelnen Buchung (Admin, siehe
// Arbeitsschritt-Zeitmodal) - im Unterschied zu updateTimeEntryById(..., 0)
// eine eigene, klar benannte Aktion fuer den "komplett entfernen"-Button.
// Nur im offenen Zeitraum erlaubt (siehe isPeriodEditable), damit
// abgeschlossene Abrechnungen unveraendert bleiben - auch fuer Admins.
function deleteTimeEntryById(db, id) {
    return withRetry(() => {
        const row = db.prepare('SELECT entry_id, username, period_id FROM time_entries WHERE id = ?').get(id);
        if (!row) throw userError('Buchung nicht gefunden.');
        if (!isPeriodEditable(db, row.period_id)) {
            throw userError('Dieser Abrechnungszeitraum ist abgeschlossen und kann nicht mehr geändert werden.');
        }
        db.transaction(() => {
            db.prepare('DELETE FROM time_entries WHERE id = ?').run(id);
            db.prepare('DELETE FROM time_bookings WHERE entry_id IS ? AND username = ? AND period_id = ?')
                .run(row.entry_id, row.username, row.period_id);
        }).immediate();
        return { deleted: true };
    }, 'deleteTimeEntryById');
}

// Admin-Sicht: Gesamtzeit (alle Nutzer, alle Abrechnungszeitraeume) fuer
// mehrere Arbeitsschritte auf einen Schlag - fuer die Zeit-Buttons an den
// Arbeitsschritten im Datensatz (ein Aufruf statt einem je Arbeitsschritt).
// Bewusst UEBER ALLE Zeitraeume summiert, siehe getAllDatasets/total_minutes
// fuer dieselbe Begruendung auf Barcode-Ebene.
function getTotalTimeForEntries(db, entryIds) {
    return withRetry(() => {
        const ids = [...new Set((entryIds || []).map(id => parseInt(id, 10)).filter(Number.isInteger))];
        if (ids.length === 0) return { rows: [] };
        const placeholders = ids.map(() => '?').join(',');
        const rows = db.prepare(`
            SELECT entry_id, SUM(minutes) AS total_minutes
            FROM time_entries
            WHERE entry_id IN (${placeholders})
            GROUP BY entry_id
        `).all(...ids);
        return { rows };
    }, 'getTotalTimeForEntries');
}

// Admin-Sicht: alle Einzelbuchungen EINES Arbeitsschritts mit Nutzer und
// Zeitstempel - Grundlage fuer das Zeitmodal am Arbeitsschritt. onlyPeriodId
// grenzt auf einen Zeitraum ein (Checkbox "nur dieser Buchungszeitraum"),
// ohne Angabe werden alle Zeitraeume zusammen geliefert.
function getEntryTimeBookings(db, entryId, onlyPeriodId) {
    return withRetry(() => {
        const rows = db.prepare(`
            SELECT te.id, te.username, te.minutes, te.updated_at, te.period_id,
                   tp.name AS period_name, tp.closed_at AS period_closed_at
            FROM time_entries te
            JOIN time_periods tp ON tp.id = te.period_id
            WHERE te.entry_id = ? ${onlyPeriodId ? 'AND te.period_id = ?' : ''}
            ORDER BY te.updated_at DESC
        `).all(...(onlyPeriodId ? [entryId, onlyPeriodId] : [entryId]));
        const totalMinutes = rows.reduce((sum, r) => sum + r.minutes, 0);
        return { rows, totalMinutes };
    }, 'getEntryTimeBookings');
}

// Loescht einen ABGESCHLOSSENEN Abrechnungszeitraum samt seiner Buchungen.
// Der laufende Zeitraum laesst sich bewusst NICHT loeschen - sonst waere von
// einem Moment auf den anderen unklar, wohin gerade gebucht wird. Rueckgabe
// enthaelt die Anzahl geloeschter Buchungen fuer die Rueckmeldung im Fenster.
function deleteTimePeriod(db, periodId) {
    return withRetry(() => {
        const period = db.prepare('SELECT * FROM time_periods WHERE id = ?').get(periodId);
        if (!period) throw userError('Abrechnungszeitraum nicht gefunden.');
        if (period.closed_at === null) {
            throw userError('Der laufende Abrechnungszeitraum kann nicht gelöscht werden. Schließe ihn zuerst ab.');
        }
        const txn = db.transaction(() => {
            const info = db.prepare('DELETE FROM time_entries WHERE period_id = ?').run(periodId);
            db.prepare('DELETE FROM time_bookings WHERE period_id = ?').run(periodId);
            db.prepare('DELETE FROM time_periods WHERE id = ?').run(periodId);
            return info.changes;
        });
        const deletedEntries = txn();
        return { name: period.name, deletedEntries };
    }, 'deleteTimePeriod');
}

// ==========================================
// PAPIERKORB UND BARCODE-AENDERUNG (Logik in trash.js)
// ==========================================
function listTrash(db) {
    return withRetry(() => trash.list(db), 'listTrash');
}

function countTrash(db) {
    return withRetry(() => trash.count(db), 'countTrash');
}

function followRename(db, barcode, sinceMarker) {
    return withRetry(() => trash.followRename(db, barcode, sinceMarker), `followRename(${barcode})`);
}

function findTrashedDatasets(db, barcode) {
    return withRetry(() => trash.findDatasets(db, barcode), `findTrashedDatasets(${barcode})`);
}

function getTrashStoredNames(db) {
    return withRetry(() => trash.storedNames(db), 'getTrashStoredNames');
}

function restoreTrash(db, id, options) {
    return withRetry(() => db.transaction(
        () => trash.restore(db, id, { ...options, reconcile: reconcileMasterGroups })
    ).immediate(), `restoreTrash(${id})`);
}

function purgeTrash(db, id) {
    return withRetry(() => db.transaction(() => trash.purge(db, id)).immediate(), `purgeTrash(${id})`);
}

// quick (Programmstart): bei gesperrter Datenbank sofort aufgeben statt das
// Programm anzuhalten.
async function purgeExpiredTrash(db, { quick = false } = {}) {
    // Ohne Abgelaufenes keine Schreibsperre.
    const run = () => trash.hasExpired(db)
        ? db.transaction(() => trash.purgeExpired(db)).immediate()
        : [];
    if (!quick) return withRetry(run, 'purgeExpiredTrash');
    db.pragma('busy_timeout = 250');
    try {
        return run();
    } finally {
        db.pragma(`busy_timeout = ${BUSY_TIMEOUT_MS}`);
    }
}

function renameBarcode(db, oldBarcode, newBarcode, options) {
    return withRetry(() => db.transaction(
        () => trash.renameBarcode(db, oldBarcode, newBarcode, options)
    ).immediate(), `renameBarcode(${oldBarcode} -> ${newBarcode})`);
}

// ---------- Messwerte ueber mehrere Anlagen (Logik in measurementExport.js) ----------
function getMeasurementTemplates(db) {
    return withRetry(() => measurementExport.listTemplates(db), 'getMeasurementTemplates');
}

function getMeasurementReport(db, filter) {
    return withRetry(() => measurementExport.buildReport(db, filter), 'getMeasurementReport');
}

module.exports = {
    getTitleMarker,
    setTitleMarker,
    getMeasurementTemplates,
    getMeasurementReport,
    setDatasetsArchived,
    listTrash,
    countTrash,
    findTrashedDatasets,
    getTrashStoredNames,
    restoreTrash,
    purgeTrash,
    purgeExpiredTrash,
    renameBarcode,
    followRename,
    listTimeUsernames,
    getOwnEntryBookings,
    addOwnTimeBooking,
    updateOwnTimeBooking,
    deleteOwnTimeBooking,
    getOwnTimeBookingsInRange,
    getOwnTimeBookingsForPeriod,
    getAllTimeBookingsForPeriod,
    isPlaintextDatabaseFile,
    verifyEncryptedDatabase,
    encryptPlainDatabaseInPlace,
    createEncryptedMigrationBackup,
    backupEncryptedDatabase,
    initDatabase,
    getDataset,
    getAllBarcodes,
    getEntryById,
    getAllDatasets,
    upsertStammdaten,
    deleteDataset,
    addEntry,
    updateEntry,
    getStatusHistory,
    getLatestActivityForBarcode,
    addStatusHistory,
    updateEntryTargetMinutes,
    getStammdatenHistory,
    addStammdatenHistory,
    getAttachments,
    getAttachmentById,
    getAttachmentsForBarcode,
    getAllAttachmentsWithContext,
    addAttachment,
    deleteAttachment,
    deleteEntry,
    deleteAllEntriesForBarcode,
    replaceEntriesWithImport,
    upsertStammdatenMerge,
    getAllDataForExport,
    reorderEntries,
    importEntries,
    getStatusOptions,
    getStammdatenFieldSettings,
    getReportSettings,
    setReportSettings,
    getHideMasterEntries,
    setHideMasterEntries,
    getHideMasterHistory,
    setHideMasterHistory,
    getDetailFields,
    parseMeasurements,
    normalizeMeasurements,
    setDetailFields,
    listTemplates,
    getTemplate,
    saveTemplate,
    deleteTemplate,
    updateStammdatenFieldSettings,
    addStatusOption,
    renameStatusOption,
    deleteStatusOption,
    getGlobalActivity,
    updateStatusAppearance,
    updateStatusFlags,
    setMasterDoneStatus,
    setStatusShowInMasterHistory,
    setStatusVisibility,
    getMasterStatusEntries,
    withRetry,
    wrapDbKey,
    unwrapDbKey,
    initAccountsDatabase,
    getAccount,
    listAccountsSafe,
    listAccountRows,
    countAccounts,
    createAccount,
    updateAccountPassword,
    restoreAccountPassword,
    setAccountCanWrite,
    setAccountIsAdmin,
    deleteAccount,
    backupAccountsDatabase,
    initChatDatabase,
    getChatMessages,
    addChatMessage,
    clearChat,
    getDirectMessages,
    getDirectOverview,
    getUnreadDirect,
    addDirectMessage,
    markDirectRead,
    clearDirectChat,
    deleteDirectChatsOfUser,
    initUsersDatabase,
    recordUserHeartbeat,
    getUserSessions,
    getMinAppVersion,
    raiseMinAppVersion,
    withExistingDatabase,
    hasAcceptedTerms,
    recordTermsAcceptance,
    getOrCreateOpenPeriod,
    getTimePeriods,
    closeCurrentPeriodAndStartNew,
    setTimeEntry,
    getOwnTimeForEntry,
    getOwnTimeEntries,
    getOwnTimeEntriesInRange,
    getTimeSummaryByUser,
    getAllTimeEntries,
    updateTimeEntryById,
    deleteTimeEntryById,
    getTotalTimeForEntries,
    getEntryTimeBookings,
    deleteTimePeriod
};
