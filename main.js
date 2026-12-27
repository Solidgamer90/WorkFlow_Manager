// WorkFlow Manager – Copyright © 2026 Solidgamer90. MIT-Lizenz, siehe LICENSE.
const { app, BrowserWindow, ipcMain, dialog, shell, Menu, safeStorage, net, screen } = require('electron');
const path = require('path');
const { createChatNotice } = require('./chatNotice.js');
const { attachCloseGuard } = require('./closeGuard.js');
const { toCsv: measurementsToCsv, csvCell } = require('./measurementExport.js');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
// db.js wird bewusst erst im kontrollierten App-Start geladen. So kann ein
// fehlendes oder nicht zur installierten Electron-Version passendes natives
// SQLCipher-Binding als verstaendlicher Startfehler angezeigt werden, statt den
// Main-Prozess schon beim Laden dieser Datei unkontrolliert abzubrechen.
let dbFunctions = null;

// ==========================================
// STARTFENSTER / SICHERE START-DIALOGE
// ==========================================
// Beim Programmstart existiert die eigentliche Anwendung noch nicht, weil zuerst
// Datenordner und SQLCipher-Key geklaert werden muessen. Native Electron-Dialoge
// ohne Parent-Fenster haben unter Windows in der Vergangenheit zu Fokus-/Modal-
// Problemen gefuehrt. Deshalb gibt es ein kleines Startfenster als sicheren Parent.
// Es bleibt beim normalen Start komplett unsichtbar und wird erst dann eingeblendet,
// wenn wirklich eine Nutzerinteraktion erforderlich ist (Hinweis/Bestaetigung oder
// Datei-/Ordnerauswahl). Unvermeidbare native Datei-/Ordnerauswahldialoge bekommen
// dieses Fenster explizit als Parent.
let startupWindow = null;
let startupWindowReady = null;
let startupReadyResolve = null;
let startupReadyReject = null;
let startupReadyTimer = null;
let startupPromptCounter = 0;
const startupPromptResolvers = new Map();
let closingStartupWindowProgrammatically = false;

function createStartupWindow() {
    if (startupWindow && !startupWindow.isDestroyed()) return startupWindowReady || Promise.resolve(startupWindow);

    const startupDark = isDarkModePreferred();
    startupWindow = new BrowserWindow({
        width: 620,
        // Der Login-Dialog (2 Felder + 3 Checkboxen) fuellt das ganze Fenster
        // aus und passt so ohne Scrollen hinein.
        height: 500,
        minWidth: 520,
        minHeight: 360,
        show: false,
        resizable: false,
        maximizable: false,
        fullscreenable: false,
        autoHideMenuBar: true,
        backgroundColor: startupDark ? DARK_WINDOW_BACKGROUND : '#f8fafc',
        // Aus der app.asar statt aus der EXE: kleine Updates tauschen die EXE nicht aus.
        icon: path.join(__dirname, 'icon.ico'),
        webPreferences: {
            preload: path.join(__dirname, 'startup-preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });

    startupWindowReady = new Promise((resolve, reject) => {
        startupReadyResolve = resolve;
        startupReadyReject = reject;
        startupReadyTimer = setTimeout(() => {
            reject(new Error('Startfenster hat sich nicht innerhalb von 15 Sekunden initialisiert.'));
        }, 15000);

        startupWindow.webContents.once('did-fail-load', (_event, errorCode, errorDescription) => {
            if (startupReadyTimer) clearTimeout(startupReadyTimer);
            startupReadyTimer = null;
            reject(new Error(`Startfenster konnte nicht geladen werden (${errorCode}): ${errorDescription}`));
        });
    });

    startupWindow.on('closed', () => {
        const wasProgrammatic = closingStartupWindowProgrammatically;
        closingStartupWindowProgrammatically = false;
        if (startupReadyTimer) clearTimeout(startupReadyTimer);
        startupReadyTimer = null;
        if (startupReadyReject) startupReadyReject(new Error('Startfenster wurde geschlossen.'));
        startupReadyResolve = null;
        startupReadyReject = null;
        startupWindow = null;
        startupWindowReady = null;
        if (!wasProgrammatic) {
            for (const { resolve, cancelResponse } of startupPromptResolvers.values()) {
                resolve({ response: cancelResponse });
            }
            startupPromptResolvers.clear();
            if (!app.isQuitting) app.quit();
        }
    });

    startupWindow.loadFile('startup.html', startupDark ? { query: { theme: 'dark' } } : undefined);
    return startupWindowReady;
}


function ensureStartupWindowVisible() {
    if (!startupWindow || startupWindow.isDestroyed()) return;
    if (!startupWindow.isVisible()) startupWindow.show();
    if (!startupWindow.isFocused()) startupWindow.focus();
}

function closeStartupWindow() {
    if (!startupWindow || startupWindow.isDestroyed()) return;
    closingStartupWindowProgrammatically = true;
    startupWindow.close();
}

async function setStartupStatus(message, detail = '') {
    if (!startupWindow || startupWindow.isDestroyed()) return;
    try {
        await startupWindowReady;
        if (!startupWindow || startupWindow.isDestroyed()) return;
        startupWindow.webContents.send('startup:status', { message: String(message || ''), detail: String(detail || '') });
    } catch (err) {
        console.warn('[Startfenster] Status konnte nicht angezeigt werden:', err.message || err);
    }
}

async function showStartupMessageBox(options = {}) {
    if (!startupWindow || startupWindow.isDestroyed()) {
        return dialog.showMessageBox(options);
    }

    await startupWindowReady;
    if (!startupWindow || startupWindow.isDestroyed()) {
        return { response: Number.isInteger(options.cancelId) ? options.cancelId : 0 };
    }

    // Erst hier sichtbar machen: Ein normaler Start mit bereits gueltigem
    // Datenordner + Key bleibt dadurch komplett ohne kurzes Aufblitzen.
    ensureStartupWindowVisible();

    const buttons = Array.isArray(options.buttons) && options.buttons.length ? options.buttons : ['OK'];
    const defaultId = Number.isInteger(options.defaultId) ? options.defaultId : 0;
    const cancelId = Number.isInteger(options.cancelId) ? options.cancelId : Math.max(0, buttons.length - 1);
    const id = ++startupPromptCounter;

    return new Promise(resolve => {
        startupPromptResolvers.set(id, { resolve, cancelResponse: cancelId });
        startupWindow.webContents.send('startup:prompt', {
            id,
            type: options.type || 'info',
            title: options.title || 'WorkFlow Manager',
            message: options.message || '',
            detail: options.detail || '',
            error: options.error || '',
            buttons,
            defaultId,
            cancelId,
            // Optionale Text-/Passwortfelder (Login, Konto anlegen, Passwort
            // aendern) - siehe startup.html. Ohne inputs verhaelt sich das
            // Fenster wie bisher (reine Buttons).
            inputs: Array.isArray(options.inputs) ? options.inputs : undefined
        });
    });
}

ipcMain.on('startup:rendererReady', (event) => {
    if (!startupWindow || startupWindow.isDestroyed() || event.sender !== startupWindow.webContents) return;
    if (startupReadyTimer) clearTimeout(startupReadyTimer);
    startupReadyTimer = null;
    if (startupReadyResolve) startupReadyResolve(startupWindow);
    startupReadyResolve = null;
    startupReadyReject = null;
});

ipcMain.on('startup:promptResponse', (event, payload) => {
    if (!startupWindow || startupWindow.isDestroyed() || event.sender !== startupWindow.webContents) return;
    if (!payload || !Number.isInteger(payload.id)) return;
    const pending = startupPromptResolvers.get(payload.id);
    if (!pending) return;
    startupPromptResolvers.delete(payload.id);
    pending.resolve({
        response: Number.isInteger(payload.response) ? payload.response : pending.cancelResponse,
        values: payload.values && typeof payload.values === 'object' ? payload.values : {}
    });
});

function getStartupDialogParent() {
    return startupWindow && !startupWindow.isDestroyed() ? startupWindow : undefined;
}


// Einzige Quelle der Versionsnummer: package.json. Geht an die Anmeldeliste (siehe
// recordUserHeartbeatNow) und beim Laden des Fensters als ?version=... an die Oberflaeche.
const { version: RUNNING_APP_VERSION } = require('./package.json');
// Startzeitpunkt DIESER Instanz - entscheidet bei Pflichtupdates, ob die Frist gilt (siehe update:checkStatus).
const APP_STARTED_AT = Date.now();

// Ordner, in dem die Programmdatei selbst liegt (lokal auf diesem PC).
// Da die App jetzt als "dir"-Build läuft (kein Selbst-Entpacken mehr), zeigt
// process.execPath zuverlässig auf den echten Installationsort.
function getAppInstallDir() {
    if (app.isPackaged) {
        return path.dirname(process.execPath);
    }
    return __dirname;
}

// ==========================================
// LOKALE EINSTELLUNGEN (pro PC, NICHT auf dem Netzlaufwerk)
// ==========================================
// Die App selbst läuft jetzt lokal auf jedem PC (kein "portable" mehr - das
// hatte den Nachteil, dass sich beim Betrieb vom Netzlaufwerk das native
// better-sqlite3-Modul teils nicht laden ließ). Nur die eigentlichen DATEN
// (Datenbank, Anhänge, Konfiguration) liegen weiterhin zentral auf dem
// Netzlaufwerk - der Pfad dorthin wird beim ersten Start abgefragt und dann
// lokal in dieser kleinen Datei GLEICH NEBEN DER PROGRAMMDATEI gemerkt (nicht
// in Windows' versteckten Nutzerprofilordnern). Praktischer Vorteil: Bei einer
// Verteilung der App an mehrere PCs (z.B. per IT-Softwareverteilung) kann
// diese Datei direkt mit einem vorausgefüllten Pfad mitgeliefert werden -
// dann entfällt die Abfrage beim ersten Start auf jedem einzelnen PC.
const LOCAL_SETTINGS_PATH = path.join(getAppInstallDir(), 'local-settings.json');

const LOCAL_DB_KEY_PATH = path.join(getAppInstallDir(), 'Key.txt');
const DB_KEY_FILE_NAME = 'Key.txt';
const DB_KEY_HEX_LENGTH = 64; // 32 Byte = 256 Bit
const ENCRYPTION_LOCK_FILE = '.workflow-manager-db-encryption.lock';
const ENCRYPTION_LOCK_STALE_MS = 2 * 60 * 60 * 1000; // 2 Stunden
let databaseKey = null;

function normalizeDatabaseKey(raw) {
    const key = String(raw || '').replace(/^\uFEFF/, '').trim();
    if (!new RegExp(`^[0-9a-fA-F]{${DB_KEY_HEX_LENGTH}}$`).test(key)) {
        throw new Error(`Die Key.txt muss genau ${DB_KEY_HEX_LENGTH} Hex-Zeichen enthalten (256-Bit-Schluessel).`);
    }
    return key.toLowerCase();
}

function generateDatabaseKey() {
    return crypto.randomBytes(32).toString('hex');
}

function readDatabaseKeyFile(filePath) {
    const stat = fs.statSync(filePath);
    if (!stat.isFile() || stat.size > 4096) {
        throw new Error('Die Key.txt ist keine gültige kleine Schlüsseldatei.');
    }
    return normalizeDatabaseKey(fs.readFileSync(filePath, 'utf-8'));
}

function readLocalDatabaseKey() {
    if (!fs.existsSync(LOCAL_DB_KEY_PATH)) return null;
    try {
        return readDatabaseKeyFile(LOCAL_DB_KEY_PATH);
    } catch (err) {
        console.warn('[SQLCipher] Lokale Key.txt ist ungueltig:', err.message);
        return null;
    }
}

function saveLocalDatabaseKey(key) {
    const normalized = normalizeDatabaseKey(key);
    fs.mkdirSync(path.dirname(LOCAL_DB_KEY_PATH), { recursive: true });
    fs.writeFileSync(LOCAL_DB_KEY_PATH, normalized + '\r\n', { encoding: 'utf-8', mode: 0o600 });
}

// localCopyPath: Pfad einer bereits lokal gespeicherten Key.txt, auf die im
// Dialogtext verwiesen wird (Standard: LOCAL_DB_KEY_PATH, wie bisher). Wird
// null uebergeben (Konten-Ersteinrichtung eines brandneuen Ordners, seit
// 3.30.0 - dort existiert bewusst KEINE lokale Key.txt mehr), wird der Text
// entsprechend angepasst: diese Datei ist dann eine reine Notfall-Sicherung,
// kein Bestandteil der normalen Anmeldung.
async function offerDatabaseKeyExport(key, reasonText, { localCopyPath = LOCAL_DB_KEY_PATH } = {}) {
    const normalized = normalizeDatabaseKey(key);

    await showStartupMessageBox({
        type: 'info',
        title: 'Datenbank-Schlüssel erstellt',
        message: reasonText || 'Für die verschlüsselten Datenbanken wurde ein neuer 256-Bit-Schlüssel erzeugt.',
        detail: localCopyPath
            ? `Eine lokale Kopie wurde hier gespeichert:\n${localCopyPath}\n\nIm nächsten Fenster kannst du zusätzlich eine Key.txt für andere berechtigte Nutzer bzw. als sichere Wiederherstellungskopie speichern. Ohne diesen Schlüssel können die Datenbanken nicht geöffnet werden.`
            : `Dieser Schlüssel wird bewusst NICHT lokal auf diesem PC gespeichert - die Anmeldung erfolgt künftig über dein Konto (Nutzername + Passwort). Im nächsten Fenster kannst du optional eine Key.txt als reine Notfall-Sicherung speichern, falls die Kontendatei (accounts.sqlite) jemals verloren geht oder beschädigt wird.`
    });

    ensureStartupWindowVisible();
    const result = await dialog.showSaveDialog(getStartupDialogParent(), {
        title: 'Key.txt speichern',
        defaultPath: path.join(app.getPath('downloads'), DB_KEY_FILE_NAME),
        buttonLabel: 'Key.txt speichern',
        filters: [{ name: 'Schlüsseldatei', extensions: ['txt'] }]
    });

    if (!result.canceled && result.filePath) {
        fs.writeFileSync(result.filePath, normalized + '\r\n', { encoding: 'utf-8', mode: 0o600 });
        return { saved: true, path: result.filePath };
    }

    await showStartupMessageBox({
        type: 'warning',
        title: 'Keine zusätzliche Key.txt gespeichert',
        message: 'Die zusätzliche Sicherung der Key.txt wurde abgebrochen.',
        detail: localCopyPath
            ? `Die lokale Key.txt liegt weiterhin unter:\n${localCopyPath}\n\nSichere diesen Schlüssel unbedingt, bevor der PC neu aufgesetzt oder der Installationsordner gelöscht wird.`
            : `Dieser Schlüssel wurde NIRGENDS als Datei gespeichert und existiert jetzt nur noch, mit deinem Kontopasswort verschlüsselt, in accounts.sqlite (diese Datei wird automatisch mitgesichert). Geht sowohl accounts.sqlite als auch jedes Kontopasswort verloren, sind die Datenbanken nicht mehr zu öffnen.`
    });
    return { saved: false };
}

async function chooseDatabaseKeyFile() {
    ensureStartupWindowVisible();
    const result = await dialog.showOpenDialog(getStartupDialogParent(), {
        title: 'Key.txt für verschlüsselte Datenbank auswählen',
        message: 'Bitte die zu diesem gemeinsamen Datenordner gehörende Key.txt auswählen.',
        properties: ['openFile'],
        filters: [
            { name: 'Schlüsseldatei', extensions: ['txt'] },
            { name: 'Alle Dateien', extensions: ['*'] }
        ]
    });

    if (result.canceled || !result.filePaths.length) return null;
    const selectedPath = result.filePaths[0];
    try {
        return readDatabaseKeyFile(selectedPath);
    } catch (err) {
        await showStartupMessageBox({
            type: 'error',
            title: 'Ungültige Key.txt',
            message: err.message || String(err),
            detail: `Datei: ${selectedPath}`
        });
        return false;
    }
}

function loadDatabaseFunctions() {
    if (!dbFunctions) dbFunctions = require('./db.js');
    return dbFunctions;
}

// Dunkelmodus (pro PC, local-settings.json -> uiPrefs.darkMode). Wird schon
// beim Erzeugen von Start- und Hauptfenster gelesen, damit beide direkt mit
// dunklem Hintergrund aufgehen statt kurz weiss aufzublitzen.
const DARK_WINDOW_BACKGROUND = '#0f172a';

function isDarkModePreferred() {
    const settings = loadLocalSettings();
    return !!(settings && settings.uiPrefs && settings.uiPrefs.darkMode === true);
}

function loadLocalSettings() {
    if (!fs.existsSync(LOCAL_SETTINGS_PATH)) return null;
    try {
        return JSON.parse(fs.readFileSync(LOCAL_SETTINGS_PATH, 'utf-8'));
    } catch (err) {
        console.error('Fehler beim Lesen der lokalen Einstellungen:', err);
        return null;
    }
}

// Schreibt die uebergebenen Schluessel in local-settings.json, OHNE bereits
// vorhandene andere Schluessel zu verwerfen (Merge statt Ersetzen) - noetig
// seit 3.30.0, weil sowohl der Datenordner-Pfad (dataDir, bei JEDEM
// Programmstart neu geschrieben) als auch der gemerkte Nutzername
// (rememberedUsername, seit 3.30.0) in derselben Datei liegen. Ohne Merge
// wuerde der bei jedem Start unbedingt ausgefuehrte dataDir-Schreibvorgang
// (initializeApp()) den gemerkten Nutzernamen sofort wieder loeschen.
function saveLocalSettings(settings) {
    const merged = Object.assign({}, loadLocalSettings() || {}, settings);
    fs.mkdirSync(path.dirname(LOCAL_SETTINGS_PATH), { recursive: true });
    fs.writeFileSync(LOCAL_SETTINGS_PATH, JSON.stringify(merged, null, 2), 'utf-8');
}

function assertLocalAppDirectoriesWritable() {
    // local-settings.json und Key.txt liegen bewusst direkt neben der EXE;
    // ausserdem ersetzt der eingebaute Updater resources/app.asar. Deshalb
    // muessen diese lokalen Verzeichnisse fuer den angemeldeten Nutzer
    // beschreibbar sein. Gerade unter C:\Program Files ist das ohne passende
    // ACL/Softwareverteilung normalerweise nicht der Fall - lieber mit einer
    // klaren Meldung abbrechen als erst spaeter beim Key- oder Update-Schreiben.
    const dirs = new Set([getAppInstallDir()]);
    if (app.isPackaged && process.resourcesPath) dirs.add(process.resourcesPath);

    for (const dir of dirs) {
        const testPath = path.join(dir, `.workflow-manager-write-test-${process.pid}-${Date.now()}`);
        try {
            fs.writeFileSync(testPath, 'test', { flag: 'wx' });
            fs.unlinkSync(testPath);
        } catch (err) {
            try { if (fs.existsSync(testPath)) fs.unlinkSync(testPath); } catch (cleanupErr) { /* best effort */ }
            throw new Error(`Der lokale Programmordner ist nicht beschreibbar:
${dir}

Für local-settings.json, Key.txt und app.asar-Updates benötigt der angemeldete Nutzer Änderungsrechte auf den WorkFlow-Manager-Ordner.`);
        }
    }
}

// Öffnet den Ordner-Auswahl-Dialog und prüft, ob der gewählte Ordner
// tatsächlich beschreibbar ist (z.B. ist das Netzlaufwerk gerade verbunden?).
async function chooseDataDirectory(message) {
    while (true) {
        ensureStartupWindowVisible();
        const result = await dialog.showOpenDialog(getStartupDialogParent(), {
            title: 'Datenordner auswählen',
            message: message || 'Bitte den gemeinsamen Datenordner auswählen (z.B. ein Ordner auf eurem Netzlaufwerk). Dort werden Datenbank, Anhänge und Konfiguration gespeichert.',
            properties: ['openDirectory', 'createDirectory']
        });

        if (result.canceled || result.filePaths.length === 0) {
            return null;
        }

        const chosen = result.filePaths[0];

        // Kurzer Schreibtest, damit man nicht erst beim DB-Öffnen einen
        // kryptischen Fehler bekommt, falls der Ordner nicht beschreibbar ist.
        try {
            const testFile = path.join(chosen, '.write-test-' + Date.now());
            fs.writeFileSync(testFile, 'test');
            fs.unlinkSync(testFile);
            return chosen;
        } catch (err) {
            await showStartupMessageBox({
                type: 'error',
                title: 'Ordner nicht beschreibbar',
                message: `In diesen Ordner kann nicht geschrieben werden:\n${chosen}\n\nBitte einen anderen Ordner wählen.`
            });
            // Schleife wiederholt sich, Nutzer kann erneut wählen oder abbrechen
        }
    }
}

const userRights = require('./userRights.js');

let dataDir = null;
let CONFIG_PATH = null;
let DB_PATH = null;
let CHAT_DB_PATH = null;
let USERS_DB_PATH = null;
let ACCOUNTS_DB_PATH = null;
let ATTACHMENTS_DIR = null;
let db = null;
let chatDb = null;
let usersDb = null;
let accountsDb = null;
// Konto-Name (aus accounts.sqlite) und Schreibrecht des im Startfenster
// eingeloggten Nutzers - ersetzt seit 3.29.0 den bisherigen Windows-
// Anmeldenamen (siehe getCurrentUsername()) und die alte Schreibrechte-Liste
// (siehe requireWriteAccess()). Wird einmalig beim Login gesetzt und bleibt
// fuer die gesamte App-Sitzung bestehen (kein "angemeldet bleiben").
let loggedInUsername = null;
let loggedInCanWrite = false;
// Kontozeile, mit der die Anmeldung erfolgt ist, und ob ihre Rechte bestaetigt
// waren (siehe initializeAccountRights). Ohne bestaetigte Anmeldung bekommt die
// Sitzung nie Rechte - sonst koennte jemand sich mit einer umbenannten
// Kontozeile anmelden und danach die echte Zeile zurueckkopieren.
let loginAccountRow = null;
let loginRightsConfirmed = false;
// true nach dem Anlegen des ersten Kontos: Admin-Kennwort festlegen anbieten.
let offerAdminPasswordSetup = false;
// IDs von Arbeitsschritten, die DIESE App-Instanz gerade neu angelegt hat.
// Dient der serverseitigen Abbildung der UI-Regel: der Titel einer frischen
// Neuanlage darf bis zum ersten Speichern ohne Admin Level geaendert und bei
// "Verwerfen" wieder entfernt werden. Nach dem ersten erfolgreichen Speichern
// wird die ID aus diesem Set entfernt.
const sessionNewEntryIds = new Set();

function setupPathsForDataDir(dir) {
    dataDir = dir;
    CONFIG_PATH = path.join(dataDir, 'config.json');
    DB_PATH = path.join(dataDir, 'Workflow Manager.sqlite');
    // Chat.sqlite (Beta-Feature) liegt bewusst ebenfalls direkt neben der
    // config.json im gemeinsamen Datenordner - getrennt von der eigentlichen
    // Workflow-Datenbank, da es sich um eine separate, experimentelle Funktion handelt.
    CHAT_DB_PATH = path.join(dataDir, 'Chat.sqlite');
    // USERS.sqlite: Anmeldeliste/Online-Status - ebenfalls eine eigene Datei,
    // da hier alle 5 Minuten von JEDER laufenden App-Instanz geschrieben wird
    // und das nicht die eigentlichen Workflow-Daten belasten soll.
    USERS_DB_PATH = path.join(dataDir, 'USERS.sqlite');
    // accounts.sqlite (seit 3.29.0): Nutzerkonten, siehe initAccountsDatabase in
    // db.js. Bewusst UNVERSCHLUESSELT (kein SQLCipher) - enthaelt nie den
    // echten Datenbank-Schluessel im Klartext, nur pro Konto eine mit dessen
    // Passwort verpackte Kopie.
    ACCOUNTS_DB_PATH = path.join(dataDir, 'accounts.sqlite');
    ATTACHMENTS_DIR = path.join(dataDir, 'attachments');
    if (!fs.existsSync(ATTACHMENTS_DIR)) {
        fs.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
    }
}


// ==========================================
// SQLCIPHER: KEY-VERWALTUNG + ERSTMIGRATION
// ==========================================
function getDatabaseFileStates() {
    const defs = [
        { name: 'Workflow Manager.sqlite', dbPath: DB_PATH },
        { name: 'Chat.sqlite', dbPath: CHAT_DB_PATH },
        { name: 'USERS.sqlite', dbPath: USERS_DB_PATH }
    ];

    return defs.map(item => {
        if (!fs.existsSync(item.dbPath)) return { ...item, kind: 'missing' };
        let size = 0;
        try { size = fs.statSync(item.dbPath).size; } catch (err) { return { ...item, kind: 'unknown', error: err.message }; }
        if (size === 0) return { ...item, kind: 'empty' };
        if (size < 16) return { ...item, kind: 'unknown', error: 'Datei ist zu klein, um eine gueltige SQLite/SQLCipher-Datenbank zu sein.' };
        if (dbFunctions.isPlaintextDatabaseFile(item.dbPath)) return { ...item, kind: 'plaintext' };
        return { ...item, kind: 'encrypted' };
    });
}

function assertNoUnknownDatabaseStates(states) {
    const unknown = states.filter(s => s.kind === 'unknown');
    if (unknown.length === 0) return;
    const details = unknown.map(s => `${s.name}: ${s.error || 'Dateiformat konnte nicht erkannt werden.'}`).join('\n');
    throw new Error(`Mindestens eine Datenbankdatei konnte nicht sicher eingeordnet werden. Aus Sicherheitsgruenden wird weder ein neuer Schluessel erzeugt noch eine Migration gestartet.\n\n${details}`);
}

function validateKeyForEncryptedStates(key, encryptedStates) {
    const normalized = normalizeDatabaseKey(key);
    for (const state of encryptedStates) {
        const check = dbFunctions.verifyEncryptedDatabase(state.dbPath, normalized);
        if (!check.success) {
            return { success: false, database: state.name, error: check.error };
        }
    }
    return { success: true };
}

async function requestKeyForEncryptedDatabases(encryptedStates) {
    let localKey = readLocalDatabaseKey();
    if (localKey) {
        const localCheck = validateKeyForEncryptedStates(localKey, encryptedStates);
        if (localCheck.success) return localKey;
        console.warn(`[SQLCipher] Lokale Key.txt passt nicht zu ${localCheck.database}: ${localCheck.error}`);
    }

    await showStartupMessageBox({
        type: 'info',
        title: 'Verschlüsselte Datenbank erkannt',
        message: 'Im ausgewählten Datenordner liegt bereits eine verschlüsselte Datenbank.',
        detail: 'Auf diesem PC wurde kein passender lokaler Schlüssel gefunden. Bitte wähle jetzt die zu diesem Datenordner gehörende Key.txt aus.'
    });

    while (true) {
        const selectedKey = await chooseDatabaseKeyFile();
        if (selectedKey === null) return null; // Nutzer hat abgebrochen
        if (selectedKey === false) continue;  // Datei war formal ungueltig

        const check = validateKeyForEncryptedStates(selectedKey, encryptedStates);
        if (check.success) {
            saveLocalDatabaseKey(selectedKey);
            return selectedKey;
        }

        const again = await showStartupMessageBox({
            type: 'error',
            title: 'Schlüssel passt nicht',
            message: `Die ausgewählte Key.txt konnte ${check.database} nicht öffnen.`,
            detail: 'Bitte die richtige Key.txt auswählen. Wenn auch der korrekte Schlüssel nicht funktioniert, könnte die Datenbankdatei beschädigt sein.',
            buttons: ['Andere Key.txt auswählen', 'Abbrechen'],
            defaultId: 0,
            cancelId: 1
        });
        if (again.response === 1) return null;
    }
}

function acquireEncryptionLock() {
    const lockPath = path.join(dataDir, ENCRYPTION_LOCK_FILE);

    if (fs.existsSync(lockPath)) {
        try {
            const age = Date.now() - fs.statSync(lockPath).mtimeMs;
            if (age > ENCRYPTION_LOCK_STALE_MS) {
                fs.unlinkSync(lockPath);
            }
        } catch (err) { /* zwischenzeitlich verschwunden -> unten normal versuchen */ }
    }

    const token = crypto.randomUUID();
    try {
        fs.writeFileSync(lockPath, JSON.stringify({
            token,
            pid: process.pid,
            computer: os.hostname(),
            startedAt: new Date().toISOString()
        }, null, 2), { flag: 'wx', encoding: 'utf-8' });
        return { path: lockPath, token };
    } catch (err) {
        if (err && err.code === 'EEXIST') return null;
        throw err;
    }
}

function releaseEncryptionLock(lockInfo) {
    if (!lockInfo) return;
    try {
        const parsed = JSON.parse(fs.readFileSync(lockInfo.path, 'utf-8'));
        // Eine inzwischen als "stale" ersetzte Lock-Datei eines anderen Prozesses
        // niemals beim eigenen Aufraeumen entfernen.
        if (parsed && parsed.token === lockInfo.token) fs.unlinkSync(lockInfo.path);
    } catch (err) { /* best effort / Lock bereits verschwunden */ }
}

function migrationTimestamp() {
    const d = new Date();
    const two = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}_${two(d.getHours())}-${two(d.getMinutes())}-${two(d.getSeconds())}`;
}

async function confirmPlaintextMigration(isRecovery = false) {
    const confirm = await showStartupMessageBox({
        type: 'warning',
        title: isRecovery ? 'Unvollständige Verschlüsselung fortsetzen' : 'Bestehende Datenbanken verschlüsseln',
        message: isRecovery
            ? 'Es wurden bereits verschlüsselte und noch unverschlüsselte Datenbanken gefunden.'
            : 'Es wurden bestehende unverschlüsselte SQLite-Datenbanken gefunden.',
        detail: 'Vor der Migration müssen ALLE anderen WorkFlow-Manager-Instanzen auf den anderen PCs geschlossen sein. Die App erstellt vor jeder Umstellung eine zusätzliche, ebenfalls verschlüsselte Migrationssicherung.\n\nJetzt mit der Verschlüsselung fortfahren?',
        buttons: ['Verschlüsseln', 'Abbrechen'],
        defaultId: 1,
        cancelId: 1
    });
    return confirm.response === 0;
}

async function migratePlaintextStates(plaintextStates, key, isRecovery = false, alreadyConfirmed = false) {
    if (!plaintextStates.length) return { migrated: 0, backupDir: null };

    if (!alreadyConfirmed && !(await confirmPlaintextMigration(isRecovery))) return null;

    const backupDir = path.join(dataDir, 'backups', `encryption-migration-${migrationTimestamp()}`);
    fs.mkdirSync(backupDir, { recursive: true });

    let migrated = 0;
    for (const state of plaintextStates) {
        const backupPath = path.join(backupDir, state.name);
        await dbFunctions.createEncryptedMigrationBackup(state.dbPath, backupPath, key);
        dbFunctions.encryptPlainDatabaseInPlace(state.dbPath, key);
        migrated++;
    }

    return { migrated, backupDir };
}

function createInitialEncryptedDatabases(key) {
    // Bei einem komplett neuen Datenordner muessen die ersten verschluesselten
    // Dateien noch unter dem gemeinsamen Initialisierungs-Lock entstehen.
    // Sonst koennte ein zweiter PC in dem kleinen Zeitfenster nach der Key-
    // Erzeugung, aber vor initDatabase(), selbst einen ANDEREN Key erzeugen.
    const opened = [];
    try {
        opened.push(dbFunctions.initDatabase(DB_PATH, key));
        opened.push(dbFunctions.initChatDatabase(CHAT_DB_PATH, key));
        opened.push(dbFunctions.initUsersDatabase(USERS_DB_PATH, key));
    } finally {
        for (const handle of opened.reverse()) {
            try { handle.close(); } catch (err) { /* wird beim regulaeren Reopen erkannt */ }
        }
    }
}

async function prepareDatabaseEncryption() {
    let states = getDatabaseFileStates();
    assertNoUnknownDatabaseStates(states);
    let encrypted = states.filter(s => s.kind === 'encrypted');
    let plaintext = states.filter(s => s.kind === 'plaintext');

    // Mindestens eine verschluesselte DB existiert: dieser Key ist fuer den
    // ganzen gemeinsamen Datenordner massgeblich. Lokalen Key testen, sonst importieren.
    if (encrypted.length > 0) {
        const key = await requestKeyForEncryptedDatabases(encrypted);
        if (!key) return null;

        if (plaintext.length > 0) {
            const lockPath = acquireEncryptionLock();
            if (!lockPath) {
                await showStartupMessageBox({
                    type: 'warning',
                    title: 'Datenbank-Migration läuft bereits',
                    message: 'Eine andere WorkFlow-Manager-Instanz führt gerade die Verschlüsselung im gemeinsamen Datenordner durch.',
                    detail: 'Bitte diese App schließen und nach Abschluss der Migration erneut starten.'
                });
                return null;
            }
            try {
                states = getDatabaseFileStates();
                assertNoUnknownDatabaseStates(states);
                encrypted = states.filter(s => s.kind === 'encrypted');
                plaintext = states.filter(s => s.kind === 'plaintext');
                const stillValid = validateKeyForEncryptedStates(key, encrypted);
                if (!stillValid.success) throw new Error(`Der Schlüssel passt nach erneutem Prüfen nicht zu ${stillValid.database}.`);

                const result = await migratePlaintextStates(plaintext, key, true);
                if (result === null) return null;
                if (result.migrated > 0) {
                    await showStartupMessageBox({
                        type: 'info',
                        title: 'Datenbank-Verschlüsselung abgeschlossen',
                        message: `${result.migrated} verbleibende Datenbank(en) wurden erfolgreich verschlüsselt.`,
                        detail: `Verschlüsselte Migrationssicherung:\n${result.backupDir}`
                    });
                }
            } finally {
                releaseEncryptionLock(lockPath);
            }
        }

        saveLocalDatabaseKey(key);
        return key;
    }

    // Noch keine verschluesselte DB vorhanden. Fuer sowohl Erstinitialisierung als
    // auch Komplettmigration exklusiv sperren, damit nicht zwei PCs gleichzeitig
    // unterschiedliche Schluessel erzeugen.
    const lockPath = acquireEncryptionLock();
    if (!lockPath) {
        await showStartupMessageBox({
            type: 'warning',
            title: 'Datenbank-Initialisierung läuft bereits',
            message: 'Eine andere WorkFlow-Manager-Instanz initialisiert oder verschlüsselt gerade diesen gemeinsamen Datenordner.',
            detail: 'Bitte diese App schließen und nach Abschluss auf dem anderen PC erneut starten. Danach wird hier die dort erzeugte Key.txt abgefragt.'
        });
        return null;
    }

    try {
        // Zustand NACH dem Lock erneut lesen, falls eine andere Instanz zwischen
        // erster Pruefung und Lock-Versuch fertig geworden ist.
        states = getDatabaseFileStates();
        assertNoUnknownDatabaseStates(states);
        encrypted = states.filter(s => s.kind === 'encrypted');
        plaintext = states.filter(s => s.kind === 'plaintext');
        if (encrypted.length > 0) {
            // Seltenes Race: andere Instanz war gerade fertig. Lock freigeben und
            // regulär in den Key-Import-Pfad wechseln.
            releaseEncryptionLock(lockPath);
            return await prepareDatabaseEncryption();
        }

        if (plaintext.length > 0 && !(await confirmPlaintextMigration(false))) {
            return null;
        }

        const key = generateDatabaseKey();
        saveLocalDatabaseKey(key);

        if (plaintext.length === 0) {
            await offerDatabaseKeyExport(
                key,
                'Für den neuen Datenordner wurde ein zufälliger 256-Bit-Schlüssel für die SQLCipher-Datenbanken erzeugt.'
            );

            // Noch VOR Freigabe des Locks echte verschluesselte DB-Dateien anlegen,
            // damit kein zweiter PC fuer denselben leeren Ordner einen anderen
            // Schluessel erzeugen kann.
            createInitialEncryptedDatabases(key);
            return key;
        }

        await offerDatabaseKeyExport(
            key,
            'Für die Migration der bestehenden unverschlüsselten SQLite-Datenbanken wurde ein neuer zufälliger 256-Bit-Schlüssel erzeugt.'
        );

        const result = await migratePlaintextStates(plaintext, key, false, true);
        if (result === null) return null;

        await showStartupMessageBox({
            type: 'info',
            title: 'Datenbank-Verschlüsselung abgeschlossen',
            message: `${result.migrated} Datenbank(en) wurden erfolgreich auf SQLCipher AES-256 umgestellt.`,
            detail: `Die Key.txt liegt lokal unter:\n${LOCAL_DB_KEY_PATH}\n\nVerschlüsselte Migrationssicherung:\n${result.backupDir}`
        });
        return key;
    } finally {
        // Falls oben wegen des Race-Falls bereits freigegeben wurde, ist unlink
        // hier harmlos und wird ignoriert.
        releaseEncryptionLock(lockPath);
    }
}

// ==========================================
// NUTZERKONTEN: LOGIN / ERSTES KONTO ANLEGEN (Startfenster, seit 3.29.0)
// ==========================================
// Ersetzt die bisherige Key.txt-Verteilung: statt den rohen SQLCipher-
// Schluessel als Datei zu kopieren, meldet sich jeder Nutzer bei JEDEM Start
// mit einem eigenen Konto (Nutzername + Passwort) an. Der Login liefert
// direkt den entpackten Datenbank-Schluessel (siehe dbFunctions.unwrapDbKey).
// Mit dem Haken "Automatisch anmelden" laeuft das ohne Formular.
// Gilt fuer neu vergebene Konto-Passwoerter und das Admin-Kennwort (bis 3.48: 3).
// Bestehende kuerzere Passwoerter funktionieren weiter.
const MIN_ACCOUNT_PASSWORD_LENGTH = 8;
const LOGIN_FAIL_DELAY_MS = 800; // verlangsamt Brute-Force-Versuche etwas

function delay(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// "Nutzernamen merken" (seit 3.30.0): rein lokal in local-settings.json auf
// DIESEM PC - bewusst NICHT in accounts.sqlite (die ist geteilt/gemeinsam).
// Enthaelt niemals ein Passwort, nur den Nutzernamen als Komfortfunktion.
function getRememberedUsername() {
    const settings = loadLocalSettings();
    const value = settings && typeof settings.rememberedUsername === 'string' ? settings.rememberedUsername.trim() : '';
    return value;
}

function setRememberedUsername(username) {
    saveLocalSettings({ rememberedUsername: username || '' });
}

// "Passwort ebenfalls speichern" (seit 3.30.0): NIEMALS im Klartext - ueber
// Electrons safeStorage verschluesselt (unter Windows die DPAPI, gebunden an
// das aktuelle Windows-Benutzerkonto auf diesem PC). Kein absoluter Schutz
// (wer sich in genau dieses Windows-Konto einloggen kann, kaeme grundsaetzlich
// heran, aehnlich wie bei in Chrome/Edge gespeicherten Passwoertern), aber
// deutlich sicherer als eine Klartext-Datei. Ist safeStorage auf diesem
// System nicht verfuegbar, wird schlicht nichts gespeichert statt auf
// Klartext auszuweichen.
function getRememberedPassword() {
    const settings = loadLocalSettings();
    const encoded = settings && typeof settings.rememberedPasswordEncrypted === 'string' ? settings.rememberedPasswordEncrypted : '';
    if (!encoded || !safeStorage.isEncryptionAvailable()) return '';
    try {
        return safeStorage.decryptString(Buffer.from(encoded, 'base64'));
    } catch (err) {
        console.warn('[Login] Gespeichertes Passwort konnte nicht entschlüsselt werden:', err.message || err);
        return '';
    }
}

// "Automatisch anmelden": nur ein lokales Flag (zusaetzlich zum gespeicherten
// Passwort). Ist es gesetzt, wird das Anmeldefenster beim Start uebersprungen.
function getAutoLogin() {
    const settings = loadLocalSettings();
    return !!(settings && settings.autoLogin === true);
}

function setAutoLogin(enabled) {
    saveLocalSettings({ autoLogin: !!enabled });
}

function setRememberedPassword(password) {
    if (!password || !safeStorage.isEncryptionAvailable()) {
        saveLocalSettings({ rememberedPasswordEncrypted: '' });
        return;
    }
    const encrypted = safeStorage.encryptString(password);
    saveLocalSettings({ rememberedPasswordEncrypted: encrypted.toString('base64') });
}

// Nach dem Aendern des eigenen Passworts: ein auf diesem PC gespeichertes
// mitziehen, sonst scheitert die naechste (automatische) Anmeldung.
function updateRememberedPassword(username, password) {
    try {
        if (!getRememberedPassword() || getRememberedUsername().toLowerCase() !== username.toLowerCase()) return;
        setRememberedPassword(password);
    } catch (err) {
        // Das Passwort ist bereits geaendert, nur das Speichern hier schlug fehl.
        console.warn('[Login] Gespeichertes Passwort konnte nicht aktualisiert werden:', err.message || err);
    }
}

// Prueft Nutzername+Passwort direkt gegen accounts.sqlite, ohne irgendein
// Formular zu zeigen - genutzt sowohl fuer die stille automatische Anmeldung
// (gespeichertes Passwort) als auch fuer die normale Formular-Eingabe in
// promptLogin() (DRY: dieselbe Login-Pruefung an genau einer Stelle).
async function tryLoginWithCredentials(accountsDbHandle, username, password) {
    if (!username) return null;
    let account = null;
    try {
        account = await dbFunctions.getAccount(accountsDbHandle, username);
    } catch (err) {
        console.error('[Login] Konto konnte nicht geladen werden:', err);
        return null;
    }
    if (!account) return null;

    let keyBuffer = null;
    try {
        keyBuffer = dbFunctions.unwrapDbKey(account, password);
    } catch (err) {
        return null; // falsches Passwort
    }
    return { account, username: account.username, key: keyBuffer.toString('hex') };
}

// Zeigt das Login-Formular in einer Schleife, bis entweder erfolgreich
// eingeloggt oder "Beenden" gewaehlt wird. Bewusst EIN gemeinsamer Fehlertext
// fuer "Konto existiert nicht" und "Passwort falsch" (siehe unwrapDbKey in
// db.js - der GCM-Auth-Tag ist die eigentliche Passwort-Pruefung), damit sich
// nicht ausspaehen laesst, welche Nutzernamen es gibt.
async function promptLogin(accountsDbHandle) {
    let detail = 'Noch kein Konto? Bitte vom Admin in den Einstellungen ein Konto anlegen lassen.';
    // Vorbefuellung aus local-settings.json. Ein gespeichertes Passwort allein
    // meldet NICHT still an - das Formular entfaellt nur mit dem Haken
    // "Automatisch anmelden". Fuer ein anderes Konto: abmelden (schaltet den
    // Haken aus) und Nutzername/Passwort ueberschreiben.
    // Gespeichertes Passwort fuellt nur EINMAL (erster Durchlauf) vor - nach
    // einem Fehlversuch bleibt nur der Nutzername erhalten, das Passwortfeld
    // ist dann leer (normales Login-Verhalten).
    let usernameValue = getRememberedUsername();
    let passwordValue = getRememberedPassword();
    // "Passwort speichern" ohne gespeicherten Nutzernamen waere nutzlos (es
    // gaebe nichts, wozu es passt) - ist ein Passwort gespeichert, gilt der
    // Nutzername als zwangslaeufig mitgespeichert (siehe forceChecked unten,
    // das sperrt die Nutzername-Checkbox in der Oberflaeche entsprechend).
    let rememberUsernameChecked = !!usernameValue || !!passwordValue;
    let rememberPasswordChecked = !!passwordValue;
    let autoLoginChecked = !!passwordValue && getAutoLogin();
    // Gespeicherter Zustand fuer den "wieder eintragen"-Button im Formular
    // (siehe spec.restore in startup.html), solange ein Nutzername gespeichert ist.
    const savedState = usernameValue ? {
        username: usernameValue,
        values: { password: passwordValue, rememberUsername: rememberUsernameChecked, rememberPassword: rememberPasswordChecked, autoLogin: autoLoginChecked }
    } : null;

    // Automatische Anmeldung: stiller Versuch ohne Formular. Schlaegt er fehl
    // (z.B. Passwort geaendert), erscheint ganz normal das Formular.
    if (autoLoginChecked && usernameValue) {
        const autoSession = await tryLoginWithCredentials(accountsDbHandle, usernameValue, passwordValue);
        if (autoSession) return autoSession;
        setAutoLogin(false);
        autoLoginChecked = false;
        // Das gespeicherte Passwort passt nicht mehr - nicht erneut anbieten.
        passwordValue = '';
        savedState.values.password = '';
        savedState.values.autoLogin = false;
        detail = 'Automatische Anmeldung fehlgeschlagen. Bitte neu anmelden.';
    }

    while (true) {
        const result = await showStartupMessageBox({
            type: 'info',
            title: 'Anmelden',
            message: 'Bitte mit deinem Konto anmelden.',
            detail,
            inputs: [
                { name: 'username', label: 'Nutzername', type: 'text', value: usernameValue, autofocus: !usernameValue, placeholder: 'z.B. m.mustermann', restore: savedState },
                { name: 'password', label: 'Passwort', type: 'password', value: passwordValue, autofocus: !!usernameValue && !passwordValue },
                { name: 'rememberUsername', label: 'Nutzernamen auf diesem PC merken', type: 'checkbox', checked: rememberUsernameChecked },
                { name: 'rememberPassword', label: 'Nutzernamen & Passwort speichern', type: 'checkbox', checked: rememberPasswordChecked, forceChecked: 'rememberUsername' },
                { name: 'autoLogin', label: 'Automatisch anmelden', type: 'checkbox', checked: autoLoginChecked, forceChecked: 'rememberPassword' }
            ],
            buttons: ['Anmelden', 'Beenden'],
            defaultId: 0,
            cancelId: 1
        });

        passwordValue = ''; // nur der allererste Durchlauf zeigt ein vorbefuelltes Passwort

        if (result.response !== 0) return null; // Beenden

        const username = String((result.values || {}).username || '').trim();
        const password = String((result.values || {}).password || '');
        rememberUsernameChecked = !!(result.values || {}).rememberUsername;
        autoLoginChecked = !!(result.values || {}).autoLogin;
        rememberPasswordChecked = !!(result.values || {}).rememberPassword || autoLoginChecked;
        usernameValue = username; // bei einem Fehlversuch fuer den naechsten Durchlauf erhalten

        const session = await tryLoginWithCredentials(accountsDbHandle, username, password);
        if (session) {
            const shouldRememberUsername = rememberUsernameChecked || rememberPasswordChecked;
            // Meldet sich jemand anderes ohne Haken an, bleibt der gespeicherte
            // Nutzer dieses PCs erhalten.
            const isOtherUser = !!savedState && savedState.username.toLowerCase() !== session.username.toLowerCase();
            if (shouldRememberUsername || !isOtherUser) {
                setRememberedUsername(shouldRememberUsername ? session.username : null);
                setRememberedPassword(rememberPasswordChecked ? password : null);
                setAutoLogin(autoLoginChecked);
            }
            return session;
        }

        await delay(LOGIN_FAIL_DELAY_MS);
        detail = 'Ungültige Anmeldedaten.\n\nNoch kein Konto? Bitte vom Admin in den Einstellungen ein Konto anlegen lassen.';
    }
}

// Formular "Erstes Konto anlegen" (Neueinrichtung ODER Migration von Key.txt)
// - wird solange wiederholt gezeigt, bis gueltige Eingaben vorliegen oder
// "Beenden" gewaehlt wird.
async function promptCreateFirstAccount({ title, message, detail }) {
    let values = {};
    let error = '';
    let focus = 'username';
    while (true) {
        const result = await showStartupMessageBox({
            type: 'info',
            title,
            message,
            detail,
            error,
            inputs: [
                { name: 'username', label: 'Nutzername', type: 'text', value: values.username, autofocus: focus === 'username', placeholder: 'z.B. m.mustermann' },
                { name: 'password', label: `Passwort (mindestens ${MIN_ACCOUNT_PASSWORD_LENGTH} Zeichen)`, type: 'password', value: values.password, autofocus: focus === 'password' },
                { name: 'passwordRepeat', label: 'Passwort wiederholen', type: 'password', value: values.passwordRepeat, autofocus: focus === 'passwordRepeat' }
            ],
            buttons: ['Konto anlegen', 'Beenden'],
            defaultId: 0,
            cancelId: 1
        });

        if (result.response !== 0) return null; // Beenden

        // Eingaben bleiben bei einer Rueckfrage stehen.
        values = result.values || {};
        const username = String(values.username || '').trim();
        const password = String(values.password || '');

        if (!username) {
            error = 'Bitte einen Nutzernamen angeben.';
            focus = 'username';
        } else if (password.length < MIN_ACCOUNT_PASSWORD_LENGTH) {
            error = `Das Passwort ist zu kurz (${password.length} von mindestens ${MIN_ACCOUNT_PASSWORD_LENGTH} Zeichen).`;
            focus = 'password';
        } else if (password !== String(values.passwordRepeat || '')) {
            error = 'Die beiden Passwörter stimmen nicht überein.';
            focus = 'passwordRepeat';
        } else {
            return { username, password };
        }
    }
}

// Komplett neuer, leerer Datenordner: erzeugt den Schluessel NUR im Speicher
// (KEINE Key.txt mehr) und verpackt ihn sofort unter dem ersten Konto.
// Eigener Lock (dieselbe Datei/Mechanik wie prepareDatabaseEncryption, siehe
// acquireEncryptionLock) verhindert, dass zwei frisch startende PCs
// gleichzeitig unterschiedliche Schluessel fuer denselben leeren Ordner
// erzeugen.
async function setupBrandNewFolderWithFirstAccount() {
    const lockInfo = acquireEncryptionLock();
    if (!lockInfo) {
        await showStartupMessageBox({
            type: 'warning',
            title: 'Einrichtung läuft bereits',
            message: 'Eine andere WorkFlow-Manager-Instanz richtet diesen gemeinsamen Datenordner gerade ein.',
            detail: 'Bitte diese App schließen und nach Abschluss auf dem anderen PC erneut starten.'
        });
        return false;
    }

    try {
        // Race: zwischenzeitlich koennte ein anderer PC bereits fertig
        // eingerichtet haben.
        if (fs.existsSync(ACCOUNTS_DB_PATH) && fs.statSync(ACCOUNTS_DB_PATH).size > 0) {
            releaseEncryptionLock(lockInfo);
            return await establishSessionAndDatabaseKey();
        }

        const key = generateDatabaseKey();
        const account = await promptCreateFirstAccount({
            title: 'Erstes Konto anlegen',
            message: 'Neuer Datenordner: Lege jetzt dein Konto an, mit dem du dich und später deine Kollegen anmelden.',
            detail: 'Dieses erste Konto bekommt automatisch Schreibrechte und Adminlevel.'
        });
        if (!account) return false;

        accountsDb = dbFunctions.initAccountsDatabase(ACCOUNTS_DB_PATH);
        const normalizedUsername = await dbFunctions.createAccount(accountsDb, {
            username: account.username,
            password: account.password,
            dbKeyBuffer: Buffer.from(key, 'hex'),
            canWrite: true,
            isAdmin: true
        });

        // Noch VOR Freigabe des Locks echte verschluesselte DB-Dateien anlegen,
        // damit kein zweiter PC fuer denselben leeren Ordner einen anderen
        // Schluessel erzeugen kann (gleiche Ueberlegung wie in
        // prepareDatabaseEncryption).
        createInitialEncryptedDatabases(key);
        await grantFirstAccountRights(key, normalizedUsername);

        // Trotz Konten-Login weiterhin eine EINMALIGE, optionale Key.txt zum
        // Download anbieten (seit 3.30.0) - rein als Notfall-Sicherung fuer
        // den Fall, dass accounts.sqlite jemals verloren geht. Anders als
        // frueher wird dabei KEINE lokale Kopie neben der EXE gespeichert
        // (localCopyPath: null, siehe offerDatabaseKeyExport).
        await offerDatabaseKeyExport(
            key,
            'Für diesen neuen Datenordner wurde ein zufälliger 256-Bit-Schlüssel erzeugt und mit deinem Kontopasswort verpackt.',
            { localCopyPath: null }
        );

        databaseKey = key;
        loggedInUsername = normalizedUsername;
        loginAccountRow = await dbFunctions.getAccount(accountsDb, normalizedUsername);
        offerAdminPasswordSetup = true;
        return true;
    } finally {
        releaseEncryptionLock(lockInfo);
    }
}

// Bestehende Installation (noch Key.txt-basiert), der nur noch accounts.sqlite
// fehlt: ermittelt den Schluessel ZUERST ganz normal ueber
// prepareDatabaseEncryption() (unveraendert - liest/erzeugt Key.txt, migriert
// ggf. noch vorhandene Klartext-DBs), legt danach das erste Konto an.
async function migrateExistingInstallationToAccounts() {
    const key = await prepareDatabaseEncryption();
    if (!key) return false;

    // Race: ein anderer PC koennte accounts.sqlite zwischenzeitlich bereits
    // angelegt haben - dann ganz normal einloggen statt erneut zu migrieren.
    const loginIfAlreadyMigrated = async () => {
        accountsDb = dbFunctions.initAccountsDatabase(ACCOUNTS_DB_PATH);
        const session = await promptLogin(accountsDb);
        if (!session) return false;
        databaseKey = session.key;
        loggedInUsername = session.username;
        loginAccountRow = session.account;
        return true;
    };

    if (fs.existsSync(ACCOUNTS_DB_PATH) && fs.statSync(ACCOUNTS_DB_PATH).size > 0) {
        return await loginIfAlreadyMigrated();
    }

    const lockInfo = acquireEncryptionLock();
    if (!lockInfo) {
        await showStartupMessageBox({
            type: 'warning',
            title: 'Einrichtung läuft bereits',
            message: 'Eine andere WorkFlow-Manager-Instanz richtet das Login-System für diesen Datenordner gerade ein.',
            detail: 'Bitte diese App schließen und nach Abschluss auf dem anderen PC erneut starten.'
        });
        return false;
    }

    try {
        if (fs.existsSync(ACCOUNTS_DB_PATH) && fs.statSync(ACCOUNTS_DB_PATH).size > 0) {
            releaseEncryptionLock(lockInfo);
            return await loginIfAlreadyMigrated();
        }

        await showStartupMessageBox({
            type: 'info',
            title: 'Login-System wird eingerichtet',
            message: 'Für diesen Datenordner wird jetzt erstmals ein Nutzerkonto angelegt.',
            detail: 'Die lokale Key.txt wird danach nicht mehr benötigt, bleibt aber vorerst unverändert bestehen. Lege jetzt dein Konto an.'
        });

        const account = await promptCreateFirstAccount({
            title: 'Erstes Konto anlegen',
            message: 'Nutzername und Passwort für dein Konto festlegen.',
            detail: 'Dieses erste Konto bekommt automatisch Schreibrechte und Adminlevel.'
        });
        if (!account) return false;

        accountsDb = dbFunctions.initAccountsDatabase(ACCOUNTS_DB_PATH);
        const normalizedUsername = await dbFunctions.createAccount(accountsDb, {
            username: account.username,
            password: account.password,
            dbKeyBuffer: Buffer.from(key, 'hex'),
            canWrite: true,
            isAdmin: true
        });
        try {
            await grantFirstAccountRights(key, normalizedUsername);
        } catch (err) {
            // Ohne Rechte waere das Konto unbrauchbar und der naechste Start
            // kaeme nicht mehr hierher - die eben angelegte Datei verwerfen.
            try { accountsDb.close(); } catch (closeErr) { /* Originalfehler behalten */ }
            accountsDb = null;
            fs.unlinkSync(ACCOUNTS_DB_PATH);
            throw err;
        }

        // Explizite Erfolgsmeldung VOR jeglicher weiterer Aktion - die Key.txt
        // wird bewusst NICHT automatisch geloescht (kein Risiko ohne Rueckweg).
        await showStartupMessageBox({
            type: 'info',
            title: 'Migration abgeschlossen',
            message: 'Das Konto wurde erfolgreich angelegt.',
            detail: `Ab sofort meldest du dich mit Nutzername und Passwort an. Die lokale Key.txt wird nicht mehr benötigt:\n${LOCAL_DB_KEY_PATH}\n\nSie wird NICHT automatisch gelöscht - entferne sie manuell, sobald alle Kollegen ein eigenes Konto angelegt bekommen haben und sich erfolgreich anmelden konnten.`
        });

        databaseKey = key;
        loggedInUsername = normalizedUsername;
        loginAccountRow = await dbFunctions.getAccount(accountsDb, normalizedUsername);
        offerAdminPasswordSetup = true;
        return true;
    } finally {
        releaseEncryptionLock(lockInfo);
    }
}

// Zentrale Weiche: entscheidet anhand von accounts.sqlite und dem Zustand der
// drei verschluesselten Datenbanken, welcher der drei Faelle aus dem Plan
// zutrifft (normaler Login / komplett neuer Ordner / Migration einer
// bestehenden Key.txt-Installation). Setzt bei Erfolg databaseKey,
// loggedInUsername, loginAccountRow und accountsDb. Rueckgabe false bedeutet:
// Nutzer hat abgebrochen oder ein Fehler wurde bereits als Dialog gezeigt -
// initializeApp() beendet die App in diesem Fall.
async function establishSessionAndDatabaseKey() {
    const accountsFileUsable = fs.existsSync(ACCOUNTS_DB_PATH) && (() => {
        try { return fs.statSync(ACCOUNTS_DB_PATH).size > 0; } catch (err) { return false; }
    })();

    if (accountsFileUsable) {
        await setStartupStatus('Anmeldung wird vorbereitet …');
        accountsDb = dbFunctions.initAccountsDatabase(ACCOUNTS_DB_PATH);
        const session = await promptLogin(accountsDb);
        if (!session) return false;
        databaseKey = session.key;
        loggedInUsername = session.username;
        loginAccountRow = session.account;
        return await confirmStartupApproval();
    }

    const states = getDatabaseFileStates();
    assertNoUnknownDatabaseStates(states);
    const isBrandNewFolder = states.every(s => s.kind === 'missing');

    if (isBrandNewFolder) {
        return await setupBrandNewFolderWithFirstAccount();
    }
    return await migrateExistingInstallationToAccounts();
}

// Wurde diese Version von Hand installiert, obwohl sie eine Admin-Freigabe
// braucht, die es hier noch nicht gibt? Dann stellt sie die Datenbank nicht um.
// Muss VOR initDatabase() laufen, daher die Zugriffe ohne Schema-Aenderung.
// Ein Admin kann hier direkt freigeben - sonst gaebe es keinen Ausweg, wenn
// nirgends mehr die alte Version laeuft.
async function confirmStartupApproval() {
    if (!app.isPackaged || !updateShared.evaluateKinds(UPDATE_KINDS, '0.0.0', app.getVersion()).approval) return true;

    const hasTable = (handle, name) => !!handle.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
    const own = await dbFunctions.withExistingDatabase(DB_PATH, databaseKey, handle =>
        (!hasTable(handle, 'account_rights_meta') || !hasTable(handle, 'account_rights')) ? null : {
            source: userRights.getUpdateSource(handle),
            isAdmin: userRights.getAccountRights(handle, loginAccountRow).isAdmin
        });
    // Netzlaufwerk: Wer die Dateien dorthin kopiert, hat schon entschieden.
    if (!own || own.source !== 'github') return true;

    return dbFunctions.withExistingDatabase(USERS_DB_PATH, databaseKey, async handle => {
        if (!hasTable(handle, 'app_meta')) return true;
        const { approval } = updateShared.evaluateKinds(UPDATE_KINDS, dbFunctions.getMinAppVersion(handle) || '0.0.0', app.getVersion());
        if (!approval || getDecisionFor(approval, handle).state === 'approved') return true;

        const { response } = await showStartupMessageBox({
            type: 'warning',
            title: 'Diese Version ist noch nicht freigegeben',
            message: own.isAdmin
                ? `Version ${app.getVersion()} bringt große Änderungen mit. Gibst du sie frei, müssen alle anderen Programme ebenfalls aktualisiert werden.`
                : `Version ${app.getVersion()} bringt große Änderungen mit und muss erst von einem Admin freigegeben werden. Bitte nutze bis dahin die bisherige Version.`,
            detail: own.isAdmin ? 'Ohne Freigabe bleibt die Datenbank unverändert.' : '',
            buttons: own.isAdmin ? ['Freigeben und starten', 'Beenden'] : ['Beenden'],
            defaultId: own.isAdmin ? 1 : 0,
            cancelId: own.isAdmin ? 1 : 0
        });
        if (!own.isAdmin || response !== 0) return false;
        await dbFunctions.setUpdateDecision(handle, { version: approval, decision: 'approved', by: loggedInUsername });
        return true;
    });
}

// Das Admin-Kennwort liegt seit 3.49.0 verschluesselt in der Datenbank (siehe
// userRights.js). In config.json steht nur noch dieser Platzhalter, zu dem kein
// Kennwort passt: Aeltere Versionen starten ohne formal gueltigen Hash nicht und
// koennten sich dann auch nicht mehr selbst aktualisieren. Nicht entfernen.
const ADMIN_HASH_PLACEHOLDER = '0'.repeat(32) + ':' + '0'.repeat(128);

const DEFAULT_CONFIG = {
    adminPasswordHash: ADMIN_HASH_PLACEHOLDER,
    headerInfoText: '',
    chatEnabled: true,
    // Legt zentral fest, ob Mehrfachauswahl/Kopieren von Arbeitsschritten Admin
    // Level erfordert (true, Standard) oder fuer alle Nutzer erlaubt ist (false).
    multiCopyRequiresAdmin: true,
    // Optionaler Schutz fuer manuelle Statusaenderungen an Master-Schritten.
    // Standard AUS erhaelt das bisherige Verhalten, bis ein Admin ihn aktiviert.
    masterStatusRequiresAdmin: false,
    // Fenster "Master Status" (Button neben "Verlauf", nur Admin Level), seit
    // 3.45.0. Standard AN; im Admin Bereich (Status-Optionen) abschaltbar.
    masterStatusWindowEnabled: true,
    // Automatisches Backup (siehe Admin Bereich, Karte "Automatisches Backup"):
    // backupEnabled=false schaltet die automatische Pruefung komplett ab, ein
    // manuelles "Jetzt sichern" bleibt davon unabhaengig immer moeglich.
    // backupIntervalDays: alle wie viele Tage automatisch gesichert wird (1-7).
    // backupRetentionDays: wie viele Tagesbackups aufbewahrt werden (14-28).
    backupEnabled: true,
    backupIntervalDays: 1,
    backupRetentionDays: 14, // Anzahl aufbewahrter Tagesbackups (Name aus aelteren Versionen)
    backupRedundantEnabled: false, // zusaetzlich in einen zweiten Ordner sichern
    backupRedundantPath: null,
    // Zeiterfassung (Beta, seit 3.25.0): standardmaessig AUS, damit die
    // Funktion gezielt zum Testen freigeschaltet werden kann, ohne bei allen
    // Kollegen sofort in der Oberflaeche aufzutauchen.
    timeTrackingEnabled: false,
    // Schaltet die Zeiterfassung auf Arbeitsschritte ein, die von Hand angelegt
    // wurden (siehe entries.is_manual), z.B. Nacharbeiten -
    // im Unterschied zu timeTrackingEnabled=true, was sie fuer ALLE
    // Arbeitsschritte freischaltet. Beide Schalter schliessen sich gegenseitig
    // aus (siehe config:setTimeTrackingMode); Standard AUS erhaelt das
    // bisherige Verhalten bestehender Installationen.
    timeTrackingManualOnly: false,
    // "Zeitstempel manuell waehlen" (seit 3.44.0, Testphase): Nutzer duerfen
    // einer Einzelbuchung einen anderen Zeitstempel (wann gearbeitet wurde)
    // geben. Der Erfassungszeitpunkt wird trotzdem immer automatisch gespeichert.
    timeTrackingManualTimestamp: false
};

function hashPassword(plainPassword) {
    const salt = crypto.randomBytes(16).toString('hex');
    const hash = crypto.scryptSync(plainPassword, salt, 64).toString('hex');
    return `${salt}:${hash}`;
}

function isValidPasswordHashFormat(storedHash) {
    if (typeof storedHash !== 'string') return false;
    const parts = storedHash.split(':');
    return parts.length === 2
        && /^[0-9a-f]{32}$/i.test(parts[0])
        && /^[0-9a-f]{128}$/i.test(parts[1]);
}

function verifyPasswordHash(plainPassword, storedHash) {
    // Eine manipulierte/beschaedigte config.json darf den Main-Prozess nicht
    // durch scryptSync/Buffer.from zum Absturz bringen. Ungueltiges Format ist
    // schlicht ein fehlgeschlagener Login.
    if (!isValidPasswordHashFormat(storedHash)) return false;
    try {
        const [salt, hash] = storedHash.split(':');
        const hashToVerify = crypto.scryptSync(String(plainPassword || ''), salt, 64).toString('hex');
        const a = Buffer.from(hash, 'hex');
        const b = Buffer.from(hashToVerify, 'hex');
        if (a.length !== b.length) return false;
        return crypto.timingSafeEqual(a, b);
    } catch (err) {
        console.error('Admin-Passwort-Hash konnte nicht geprüft werden:', err);
        return false;
    }
}

function normalizeConfigObject(parsed) {
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('config.json enthaelt kein gueltiges Konfigurationsobjekt.');
    }

    const normalized = { ...DEFAULT_CONFIG, ...parsed };
    if (!isValidPasswordHashFormat(normalized.adminPasswordHash)) {
        normalized.adminPasswordHash = ADMIN_HASH_PLACEHOLDER;
    }
    return normalized;
}

function getConfigSwapPaths() {
    return {
        temp: CONFIG_PATH + '.tmp',
        previous: CONFIG_PATH + '.previous',
        lock: CONFIG_PATH + '.lock'
    };
}

function recoverConfigSwapIfNeeded() {
    const paths = getConfigSwapPaths();
    // Prozess-/PC-Abbruch genau zwischen "config -> previous" und
    // "temp -> config": die letzte gueltige Config automatisch retten.
    if (!fs.existsSync(CONFIG_PATH) && fs.existsSync(paths.previous)) {
        fs.renameSync(paths.previous, CONFIG_PATH);
    }
}

function readConfigStrict() {
    recoverConfigSwapIfNeeded();
    const raw = fs.readFileSync(CONFIG_PATH, 'utf-8');
    return normalizeConfigObject(JSON.parse(raw));
}

function loadConfig({ allowCreate = false } = {}) {
    // Fail closed: Eine vorhandene, aber unlesbare/beschaedigte config.json darf
    // niemals still durch Standardwerte ersetzt
    // werden. Eine neue Config darf nur beim kontrollierten App-Start angelegt
    // werden (allowCreate=true), niemals bei spaeteren IPC-/Polling-Aufrufen.
    try {
        return readConfigStrict();
    } catch (err) {
        if (!err || err.code !== 'ENOENT') {
            console.error('Fehler beim Lesen der config.json:', err);
            throw new Error(`config.json konnte nicht sicher gelesen werden: ${err && err.message ? err.message : String(err)}`);
        }
        if (!allowCreate) {
            throw new Error('config.json ist nicht erreichbar oder nicht vorhanden. Aus Sicherheitsgründen wurde keine neue Standard-Konfiguration angelegt.');
        }
    }

    const initialConfig = { ...DEFAULT_CONFIG };

    // Exklusiv anlegen: Falls ein anderer Client die Datei zwischen unserem
    // Leseversuch und dem Schreiben erzeugt, dessen Konfiguration nicht
    // ueberschreiben.
    try {
        fs.writeFileSync(CONFIG_PATH, JSON.stringify(initialConfig, null, 2), { encoding: 'utf-8', flag: 'wx' });
        return initialConfig;
    } catch (err) {
        if (err && err.code === 'EEXIST') {
            return readConfigStrict();
        }
        throw err;
    }
}

function saveConfig(config) {
    const normalized = normalizeConfigObject(config);
    const paths = getConfigSwapPaths();
    const serialized = JSON.stringify(normalized, null, 2);

    // Unter dem Config-Write-Lock erst eine vollstaendige, wieder lesbare Temp-
    // Datei schreiben. Die bisherige Config bleibt bis zum finalen Swap erhalten.
    try { if (fs.existsSync(paths.temp)) fs.unlinkSync(paths.temp); } catch (err) { /* unten wird Schreiben erneut versucht */ }
    fs.writeFileSync(paths.temp, serialized, 'utf-8');
    normalizeConfigObject(JSON.parse(fs.readFileSync(paths.temp, 'utf-8'))); // Schreibkontrolle

    try {
        if (fs.existsSync(paths.previous)) fs.unlinkSync(paths.previous);
        if (fs.existsSync(CONFIG_PATH)) fs.renameSync(CONFIG_PATH, paths.previous);
        fs.renameSync(paths.temp, CONFIG_PATH);
        if (fs.existsSync(paths.previous)) fs.unlinkSync(paths.previous);
    } catch (err) {
        try {
            if (!fs.existsSync(CONFIG_PATH) && fs.existsSync(paths.previous)) {
                fs.renameSync(paths.previous, CONFIG_PATH);
            }
        } catch (restoreErr) {
            console.error('config.json konnte nach einem Schreibfehler nicht automatisch wiederhergestellt werden:', restoreErr);
        }
        throw err;
    } finally {
        try { if (fs.existsSync(paths.temp)) fs.unlinkSync(paths.temp); } catch (err) { /* best effort */ }
    }
}

// Rein lesende Variante von loadConfig() fuer haeufige Abfragen (Polling):
// legt NIEMALS eine neue config.json an und schreibt auch sonst nichts.
// loadConfig() selbst arbeitet ebenfalls fail-closed; fuer Polling ist ein
// geworfener Fehler bei einem kurzen Netzlaufwerk-Aussetzer aber unpraktisch.
// Deshalb liefert diese Variante bei einem Lesefehler null und der Aufrufer
// behaelt einfach seinen letzten bekannten Stand bei.
function loadConfigReadOnly() {
    try {
        return readConfigStrict();
    } catch (err) {
        return null;
    }
}

let currentConfig = null;

// ==========================================
// RECHTE DER KONTEN UND ADMIN-KENNWORT (siehe userRights.js)
// ==========================================
function getLegacyAdminHash(config) {
    const hash = config && config.adminPasswordHash;
    return hash && hash !== ADMIN_HASH_PLACEHOLDER ? hash : null;
}

// Direkt nach dem Anlegen des ersten Kontos, noch bevor die Datenbanken
// regulaer geoeffnet werden.
async function grantFirstAccountRights(key, username) {
    const account = await dbFunctions.getAccount(accountsDb, username);
    const handle = dbFunctions.initDatabase(DB_PATH, key);
    try {
        await dbFunctions.withRetry(
            () => userRights.startWithFirstAccount(handle, account, getLegacyAdminHash(loadConfigReadOnly())),
            'startWithFirstAccount'
        );
    } finally {
        handle.close();
    }
}

// Nach dem Oeffnen der Datenbanken: beim ersten Start mit 3.49.0 die bisherigen
// Rechte und das Admin-Kennwort uebernehmen, danach die Rechte der Anmeldung
// feststellen.
async function initializeAccountRights() {
    const accounts = await dbFunctions.listAccountRows(accountsDb);
    await dbFunctions.withRetry(
        () => userRights.migrateOnce(db, accounts, getLegacyAdminHash(currentConfig)),
        'migrateAccountRights'
    );
    removeAdminPasswordFromConfig();

    const rights = userRights.getAccountRights(db, loginAccountRow);
    loginRightsConfirmed = rights.confirmed;
    loggedInCanWrite = rights.canWrite;
    loggedInIsAdminAccount = rights.isAdmin;
    loggedInIsLeadAccount = rights.isLead;
    leadSessionActive = rights.isLead;
    adminSessionUnlocked = rights.isAdmin;
    adminSessionSource = rights.isAdmin ? 'account' : null;
}

// Erst NACH der Uebernahme in die Datenbank aufrufen. Schlaegt es fehl (z.B.
// Datei gesperrt), versucht es der naechste Start erneut - ausgewertet wird
// der Wert aus config.json ohnehin nicht mehr.
function removeAdminPasswordFromConfig() {
    if (!getLegacyAdminHash(currentConfig)) return;
    let lockInfo = null;
    try {
        lockInfo = acquireConfigWriteLock();
        const fresh = loadConfig();
        fresh.adminPasswordHash = ADMIN_HASH_PLACEHOLDER;
        saveConfig(fresh);
        currentConfig = fresh;
    } catch (err) {
        console.error('[Admin-Kennwort] Konnte nicht aus config.json entfernt werden:', err);
    } finally {
        releaseConfigWriteLock(lockInfo);
    }
}

// Live-Rechte des eingeloggten Kontos (kein Caching): Aenderungen durch einen
// Admin wirken sofort auch in laufenden Sitzungen.
async function getOwnAccountRights() {
    if (!loginRightsConfirmed || !loggedInUsername || !accountsDb) return userRights.NO_RIGHTS;
    return userRights.getAccountRights(db, await dbFunctions.getAccount(accountsDb, loggedInUsername));
}

async function requireAccount(username) {
    const account = await dbFunctions.getAccount(accountsDb, username);
    if (!account) throw createUserError(`Konto "${username}" nicht gefunden.`);
    return account;
}

function assertPasswordLength(password) {
    if (String(password || '').length < MIN_ACCOUNT_PASSWORD_LENGTH) {
        throw createUserError(`Passwort zu kurz (mindestens ${MIN_ACCOUNT_PASSWORD_LENGTH} Zeichen).`);
    }
}

async function saveAccountRights(account, changes) {
    await dbFunctions.withRetry(() => userRights.setAccountRights(db, account, changes), 'setAccountRights');
}

// Das letzte Admin-Konto bleibt immer bestehen, auch wenn es ein Admin-Kennwort
// gibt: Wird das vergessen, kaeme man sonst nur noch ueber die Wiederherstellung
// mit der Key.txt in den Admin Bereich.
async function assertNotLastAdmin(account) {
    if (!userRights.getAccountRights(db, account).isAdmin) return;
    const accounts = await dbFunctions.listAccountRows(accountsDb);
    if (accounts.some(a => a.username !== account.username && userRights.getAccountRights(db, a).isAdmin)) return;
    throw createUserError('Das ist das letzte Konto mit Adminlevel. Bitte zuerst einem anderen Konto Adminlevel geben.');
}

// Aendert das Passwort eines Kontos und zieht den Fingerabdruck der Rechte nach.
async function changeAccountPassword(account, password, dbKeyBuffer) {
    await dbFunctions.updateAccountPassword(accountsDb, account.username, { password: String(password), dbKeyBuffer });
    try {
        const next = await dbFunctions.getAccount(accountsDb, account.username);
        await dbFunctions.withRetry(() => userRights.updateAccountFingerprint(db, account, next), 'updateAccountFingerprint');
    } catch (err) {
        // Sonst gaelte das neue Passwort, aber ohne Rechte.
        await dbFunctions.restoreAccountPassword(accountsDb, account);
        throw err;
    }
    if (account.username === loggedInUsername) updateRememberedPassword(account.username, String(password));
}

// Nach dem Anlegen des ersten Kontos (Ersteinrichtung oder Wiederherstellung).
async function promptAdminPasswordSetup() {
    const detail = userRights.getAdminPasswordHash(db)
        ? 'Mit "Später" bleibt das bisherige Admin-Kennwort gültig.'
        : 'Damit lässt sich das Admin Level auch mit Konten ohne Adminlevel aktivieren. Du kannst es auch später in den Einstellungen festlegen.';
    let values = {};
    let error = '';
    let focus = 'password';
    while (true) {
        const result = await showStartupMessageBox({
            type: 'info',
            title: 'Admin-Kennwort festlegen',
            message: 'Lege ein Kennwort für die Einstellungen fest.',
            detail,
            error,
            inputs: [
                { name: 'password', label: `Admin-Kennwort (mindestens ${MIN_ACCOUNT_PASSWORD_LENGTH} Zeichen)`, type: 'password', value: values.password, autofocus: focus === 'password' },
                { name: 'passwordRepeat', label: 'Admin-Kennwort wiederholen', type: 'password', value: values.passwordRepeat, autofocus: focus === 'passwordRepeat' }
            ],
            buttons: ['Festlegen', 'Später'],
            defaultId: 0,
            cancelId: 1
        });
        if (result.response !== 0) return;
        values = result.values || {};
        // trim() wie bei changeAdminPassword() im Frontend
        const password = String(values.password || '').trim();
        if (password.length < MIN_ACCOUNT_PASSWORD_LENGTH) {
            error = `Das Kennwort ist zu kurz (${password.length} von mindestens ${MIN_ACCOUNT_PASSWORD_LENGTH} Zeichen).`;
            focus = 'password';
        } else if (password !== String(values.passwordRepeat || '').trim()) {
            error = 'Die beiden Kennwörter stimmen nicht überein.';
            focus = 'passwordRepeat';
        } else {
            await dbFunctions.withRetry(() => userRights.setAdminPasswordHash(db, hashPassword(password)), 'setAdminPasswordHash');
            return;
        }
    }
}

// ==========================================
// FENSTER ERSTELLEN
// ==========================================
const WINDOW_SIZE = { width: 1400, height: 900 };

// Startgroesse ist zugleich Mindestgroesse, aber nie groesser als der Bildschirm:
// sonst laege auf kleinen Laptops oder bei hoher Skalierung ein Teil ausserhalb.
function getWindowSize(display) {
    return {
        width: Math.min(WINDOW_SIZE.width, display.workAreaSize.width),
        height: Math.min(WINDOW_SIZE.height, display.workAreaSize.height)
    };
}

function keepMinimumSize(win) {
    const apply = () => {
        if (win.isDestroyed()) return;
        const { width, height } = getWindowSize(screen.getDisplayMatching(win.getBounds()));
        win.setMinimumSize(width, height);
    };
    apply();
    win.on('moved', apply); // z.B. auf einen kleineren zweiten Bildschirm
    screen.on('display-metrics-changed', apply);
    win.once('closed', () => screen.removeListener('display-metrics-changed', apply));
}

async function createWindow() {
    // Hauptfenster erst anzeigen, wenn der Renderer wirklich geladen wurde.
    // Das Startfenster kann dabei komplett unsichtbar bleiben, sofern keine
    // Nutzerinteraktion erforderlich war. So entsteht weder ein weisses Zwischenfenster
    // noch ein "unsichtbarer" Zustand,
    // falls workflow-manager.html einmal nicht geladen werden kann.
    Menu.setApplicationMenu(null);

    const win = new BrowserWindow({
        ...getWindowSize(screen.getPrimaryDisplay()),
        show: false,
        backgroundColor: isDarkModePreferred() ? DARK_WINDOW_BACKGROUND : '#f3f4f6',
        icon: path.join(__dirname, 'icon.ico'),
        autoHideMenuBar: true,
        webPreferences: {
            preload: path.join(__dirname, 'preload.js'),
            contextIsolation: true,
            nodeIntegration: false
        }
    });
    keepMinimumSize(win);
    chatNotice.start(win);
    attachCloseGuard(win, { ipcMain, app, dialog });

    const ready = new Promise((resolve, reject) => {
        let settled = false;
        const finishOk = () => {
            if (settled) return;
            settled = true;
            if (!win.isDestroyed()) {
                win.show();
                win.focus();
            }
            resolve(win);
        };
        const finishError = (_event, errorCode, errorDescription, validatedURL, isMainFrame) => {
            if (isMainFrame === false || settled) return;
            settled = true;
            reject(new Error(`Hauptfenster konnte nicht geladen werden (${errorCode}): ${errorDescription}${validatedURL ? `\n${validatedURL}` : ''}`));
        };
        win.once('ready-to-show', finishOk);
        win.webContents.once('did-fail-load', finishError);
        win.once('closed', () => {
            if (!settled) {
                settled = true;
                reject(new Error('Hauptfenster wurde während des Ladens geschlossen.'));
            }
        });
    });

    win.loadFile('workflow-manager.html', { query: { version: RUNNING_APP_VERSION, ...(isDarkModePreferred() ? { theme: 'dark' } : {}) } });
    // win.webContents.openDevTools();
    return ready;
}

// ==========================================
// APP-START: Datenordner ermitteln, Datenbank öffnen, Fenster erstellen
// ==========================================
async function initializeApp() {
    await setStartupStatus('Lokale Installation wird geprüft …');
    assertLocalAppDirectoriesWritable();
    const localSettings = loadLocalSettings();
    let chosenDir = null;

    const savedDataDir = localSettings && typeof localSettings.dataDir === 'string'
        ? localSettings.dataDir.trim()
        : '';

    if (savedDataDir) {
        if (fs.existsSync(savedDataDir)) {
            chosenDir = savedDataDir;
        } else {
            // Zuletzt verwendeter Ordner nicht erreichbar (z.B. Netzlaufwerk
            // gerade nicht verbunden) - erneut abfragen statt abzustürzen.
            await showStartupMessageBox({
                type: 'warning',
                title: 'Datenordner nicht erreichbar',
                message: `Der zuletzt verwendete Datenordner ist gerade nicht erreichbar:\n${savedDataDir}\n\nBitte prüfen, ob das Netzlaufwerk verbunden ist, oder einen anderen Ordner auswählen.`
            });
            chosenDir = await chooseDataDirectory();
        }
    } else {
        // Erster Start dieser App auf diesem PC
        await showStartupMessageBox({
            type: 'info',
            title: 'Willkommen beim WorkFlow Manager',
            message: 'Beim ersten Start bitte den gemeinsamen Datenordner auswählen (z.B. ein Ordner auf eurem Netzlaufwerk). Dort werden Datenbank, Anhänge und Konfiguration gespeichert - alle Nutzer sollten hier denselben Ordner wählen.'
        });
        chosenDir = await chooseDataDirectory();
    }

    if (!chosenDir) {
        // Nutzer hat die Ordnerauswahl abgebrochen - ohne Datenordner kann die App nicht arbeiten
        app.quit();
        return;
    }

    await setStartupStatus('Datenordner wird vorbereitet …', chosenDir);
    setupPathsForDataDir(chosenDir);
    saveLocalSettings({ dataDir: chosenDir });

    try {
        // db.js erst hier laden, damit ein fehlendes/falsch gebautes natives
        // SQLCipher-Binding in dieser Startfehlerbehandlung landet. Native Module
        // werden NICHT ueber den app.asar-Updater verteilt; bei deren Aenderung
        // muss der komplette aktuelle win-unpacked-Ordner installiert werden.
        await setStartupStatus('SQLCipher-Komponenten werden geladen …');
        loadDatabaseFunctions();

        // Eine Standard-config.json nur dann neu anlegen, wenn der Datenordner
        // vor der Datenbank-Initialisierung wirklich wie ein neuer/leerer Ordner
        // aussieht. Bei einem bestehenden Datenbestand darf ein kurzzeitiges
        // ENOENT der config.json niemals alle Einstellungen zuruecksetzen.
        const startupDbStates = getDatabaseFileStates();
        assertNoUnknownDatabaseStates(startupDbStates);
        const allowCreateConfig = !fs.existsSync(CONFIG_PATH)
            && startupDbStates.every(state => state.kind === 'missing' || state.kind === 'empty');

        // Bei einem wirklich neuen/leeren Datenordner die config.json VOR der
        // Verschluesselung anlegen. Hintergrund: Falls das erstmalige Erzeugen der
        // Konfiguration nach bereits erfolgreich angelegten Datenbanken scheitert,
        // wuerde der Ordner beim naechsten Start nicht mehr als "neu" gelten und
        // die sichere Fail-Closed-Logik duerfte die fehlende config.json nicht mehr
        // automatisch mit Standardwerten ersetzen. Durch die fruehe, atomare Anlage
        // bleibt dieser Recovery-Fall sauber beherrschbar.
        if (allowCreateConfig) {
            currentConfig = loadConfig({ allowCreate: true });
        }

        await setStartupStatus('Anmeldung wird geprüft …');
        const sessionOk = await establishSessionAndDatabaseKey();
        if (!sessionOk) {
            app.quit();
            return;
        }

        if (!currentConfig) {
            currentConfig = loadConfig({ allowCreate: false });
        }
        await setStartupStatus('Datenbanken werden geöffnet …');
        db = dbFunctions.initDatabase(DB_PATH, databaseKey);
        chatDb = dbFunctions.initChatDatabase(CHAT_DB_PATH, databaseKey);
        usersDb = dbFunctions.initUsersDatabase(USERS_DB_PATH, databaseKey);
        await initializeAccountRights();
        if (offerAdminPasswordSetup) await promptAdminPasswordSetup();
    } catch (err) {
        console.error('[Startfehler]', err);
        await showStartupMessageBox({
            type: 'error',
            title: 'Datenbank konnte nicht geöffnet werden',
            message: err.message || String(err),
            detail: `Ordner: ${DB_PATH || dataDir || '(nicht gesetzt)'}`,
            buttons: ['Beenden'],
            defaultId: 0,
            cancelId: 0
        });
        app.quit();
        return;
    }

    // Anmeldeliste (siehe Admin Bereich): sofort beim Start EIN Eintrag
    // ("Anmeldung"), danach alle 5 Minuten ein weiterer ("Heartbeat"), solange
    // diese App-Instanz laeuft. Bewusst im Main-Prozess statt ueber den
    // Renderer getriggert - laeuft dadurch zuverlaessig weiter, auch wenn das
    // Fenster minimiert ist (Renderer-Timer koennen in dem Zustand von
    // Windows/Chromium gedrosselt werden, der Main-Prozess nicht).
    recordUserHeartbeatNow();
    setInterval(recordUserHeartbeatNow, USER_HEARTBEAT_INTERVAL_MS);

    // Taegliches Backup (siehe performBackupIfNeeded): einmal beim Start
    // pruefen, danach stuendlich erneut - faengt auch den Fall ab, dass eine
    // Instanz laenger als einen Tag durchgehend geoeffnet bleibt.
    setInterval(runBackupCheck, BACKUP_CHECK_INTERVAL_MS);

    // Update-Quelle GitHub: einmal beim Start (auch Pflichtupdates), danach stuendlich.
    // Ist die Quelle der Ordner, passiert hier nichts.
    refreshGithubIfEnabled();
    setInterval(refreshGithubIfEnabled, GITHUB_UPDATE_CHECK_INTERVAL_MS);

    await setStartupStatus('WorkFlow Manager wird gestartet …');
}

app.whenReady().then(async () => {
    app.on('activate', () => {
        if (BrowserWindow.getAllWindows().length === 0 && db) {
            createWindow().catch(err => {
                console.error('[Fenster] Hauptfenster konnte nicht erneut erstellt werden:', err);
                dialog.showErrorBox('WorkFlow Manager', err.message || String(err));
            });
        }
    });

    try {
        await createStartupWindow();
        await initializeApp();
        if (db) {
            await setStartupStatus('Oberfläche wird geladen …');
            await createWindow();
            closeStartupWindow();
            // Erst bei offenem Fenster. Vor dem Backup, damit es keine Dateien
            // kopiert, die gerade geloescht werden.
            cleanupTrashAtStartup().then(runBackupCheck);
        }
    } catch (err) {
        console.error('[Unbehandelter Startfehler]', err);
        try {
            await showStartupMessageBox({
                type: 'error',
                title: 'WorkFlow Manager konnte nicht gestartet werden',
                message: err && err.message ? err.message : String(err),
                buttons: ['Beenden'],
                defaultId: 0,
                cancelId: 0
            });
        } catch (dialogErr) {
            dialog.showErrorBox('WorkFlow Manager konnte nicht gestartet werden', err && err.message ? err.message : String(err));
        }
        app.quit();
    }
});

app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => {
    try { if (db) db.close(); } catch (err) { /* ignorieren, App schließt ohnehin */ }
    try { if (chatDb) chatDb.close(); } catch (err) { /* ignorieren, App schließt ohnehin */ }
    try { if (usersDb) usersDb.close(); } catch (err) { /* ignorieren, App schließt ohnehin */ }
    try { if (accountsDb) accountsDb.close(); } catch (err) { /* ignorieren, App schließt ohnehin */ }
});

// ==========================================
// KLEINER HELFER: Fehler aus DB-Zugriffen in ein einheitliches
// { success, data/error } Format für den Renderer übersetzen.
// ==========================================
// Versucht, die Haupt- bzw. Chat-Datenbankverbindung neu zu oeffnen (schliesst
// die evtl. "tote" alte Verbindung zuerst, ignoriert Fehler dabei bewusst).
// Wird gebraucht, weil ein Netzlaufwerk-Verbindungsabbruch das offene
// Datei-Handle von better-sqlite3 dauerhaft ungueltig machen kann, selbst
// nachdem das Netzlaufwerk laengst wieder erreichbar ist - ohne aktives
// Neu-Oeffnen wuerde die App sonst bis zum manuellen Neustart fehlerhaft bleiben.
function tryReopenDb() {
    try {
        try { if (db) db.close(); } catch (e) { /* alte Verbindung ignorieren */ }
        db = dbFunctions.initDatabase(DB_PATH, databaseKey);
        return true;
    } catch (e) {
        console.error('[DB] Neuverbindung fehlgeschlagen:', e.message);
        return false;
    }
}

function tryReopenChatDb() {
    try {
        try { if (chatDb) chatDb.close(); } catch (e) { /* alte Verbindung ignorieren */ }
        chatDb = dbFunctions.initChatDatabase(CHAT_DB_PATH, databaseKey);
        return true;
    } catch (e) {
        console.error('[Chat-DB] Neuverbindung fehlgeschlagen:', e.message);
        return false;
    }
}

function tryReopenUsersDb() {
    try {
        try { if (usersDb) usersDb.close(); } catch (e) { /* alte Verbindung ignorieren */ }
        usersDb = dbFunctions.initUsersDatabase(USERS_DB_PATH, databaseKey);
        return true;
    } catch (e) {
        console.error('[Anmeldeliste-DB] Neuverbindung fehlgeschlagen:', e.message);
        return false;
    }
}

// accounts.sqlite ist UNVERSCHLUESSELT (kein databaseKey noetig) - trotzdem
// vom selben Netzlaufwerk-Abbruch betroffen wie die anderen drei Datenbanken.
function tryReopenAccountsDb() {
    try {
        try { if (accountsDb) accountsDb.close(); } catch (e) { /* alte Verbindung ignorieren */ }
        accountsDb = dbFunctions.initAccountsDatabase(ACCOUNTS_DB_PATH);
        return true;
    } catch (e) {
        console.error('[Konten-DB] Neuverbindung fehlgeschlagen:', e.message);
        return false;
    }
}

// WICHTIG: Es laufen mehrere Hintergrund-Abfragen gleichzeitig (Arbeitsschritt-
// Liste alle 6s, Team-Chat alle 5s, DB-Ping alle 7s). Bemerken zwei davon fast
// gleichzeitig einen Verbindungsfehler, darf NICHT jede fuer sich die
// Verbindung schliessen/neu oeffnen - sonst kann die eine Abfrage der anderen
// mitten in der Benutzung die Verbindung wegschliessen. Ein gemeinsames
// "laeuft gerade"-Promise sorgt dafuer, dass alle wartenden Aufrufe dasselbe
// Ergebnis abwarten, statt sich gegenseitig zu stoeren.
let reconnectInProgress = null;

function reconnectDatabases() {
    if (reconnectInProgress) return reconnectInProgress; // schon jemand am Neuverbinden - einfach mitwarten

    reconnectInProgress = Promise.resolve()
        .then(() => {
            const dbOk = tryReopenDb();
            const chatOk = tryReopenChatDb();
            const usersOk = tryReopenUsersDb();
            const accountsOk = tryReopenAccountsDb();
            // safeDbCall() wiederholt danach genau die urspruengliche Aktion.
            // Deshalb reicht es hier, wenn mindestens eine Verbindung wieder
            // hergestellt werden konnte: War es die falsche DB, schlaegt der
            // eigentliche Retry sauber erneut fehl. Ein Ausfall einer voellig
            // unabhaengigen DB darf dagegen einen erfolgreichen Retry nicht
            // verhindern.
            return dbOk || chatOk || usersOk || accountsOk;
        })
        .finally(() => {
            reconnectInProgress = null;
        });

    return reconnectInProgress;
}

// Erkennt Fehler, die auf ein unterbrochenes/beschaedigtes Datei-Handle
// hindeuten (Netzlaufwerk-Abbruch) - NICHT einfache Sperren (SQLITE_BUSY/
// LOCKED, werden schon von withRetry behandelt) und NICHT logische
// Constraint-Verletzungen (z.B. doppelter Status-Name).
function isReconnectableDbError(err) {
    if (!err) return false;
    if (err.code === 'SQLITE_BUSY' || err.code === 'SQLITE_LOCKED') return false;
    if (err.code && err.code.startsWith('SQLITE_CONSTRAINT')) return false;
    if (err.code && err.code.startsWith('SQLITE_')) return true;
    if (err.code === 'ENOENT' || err.code === 'EIO' || err.code === 'ENOTCONN' || err.code === 'EBUSY') return true;
    // better-sqlite3 wirft bei Zugriff auf eine bereits geschlossene Verbindung
    // eine TypeError OHNE .code - z.B. wenn eine andere, gleichzeitig laufende
    // Abfrage die Verbindung gerade neu geoeffnet hat. Auch das ist ein
    // klarer Kandidat fuer "einfach nochmal versuchen".
    if (/database connection is not open/i.test(err.message || '')) return true;
    return false;
}

async function safeDbCall(fn) {
    try {
        const data = await fn();
        return { success: true, data };
    } catch (err) {
        if (isReconnectableDbError(err)) {
            console.warn('[DB] Verbindung wirkt unterbrochen, versuche Neuverbindung...', err && err.message ? err.message : String(err));
            const reconnected = await reconnectDatabases();
            if (reconnected) {
                try {
                    const data = await fn(); // erneuter Versuch mit frischer Verbindung
                    return { success: true, data };
                } catch (err2) {
                    err = err2; // fuer die Fehlermeldung unten den neuesten Fehler verwenden
                }
            }
        }

        console.error('[DB-Fehler]', err);
        const isBusy = err && (err.code === 'SQLITE_BUSY' || err.code === 'SQLITE_LOCKED');
        const isUniqueViolation = err && (err.code === 'SQLITE_CONSTRAINT_UNIQUE' || /UNIQUE constraint failed/.test(err.message || ''));
        let error;
        if (err && err.isUserError) {
            // Bewusst ausgeloeste Regel-/Berechtigungsmeldung (siehe userError()),
            // KEINE technische Stoerung - unveraendert durchreichen statt sie
            // mit "Datenbankfehler:" zu versehen, was den Nutzer nur verwirren
            // wuerde ("Der laufende Zeitraum kann nicht geloescht werden" ist
            // kein Datenbankfehler).
            error = err.message;
        } else if (isBusy) {
            error = 'Die Datenbank war kurz durch einen anderen Nutzer blockiert. Bitte erneut versuchen.';
        } else if (isUniqueViolation) {
            error = 'Dieser Status-Name existiert bereits.';
        } else {
            error = 'Datenbankfehler: ' + (err && err.message ? err.message : String(err));
        }
        return { success: false, error };
    }
}

// ==========================================
// IPC HANDLER: Konfiguration / Admin-Login
// ==========================================
// Liefert den Kontonamen des im Startfenster eingeloggten Nutzers (seit
// 3.29.0, siehe loggedInUsername/establishSessionAndDatabaseKey) - Grundlage
// fuer die Protokollierung von Aenderungen (Aenderungsverlauf, Chat) sowie
// fuer die Zuordnung der Zeiterfassung. Die fruehere Wahlmoeglichkeit
// zwischen Windows-Nutzername und einem frei eingegebenen Kuerzel wurde
// ersatzlos entfernt - es gibt jetzt nur noch den Kontonamen. Vor 3.29.0
// lieferte diese Funktion den Windows-Anmeldenamen (os.userInfo().username)
// - alle Aufrufer bleiben unveraendert.
function getCurrentUsername() {
    return loggedInUsername || '';
}

ipcMain.handle('system:getUsername', () => {
    return { success: true, username: getCurrentUsername() };
});

ipcMain.handle('config:get', () => {
    // Rein lesend: bei einem kurzen Netzlaufwerk-Aussetzer NICHT versuchen,
    // eine Config neu anzulegen. Wenn frisch lesbar, Cache aktualisieren;
    // andernfalls den letzten sicher geladenen Stand weiterverwenden.
    const freshConfig = loadConfigReadOnly();
    if (freshConfig) currentConfig = freshConfig;
    if (!currentConfig) throw new Error('Konfiguration ist derzeit nicht verfügbar.');
    return {
        dbPath: DB_PATH,
        dataDir: dataDir,
        headerInfoText: currentConfig.headerInfoText || '',
        chatEnabled: currentConfig.chatEnabled !== false, // Standard: aktiviert
        multiCopyRequiresAdmin: currentConfig.multiCopyRequiresAdmin !== false, // Standard: Admin Level noetig
        masterStatusRequiresAdmin: currentConfig.masterStatusRequiresAdmin === true,
        masterStatusWindowEnabled: currentConfig.masterStatusWindowEnabled !== false, // Standard: an
        backupEnabled: currentConfig.backupEnabled !== false,
        backupIntervalDays: clampBackupIntervalDays(currentConfig.backupIntervalDays),
        backupRetentionDays: clampBackupRetentionDays(currentConfig.backupRetentionDays),
        backupRedundantEnabled: currentConfig.backupRedundantEnabled === true,
        backupRedundantPath: currentConfig.backupRedundantPath || '',
        // Zeiterfassung (Beta): Standard AUS - nur wenn ausdruecklich auf true
        // gesetzt, taucht die Funktion in der Oberflaeche auf.
        timeTrackingEnabled: currentConfig.timeTrackingEnabled === true,
        // Nur relevant, wenn timeTrackingEnabled true ist - schraenkt die
        // Erfassung dann auf manuell angelegte Arbeitsschritte ein.
        timeTrackingManualOnly: currentConfig.timeTrackingManualOnly === true,
        timeTrackingManualTimestamp: currentConfig.timeTrackingManualTimestamp === true,
        // Stammdatenfeld, in das der Barcode im Admin Bereich (2a) automatisch
        // uebernommen wird (seit 3.38.0). '' = aus.
        barcodeMirrorField: BARCODE_MIRROR_FIELDS.has(currentConfig.barcodeMirrorField) ? currentConfig.barcodeMirrorField : '',
        reportSettings: readReportSettingsForUi(),
        hideMasterEntries: readHideMasterEntries(),
        // Update-Quelle: 'folder' (Netzlaufwerk) oder 'github' - aus der Datenbank, nicht aus config.json
        updateSource: getUpdateSource()
    };
});

// Update-Quelle umschalten (Admin Bereich): gilt zentral fuer alle Nutzer.
ipcMain.handle('config:setUpdateSource', async (event, source) => {
    if (source !== 'folder' && source !== 'github') {
        return { success: false, error: 'Ungültige Update-Quelle.' };
    }
    try {
        await requireAdminSession();
        await dbFunctions.withRetry(() => userRights.setUpdateSource(db, source), 'setUpdateSource');
    } catch (err) {
        return { success: false, error: err && err.message ? err.message : String(err) };
    }
    lastUpdateSourceRead = 0;
    if (source === 'github') refreshGithubIfEnabled();
    return { success: true };
});

// Erlaubte Zielfelder fuer die automatische Barcode-Uebernahme. "feld6"
// bewusst nicht: wird beim Import ohnehin aus dem Dateinamen gesetzt.
const BARCODE_MIRROR_FIELDS = new Set(['feld1', 'feld2', 'feld4', 'feld3', 'feld5', 'feld7', 'feld8', 'feld9', 'feld10']);

ipcMain.handle('config:setBarcodeMirrorField', (event, field) => {
    const value = String(field || '');
    if (value && !BARCODE_MIRROR_FIELDS.has(value)) {
        return { success: false, error: 'Ungültiges Stammdatenfeld.' };
    }
    // Gehoert zum Fenster "Anlegen" - auch fuer die Teamleitung
    return updateConfigAsAdmin(cfg => { cfg.barcodeMirrorField = value; }, requireElevatedSession);
});

ipcMain.handle('config:setReportSettings', async (event, settings) => {
    try {
        await requireAdminSession();
        await dbFunctions.setReportSettings(db, normalizeReportSettings(settings));
        return { success: true };
    } catch (err) {
        return { success: false, error: err && err.message ? err.message : String(err) };
    }
});

// Speichert den frei editierbaren Info-Text im Header (z.B. Abteilung) -
// landet in config.json, also zentral auf
// dem Netzlaufwerk und für alle Nutzer gleich sichtbar.
ipcMain.handle('config:setHeaderInfo', (event, text) => {
    return updateConfigAsAdmin(cfg => {
        cfg.headerInfoText = String(text || '').slice(0, 200); // grobe Längenbegrenzung
    });
});

// Team-Chat (BETA) global ein-/ausschalten (Admin-Bereich) - gilt zentral
// fuer ALLE Nutzer, da in derselben config.json auf dem Netzlaufwerk gespeichert.
ipcMain.handle('config:setChatEnabled', (event, enabled) => {
    return updateConfigAsAdmin(cfg => { cfg.chatEnabled = !!enabled; });
});

// ==========================================
// ZEITERFASSUNG (Beta, seit 3.25.0)
// ==========================================
// Serverseitig gemerkter Admin-Status. Anders als die reine Frontend-Variable
// isAdminLevelActive laesst sich diese nicht durch Manipulation im
// Renderer-Prozess setzen - noetig, weil bei der Zeiterfassung ausdruecklich
// gilt, dass Nutzer die Zeiten ANDERER nicht sehen duerfen. Alle Kanaele, die
// fremde Zeiten liefern oder aendern, pruefen dieses Flag.
// Gilt nur fuer die aktuelle Sitzung und wird beim Beenden der App verworfen.
let adminSessionUnlocked = false;

// Spiegel des zuletzt gelesenen Adminlevels (siehe getOwnAccountRights). Das ist
// bewusst KEINE dauerhafte Berechtigungsentscheidung: admin:autoUnlock und
// requireAdminSession lesen das Konto frisch, damit Hoch-/Herabstufungen und
// Kontoloeschungen auch in bereits laufenden Sitzungen wirksam werden.
let loggedInIsAdminAccount = false;

// Merkt, wodurch das aktuelle Admin Level freigeschaltet wurde:
// - 'account': Adminlevel-Flag des eingeloggten Kontos; wird vor jeder
//   geschuetzten Aktion erneut geprueft.
// - 'password': gemeinsames Admin-Kennwort; bleibt vom Konten-Flag unabhaengig.
// - null: Admin Level ist gesperrt.
let adminSessionSource = null;

// Teamleitung: Admin-Funktionen der Startseite, Einstellungen nur mit Admin-Kennwort. Nach dem
// Anmelden aktiv, ueber den Knopf in der Kopfzeile abschaltbar.
let loggedInIsLeadAccount = false;
let leadSessionActive = false;

function createUserError(message) {
    const err = new Error(message);
    err.isUserError = true;
    return err;
}

function clearAdminSession() {
    adminSessionUnlocked = false;
    adminSessionSource = null;
}

async function refreshLoggedInAdminAccountStatus() {
    loggedInIsAdminAccount = (await getOwnAccountRights()).isAdmin;
    return loggedInIsAdminAccount;
}

async function requireAdminSession() {
    if (!adminSessionUnlocked) {
        throw createUserError('Für diese Aktion ist ein aktives Admin Level erforderlich.');
    }

    if (adminSessionSource === 'account') {
        if (!await refreshLoggedInAdminAccountStatus()) {
            clearAdminSession();
            throw createUserError('Die Adminberechtigung dieses Kontos wurde entfernt.');
        }
        return;
    }

    if (adminSessionSource !== 'password') {
        // Inkonsistenten Zustand niemals als Adminfreigabe akzeptieren.
        clearAdminSession();
        throw createUserError('Für diese Aktion ist ein aktives Admin Level erforderlich.');
    }
}

// Fuer alles, was Teamleitung UND Admin Level duerfen (Startseite). Globale
// Einstellungen pruefen weiterhin mit requireAdminSession().
async function requireElevatedSession() {
    if (!adminSessionUnlocked && !leadSessionActive) {
        throw createUserError('Für diese Aktion ist Admin Level oder Teamleitung erforderlich.');
    }
    if (adminSessionUnlocked) return requireAdminSession();
    // Live gelesen: Wird die Teamleitung entzogen, wirkt das sofort.
    if (!(await getOwnAccountRights()).isLead) {
        leadSessionActive = false;
        throw createUserError('Die Teamleitungsrechte dieses Kontos wurden entfernt.');
    }
}

async function hasElevatedSession() {
    try {
        await requireElevatedSession();
        return true;
    } catch (err) {
        // Nur fehlende Rechte sind ein Nein. Stoerungen weitergeben, damit
        // safeDbCall neu verbindet und die richtige Meldung zeigt.
        if (!err || !err.isUserError) throw err;
        return false;
    }
}

function acquireConfigWriteLock() {
    const lockPath = getConfigSwapPaths().lock;
    const staleMs = 30 * 1000;
    const attempts = 40; // max. ca. 2 Sekunden warten
    const token = `${process.pid}|${os.hostname()}|${crypto.randomUUID()}`;

    for (let attempt = 0; attempt < attempts; attempt++) {
        if (fs.existsSync(lockPath)) {
            try {
                if (Date.now() - fs.statSync(lockPath).mtimeMs > staleMs) fs.unlinkSync(lockPath);
            } catch (err) { /* Race: Lock ist evtl. schon verschwunden */ }
        }
        try {
            fs.writeFileSync(lockPath, token, { flag: 'wx', encoding: 'utf-8' });
            return { path: lockPath, token };
        } catch (err) {
            if (!err || err.code !== 'EEXIST') throw err;
        }
        const until = Date.now() + 50;
        while (Date.now() < until) { /* kurze synchrone Wartezeit, nur bei seltener Admin-Kollision */ }
    }
    throw createUserError('Die zentrale Konfiguration wird gerade von einem anderen Nutzer geändert. Bitte erneut versuchen.');
}

function releaseConfigWriteLock(lockInfo) {
    if (!lockInfo) return;
    try {
        if (fs.readFileSync(lockInfo.path, 'utf-8') === lockInfo.token) fs.unlinkSync(lockInfo.path);
    } catch (err) { /* best effort / Lock bereits verschwunden */ }
}

async function updateConfigAsAdmin(mutator, requireSession = requireAdminSession) {
    let lockInfo = null;
    try {
        await requireSession();
        lockInfo = acquireConfigWriteLock();
        currentConfig = loadConfig();
        mutator(currentConfig);
        saveConfig(currentConfig);
        return { success: true };
    } catch (err) {
        return { success: false, error: err && err.message ? err.message : String(err) };
    } finally {
        releaseConfigWriteLock(lockInfo);
    }
}

// Prueft SERVERSEITIG, ob der aktuelle Nutzer Zeiten schreiben darf. Ohne
// diese Pruefung koennten Nutzer mit reinen Leserechten ueber die
// Zeiterfassung trotzdem in die Datenbank schreiben - die Sperre im Frontend
// (canWrite()) blendet die Bedienelemente zwar aus, ist aber keine
// verlaessliche Grenze. Ein aktives Admin Level hebt die Sperre auf, genau wie
// beim uebrigen Schreibschutz (siehe canWrite() im Frontend).
//
// Live gelesen (siehe getOwnAccountRights): Schaltet ein Admin das Schreibrecht
// waehrend der laufenden Sitzung eines anderen Nutzers um, wirkt sich das
// sofort beim naechsten schreibenden Aufruf aus.
async function requireWriteAccess() {
    if (adminSessionUnlocked) {
        await requireAdminSession();
        return;
    }
    let rights = userRights.NO_RIGHTS;
    try {
        rights = await getOwnAccountRights();
    } catch (err) {
        console.error('[Schreibrechte] Rechte konnten nicht geladen werden:', err);
    }
    if (!rights.canWrite) {
        throw createUserError('Keine Schreibrechte - diese Änderung ist nicht erlaubt.');
    }
}

// 'on' oder 'off'. Die Wahl "nur neue Arbeitsschritte" (timeTrackingManualOnly,
// Fenster "Zeiten") bleibt unangetastet: der Stand im Fenster des Schalters kann veraltet sein.
ipcMain.handle('config:setTimeTrackingMode', (event, mode) => {
    return updateConfigAsAdmin(cfg => { cfg.timeTrackingEnabled = mode === 'on'; });
});

// Liegt im Fenster "Zeiten" - auch fuer die Teamleitung.
ipcMain.handle('config:setTimeTrackingManualOnly', (event, enabled) => {
    return updateConfigAsAdmin(cfg => { cfg.timeTrackingManualOnly = enabled === true; }, requireElevatedSession);
});

ipcMain.handle('config:setTimeTrackingManualTimestamp', (event, enabled) => {
    return updateConfigAsAdmin(cfg => { cfg.timeTrackingManualTimestamp = enabled === true; }, requireElevatedSession);
});

// Liest "Zeitstempel manuell waehlen" bei JEDER Buchung frisch aus der
// gemeinsamen config.json - schaltet ein Admin die Option ab, koennen auch
// bereits geoeffnete Clients sie nicht weiter nutzen.
function isManualTimestampAllowed() {
    const cfg = loadConfigReadOnly();
    return !!cfg && cfg.timeTrackingManualTimestamp === true;
}

// --- Einzelbuchungen (seit 3.44.0, Testphase) - immer nur EIGENE ---
ipcMain.handle('time:getOwnBookingsForEntry', async (event, entryId) => {
    return safeDbCall(async () => ({
        ...(await dbFunctions.getOwnEntryBookings(db, entryId, getCurrentUsername())),
        manualTimestamp: isManualTimestampAllowed()
    }));
});

ipcMain.handle('time:addOwnBooking', async (event, { entryId, minutes, workAt } = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        return await dbFunctions.addOwnTimeBooking(db, {
            entryId, username: getCurrentUsername(), minutes,
            workAt: isManualTimestampAllowed() ? workAt : undefined
        });
    });
});

ipcMain.handle('time:updateOwnBooking', async (event, { id, minutes, workAt } = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        return await dbFunctions.updateOwnTimeBooking(db, {
            id, username: getCurrentUsername(), minutes,
            workAt: isManualTimestampAllowed() ? workAt : undefined
        });
    });
});

ipcMain.handle('time:deleteOwnBooking', async (event, id) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        return await dbFunctions.deleteOwnTimeBooking(db, { id, username: getCurrentUsername() });
    });
});

ipcMain.handle('time:getOwnBookingsInRange', async (event, { fromIso, toIso } = {}) => {
    return safeDbCall(() => dbFunctions.getOwnTimeBookingsInRange(db, getCurrentUsername(), fromIso, toIso));
});

// Fenster "Zeiten" nach Abrechnungszeitraum: Einzelbuchungen statt Summen.
ipcMain.handle('time:getOwnBookingsForPeriod', async (event, periodId) => {
    return safeDbCall(() => dbFunctions.getOwnTimeBookingsForPeriod(db, getCurrentUsername(), periodId));
});

// --- "Zeiten" eines anderen Nutzers ansehen (nur Admin Level, nur lesend) ---
// Gleiche Abfragen wie bei den eigenen Zeiten, der Nutzer kommt hier aber aus
// der Auswahl im Fenster - deshalb ausschliesslich mit aktivem Admin Level.
function requireTimeUsername(username) {
    if (typeof username !== 'string' || !username.trim() || username.length > 200) {
        throw createUserError('Ungültiger Nutzername.');
    }
    return username.trim();
}

ipcMain.handle('time:listUsers', async () => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.listTimeUsernames(db);
    });
});

ipcMain.handle('time:getUserEntries', async (event, { username, periodId } = {}) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.getOwnTimeEntries(db, requireTimeUsername(username), periodId);
    });
});

ipcMain.handle('time:getUserBookingsForPeriod', async (event, { username, periodId } = {}) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.getOwnTimeBookingsForPeriod(db, requireTimeUsername(username), periodId);
    });
});

ipcMain.handle('time:getUserBookingsInRange', async (event, { username, fromIso, toIso } = {}) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.getOwnTimeBookingsInRange(db, requireTimeUsername(username), fromIso, toIso);
    });
});

// --- Eigene Zeiten (fuer jeden Nutzer) ---
ipcMain.handle('time:getOwnForEntry', async (event, entryId) => {
    return safeDbCall(() => dbFunctions.getOwnTimeForEntry(db, entryId, getCurrentUsername()));
});

ipcMain.handle('time:setOwnForEntry', async (event, { entryId, minutes }) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        return await dbFunctions.setTimeEntry(db, {
            entryId, username: getCurrentUsername(), minutes
        });
    });
});

ipcMain.handle('time:getOwnEntries', async (event, periodId) => {
    return safeDbCall(() => dbFunctions.getOwnTimeEntries(db, getCurrentUsername(), periodId));
});

// "Meine Zeiten" nach Kalenderzeitraum - immer nur die EIGENEN Buchungen
// (Nutzername kommt aus der Sitzung, nie aus dem Renderer).
ipcMain.handle('time:getOwnEntriesInRange', async (event, { fromIso, toIso } = {}) => {
    return safeDbCall(() => dbFunctions.getOwnTimeEntriesInRange(db, getCurrentUsername(), fromIso, toIso));
});

// Aendern einer EIGENEN Buchung ueber ihre ID. Die Zugehoerigkeit wird hier
// serverseitig geprueft, damit ueber eine fremde ID nicht die Zeit eines
// anderen Nutzers veraendert werden kann.
ipcMain.handle('time:updateOwnEntry', async (event, { id, minutes }) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        const row = db.prepare('SELECT username FROM time_entries WHERE id = ?').get(id);
        if (!row) throw createUserError('Buchung nicht gefunden.');
        if (row.username !== String(getCurrentUsername() || '').toLowerCase()) {
            throw createUserError('Diese Buchung gehört einem anderen Nutzer.');
        }
        return await dbFunctions.updateTimeEntryById(db, id, minutes);
    });
});

ipcMain.handle('time:listPeriods', async () => {
    return safeDbCall(async () => {
        await dbFunctions.getOrCreateOpenPeriod(db); // stellt sicher, dass immer einer existiert
        return await dbFunctions.getTimePeriods(db);
    });
});

// --- Admin-Sichten (nur mit aktivem Admin Level) ---
ipcMain.handle('time:getSummary', async (event, periodId) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.getTimeSummaryByUser(db, periodId);
    });
});

ipcMain.handle('time:getAllEntries', async (event, { periodId, username } = {}) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.getAllTimeEntries(db, periodId, username);
    });
});

// Admin darf fremde Zeiten korrigieren (ausdruecklich so gewuenscht) - aber
// weiterhin nur im OFFENEN Zeitraum, das erzwingt updateTimeEntryById.
ipcMain.handle('time:adminUpdateEntry', async (event, { id, minutes }) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.updateTimeEntryById(db, id, minutes);
    });
});

// Admin darf eine einzelne Buchung komplett entfernen (Zeitmodal am
// Arbeitsschritt) - weiterhin nur im OFFENEN Zeitraum, siehe isPeriodEditable.
ipcMain.handle('time:adminDeleteEntry', async (event, id) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.deleteTimeEntryById(db, id);
    });
});

// Admin-Gesamtzeit je Arbeitsschritt (alle Nutzer, alle Zeitraeume) fuer die
// Zeit-Buttons im Datensatz - ein Aufruf fuer alle sichtbaren Arbeitsschritte.
ipcMain.handle('time:getTotalForEntries', async (event, entryIds) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.getTotalTimeForEntries(db, entryIds);
    });
});

// Einzelbuchungen EINES Arbeitsschritts fuer das Admin-Zeitmodal.
// onlyCurrentPeriod = true grenzt auf den aktuell offenen Zeitraum ein
// (Checkbox "nur dieser Buchungszeitraum"), sonst werden alle Zeitraeume
// zusammen geliefert ("gesamte Zeit").
ipcMain.handle('time:getEntryBookings', async (event, { entryId, onlyCurrentPeriod } = {}) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        let periodId = null;
        if (onlyCurrentPeriod) {
            const open = await dbFunctions.getOrCreateOpenPeriod(db);
            periodId = open.id;
        }
        return dbFunctions.getEntryTimeBookings(db, entryId, periodId);
    });
});

ipcMain.handle('time:closePeriod', async (event, newName) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.closeCurrentPeriodAndStartNew(db, getCurrentUsername(), newName);
    });
});

// Loeschen eines abgeschlossenen Zeitraums samt Buchungen. Bewusst NUR fuer
// Admins und nur fuer bereits abgeschlossene Zeitraeume (siehe
// deleteTimePeriod) - der laufende Zeitraum bleibt geschuetzt.
ipcMain.handle('time:deletePeriod', async (event, periodId) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.deleteTimePeriod(db, periodId);
    });
});

// CSV-Export: Trennzeichen Semikolon und UTF-8 MIT BOM, damit Excel die Datei
// per Doppelklick korrekt mit Umlauten und Spaltentrennung oeffnet (ohne BOM
// zerlegt Excel Umlaute, ohne Semikolon landet alles in einer Spalte).
ipcMain.handle('time:exportCsv', async (event, { periodId, mode }) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        const periods = await dbFunctions.getTimePeriods(db);
        const period = periods.find(p => p.id === periodId) || periods.find(p => p.closed_at === null);
        if (!period) throw createUserError('Kein Abrechnungszeitraum gefunden.');

        const csvCell = (v) => {
            const s = String(v === null || v === undefined ? '' : v);
            return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
        };
        const hoursOf = (m) => {
            // Immer hh:mm statt Dezimalstunden mit Komma (z.B. "01:38" statt
            // "1,58") - eindeutiger beim Weiterverarbeiten in Excel/Auswertung.
            const mins = Math.max(0, Math.round(Number(m) || 0));
            const h = Math.floor(mins / 60);
            const rest = mins % 60;
            return `${String(h).padStart(2, '0')}:${String(rest).padStart(2, '0')}`;
        };

        let lines = [];
        let suggestedName;
        if (mode === 'summary') {
            const data = await dbFunctions.getTimeSummaryByUser(db, period.id);
            lines.push(['Nutzer', 'Minuten', 'Stunden', 'Arbeitsschritte'].join(';'));
            data.rows.forEach(r => lines.push([
                csvCell(r.username), r.total_minutes, csvCell(hoursOf(r.total_minutes)), r.entry_count
            ].join(';')));
            lines.push(['GESAMT', data.totalMinutes, csvCell(hoursOf(data.totalMinutes)), ''].join(';'));
            suggestedName = `Zeiten_Zusammenfassung_${period.name.replace(/[^\w\-]+/g, '_')}.csv`;
        } else {
            // Detail: eine Zeile je Einzelbuchung. Zeitstempel = massgebliche
            // Zeit der Buchung (Kalender-/Abrechnungszeitraum), Gebucht am =
            // Erfassung, Zuletzt geändert = letzte Aenderung der Buchung.
            // Datum fest als TT.MM.JJJJ hh:mm (lokale Zeit), das Excel als
            // Datum/Uhrzeit erkennt.
            const dateTimeOf = (iso) => {
                const d = iso ? new Date(iso) : null;
                if (!d || isNaN(d.getTime())) return '';
                const pad = (n) => String(n).padStart(2, '0');
                return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
            };
            const hintOf = (r) => [
                r.source === 'legacy' ? 'bisherige Erfassung' : '',
                r.source === 'correction' ? 'Korrektur' : '',
                r.entry_deleted ? 'Arbeitsschritt zwischenzeitlich gelöscht' : ''
            ].filter(Boolean).join(', ');
            const data = await dbFunctions.getAllTimeBookingsForPeriod(db, period.id);
            const fieldLabels = await loadStammdatenFieldLabels();
            lines.push(['Nutzer', 'Zeitstempel', 'Gebucht am', 'Zuletzt geändert', 'Kennung', csvCell(fieldLabels.feld9), 'Arbeitsschritt', 'Minuten', 'Stunden', 'Hinweis'].join(';'));
            data.rows.forEach(r => lines.push([
                csvCell(r.username), csvCell(dateTimeOf(r.work_at)), csvCell(dateTimeOf(r.created_at)), csvCell(dateTimeOf(r.updated_at)),
                csvCell(r.barcode), csvCell(r.feld9), csvCell(r.title), r.minutes,
                csvCell(r.minutes < 0 ? '-' + hoursOf(-r.minutes) : hoursOf(r.minutes)),
                csvCell(hintOf(r))
            ].join(';')));
            lines.push(['GESAMT', '', '', '', '', '', '', data.totalMinutes, csvCell(hoursOf(data.totalMinutes)), ''].join(';'));
            suggestedName = `Zeiten_Detail_${period.name.replace(/[^\w\-]+/g, '_')}.csv`;
        }

        const { canceled, filePath } = await dialog.showSaveDialog({
            title: 'Zeiten exportieren',
            defaultPath: suggestedName,
            filters: [{ name: 'CSV-Datei', extensions: ['csv'] }]
        });
        if (canceled || !filePath) return { canceled: true };

        fs.writeFileSync(filePath, '\uFEFF' + lines.join('\r\n'), 'utf-8');
        return { canceled: false, filePath };
    });
});


// Schreibfehler (z. B. Datei noch in Excel geoeffnet, kein Schreibrecht)
// verstaendlich melden statt als "Datenbankfehler: EBUSY ...".
function writeCsvFile(filePath, text) {
    try {
        fs.writeFileSync(filePath, '\uFEFF' + text, 'utf-8');
    } catch (err) {
        console.error('[Export] CSV konnte nicht gespeichert werden:', filePath, err);
        const hint = (err && (err.code === 'EBUSY' || err.code === 'EPERM'))
            ? ' Ist sie noch in Excel oder einem anderen Programm geöffnet?'
            : ' Bitte einen anderen Speicherort wählen.';
        throw createUserError(`Die Datei konnte nicht gespeichert werden.${hint}`);
    }
}

// Messwerte einer Vorlage ueber mehrere Anlagen (seit 4.4.0): Auswahl der
// Vorlagen, Uebersicht und CSV. filter: { template, mode: 'last'|'range'|'all',
// count, from, to }. Nutzernamen kommen bewusst nicht vor.
ipcMain.handle('db:getMeasurementTemplates', () => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.getMeasurementTemplates(db);
    });
});

ipcMain.handle('db:getMeasurementReport', (event, filter) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        const { units, columns, withoutDate } = await dbFunctions.getMeasurementReport(db, filter || {});
        return { unitCount: units.length, columns, withoutDate };
    });
});

ipcMain.handle('db:exportMeasurementsCsv', (event, filter) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        const report = await dbFunctions.getMeasurementReport(db, filter || {});
        if (!report.units.length) throw createUserError('Für diese Auswahl gibt es keine Messwerte.');
        const name = String(filter.template || '').replace(/[<>:"/\\|?*\x00-\x1f]+/g, '_').slice(0, 80).trim();
        const { canceled, filePath } = await dialog.showSaveDialog({
            title: 'Messwerte exportieren',
            defaultPath: `Messwerte_${name ? `${name}_` : ''}${new Date().toISOString().slice(0, 10)}.csv`,
            filters: [{ name: 'CSV-Datei', extensions: ['csv'] }]
        });
        if (canceled || !filePath) return { canceled: true };
        writeCsvFile(filePath, measurementsToCsv(report));
        return { canceled: false, filePath, unitCount: report.units.length };
    });
});

// Gesamtexport der Datenbank als CSV (Semikolon, UTF-8 mit BOM fuer Excel):
// eine Zeile pro Arbeitsschritt mit den Stammdaten des Datensatzes, Status,
// Master/Slave-Rolle, Detailtext (Semikolons im Text werden durch Kommas
// ersetzt) sowie Anhangname und UUID-Dateiname. Der Aenderungsverlauf ist
// bewusst nicht enthalten. Optional werden die Anhaenge unter ihrem UUID-
// Dateinamen in den Unterordner "Attachment" neben der CSV kopiert (die Anhaenge liegen im Datenordner
// unverschluesselt, es ist also nur ein Kopieren noetig).
ipcMain.handle('db:exportAllCsv', async (event, { includeAttachments } = {}) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const labels = await loadStammdatenFieldLabels();
        const data = await dbFunctions.getAllDataForExport(db);

        const fieldKeys = ['feld1', 'feld2', 'feld3', 'feld4', 'feld5', 'feld6', 'feld7', 'feld8', 'feld9', 'feld10'];
        const roleText = (r) => (r === 'master' ? 'Master' : r === 'slave' ? 'Slave' : '');

        const attachmentsByEntry = new Map();
        data.attachments.forEach(a => {
            if (!attachmentsByEntry.has(a.entry_id)) attachmentsByEntry.set(a.entry_id, []);
            attachmentsByEntry.get(a.entry_id).push(a);
        });
        const entriesByBarcode = new Map();
        data.entries.forEach(e => {
            if (!entriesByBarcode.has(e.barcode)) entriesByBarcode.set(e.barcode, []);
            entriesByBarcode.get(e.barcode).push(e);
        });

        const detail = await loadDetailFields();
        // Zusatzfeld auch nach dem Abschalten exportieren, solange etwas drinsteht
        const withExtra = detail.extra.enabled || data.entries.some(e => e.extra_text);
        const extraCell = (value) => (withExtra ? [value] : []);
        const withMeasures = data.entries.some(e => e.measurements);
        const measureCell = (value) => (withMeasures ? [value] : []);
        const withProtocol = loadReportSettings().protocolEnabled && data.entries.some(e => e.protocol);
        const protocolCell = (value) => (withProtocol ? [value] : []);
        const measureText = (stored) => dbFunctions.parseMeasurements(stored).map(m =>
            `${m.name}: ${m.value || '-'} ${m.unit} (${m.min || '…'} bis ${m.max || '…'})`).join(' | ');

        const lines = [[
            'Kennung', ...fieldKeys.map(k => labels[k] || k),
            detail.title.label || 'Arbeitsschritt', 'Status', 'Master/Slave', ...protocolCell('Protokoll'),
            ...extraCell(detail.extra.label || DEFAULT_DETAIL_NAMES.extra),
            detail.text.label || DEFAULT_DETAIL_NAMES.text, ...measureCell('Messwerte'), 'Anhangname', 'Anhang-UUID'
        ].map(csvCell).join(';')];

        const exportedAttachments = [];
        data.datasets.forEach(ds => {
            const base = [ds.barcode, ...fieldKeys.map(k => ds[k] || '')];
            const entries = entriesByBarcode.get(ds.barcode) || [];
            if (entries.length === 0) {
                lines.push([...base, '', '', '', ...protocolCell(''), ...extraCell(''), '', ...measureCell(''), '', ''].map(csvCell).join(';'));
                return;
            }
            entries.forEach(e => {
                const atts = attachmentsByEntry.get(e.id) || [];
                atts.forEach(a => exportedAttachments.push(a));
                lines.push([
                    ...base, e.title, e.status, roleText(e.role), ...protocolCell(e.protocol ? 'Ja' : ''),
                    ...extraCell(String(e.extra_text || '').replace(/;/g, ',')),
                    String(e.text || '').replace(/;/g, ','),
                    ...measureCell(measureText(e.measurements)),
                    atts.map(a => a.original_name).join(' | '),
                    atts.map(a => a.stored_name).join(' | ')
                ].map(csvCell).join(';'));
            });
        });

        const stamp = new Date().toISOString().slice(0, 10);
        const { canceled, filePath } = await dialog.showSaveDialog({
            title: 'Datenbank exportieren',
            defaultPath: `Datenbank_Export_${stamp}.csv`,
            filters: [{ name: 'CSV-Datei', extensions: ['csv'] }]
        });
        if (canceled || !filePath) return { canceled: true };

        writeCsvFile(filePath, lines.join('\r\n'));

        let attachmentsCopied = 0;
        const attachmentsMissing = [];
        if (includeAttachments) {
            // Anhaenge landen im Unterordner "Attachment" neben der CSV
            const targetDir = path.join(path.dirname(filePath), 'Attachment');
            try {
                await fs.promises.mkdir(targetDir, { recursive: true });
            } catch (err) {
                console.error('[Export] Ordner fuer Anhaenge konnte nicht angelegt werden:', targetDir, err);
                throw createUserError('Die CSV wurde gespeichert, aber der Ordner "Attachment" für die Anhänge konnte nicht angelegt werden.');
            }
            for (const a of exportedAttachments) {
                try {
                    const src = getAttachmentStoredPath(a.stored_name);
                    if (!fs.existsSync(src)) { attachmentsMissing.push(a.stored_name); continue; }
                    await fs.promises.copyFile(src, path.join(targetDir, a.stored_name));
                    attachmentsCopied++;
                } catch (err) {
                    console.error('[Export] Anhang konnte nicht kopiert werden:', a.stored_name, err);
                    attachmentsMissing.push(a.stored_name);
                }
            }
        }
        return { canceled: false, filePath, rows: lines.length - 1, attachmentsCopied, attachmentsMissing: attachmentsMissing.length };
    });
});

// Arbeitsplan kopieren (siehe Kapitel 5 im Handbuch):
// legt zentral fest, ob Mehrfachauswahl/Kopieren von Arbeitsschritten Admin
// Level erfordert oder fuer alle Nutzer erlaubt ist.
ipcMain.handle('config:setMultiCopyRequiresAdmin', (event, requiresAdmin) => {
    return updateConfigAsAdmin(cfg => { cfg.multiCopyRequiresAdmin = !!requiresAdmin; });
});

// Legt zentral fest, ob der Status eines Master-Arbeitsschritts manuell nur mit
// aktivem Admin Level geaendert werden darf. Die automatische Vervollstaendigung
// laeuft direkt in db.js und ist von dieser manuellen IPC-Grenze nicht betroffen.
ipcMain.handle('config:setMasterStatusRequiresAdmin', (event, requiresAdmin) => {
    return updateConfigAsAdmin(cfg => { cfg.masterStatusRequiresAdmin = !!requiresAdmin; });
});

// Master-Arbeitsschritte nur mit Admin Level anzeigen (seit 4.3.1). Reine
// Anzeige-Einstellung, liegt in der Datenbank und gilt fuer alle Nutzer.
ipcMain.handle('config:setHideMasterEntries', async (event, hide) => {
    try {
        await requireAdminSession();
        await dbFunctions.setHideMasterEntries(db, !!hide);
        return { success: true };
    } catch (err) {
        return { success: false, error: err && err.message ? err.message : String(err) };
    }
});

// null = Datenbank gerade nicht lesbar, die Oberflaeche behaelt ihren Stand.
function readHideMasterEntries() {
    try {
        return db ? dbFunctions.getHideMasterEntries(db) : null;
    } catch (err) {
        return null;
    }
}

ipcMain.handle('config:getHideMasterEntries', () => {
    const hideMasterEntries = readHideMasterEntries();
    return { success: hideMasterEntries !== null, hideMasterEntries };
});

// Fenster "Master Status" fuer alle Nutzer ein-/ausschalten (seit 3.45.0).
ipcMain.handle('config:setMasterStatusWindowEnabled', (event, enabled) => {
    return updateConfigAsAdmin(cfg => { cfg.masterStatusWindowEnabled = !!enabled; });
});

// Automatisches Backup ein-/ausschalten (Admin Bereich). Deaktiviert wirkt
// sich NUR auf die automatische Hintergrund-Pruefung aus - ein manuelles
// "Jetzt sichern" (backup:runNow) bleibt davon unabhaengig immer moeglich.
ipcMain.handle('config:setBackupEnabled', (event, enabled) => {
    return updateConfigAsAdmin(cfg => { cfg.backupEnabled = !!enabled; });
});

// 1-7 Tage - ausserhalb dieses Bereichs wird auf den naechstgelegenen
// gueltigen Wert begrenzt statt einen Fehler zu werfen, damit ein manipulierter
// oder unerwarteter Wert in der config.json die App nicht funktionsunfaehig macht.
ipcMain.handle('config:setBackupIntervalDays', (event, days) => {
    return updateConfigAsAdmin(cfg => { cfg.backupIntervalDays = clampBackupIntervalDays(days); });
});

// 14-28 Tage - gleiche Begrenzungslogik wie oben.
ipcMain.handle('config:setBackupRetentionDays', (event, days) => {
    return updateConfigAsAdmin(cfg => { cfg.backupRetentionDays = clampBackupRetentionDays(days); });
});

// Wird alle paar Sekunden vom Polling abgefragt, damit eine Aenderung dieser
// Einstellung auch bei bereits laufenden Sitzungen ankommt. Bewusst rein lesend
// (loadConfigReadOnly) - siehe Kommentar dort. Ist die Datei gerade nicht
// erreichbar, wird null zurueckgegeben und die App behaelt ihren bisherigen Stand.
ipcMain.handle('config:getMultiCopyRequiresAdmin', () => {
    const cfg = loadConfigReadOnly();
    if (!cfg) return { success: false };
    return { success: true, multiCopyRequiresAdmin: cfg.multiCopyRequiresAdmin !== false };
});

ipcMain.handle('config:getMasterStatusRequiresAdmin', () => {
    const cfg = loadConfigReadOnly();
    if (!cfg) return { success: false };
    return { success: true, masterStatusRequiresAdmin: cfg.masterStatusRequiresAdmin === true };
});

ipcMain.handle('config:getMasterStatusWindowEnabled', () => {
    const cfg = loadConfigReadOnly();
    if (!cfg) return { success: false };
    return { success: true, masterStatusWindowEnabled: cfg.masterStatusWindowEnabled !== false };
});

// Reine Anzeige-Einstellungen PRO PC (z.B. Filter-Checkboxen), gespeichert in
// local-settings.json unter "uiPrefs" - bewusst NICHT in config.json (die ist
// geteilt fuer alle Nutzer). Nur freigegebene Schluessel mit jeweils
// geprueftem Werttyp, damit der Renderer nicht beliebige Eintraege (dataDir
// usw.) ueberschreiben oder die Datei aufblaehen kann.
const isBoolean = (value) => typeof value === 'boolean';
// Kanban-Spaltenreihenfolge (seit 3.39.0): Liste von Spalten-Schluesseln
// ("id:<Status-ID>" bzw. "NEUANLAGE"), max. 200 Eintraege a 100 Zeichen.
const isKanbanColumnOrder = (value) => Array.isArray(value) && value.length <= 200
    && value.every(item => typeof item === 'string' && item.length > 0 && item.length <= 100);
const UI_PREF_VALIDATORS = {
    allDatasetsHideCompleted: isBoolean,
    // Suche in "Alle Datensaetze" durchsucht auch die Arbeitsschritt-Titel
    allDatasetsSearchTitles: isBoolean,
    darkMode: isBoolean,
    kanbanColumnOrder: isKanbanColumnOrder,
    // Nummern vor den Arbeitsschritten anzeigen (seit 3.40.0)
    showStepNumbers: isBoolean,
    // Optionen fuer Druck und PDF-Export (seit 3.50.0)
    exportIncludeHistory: isBoolean,
    exportHideEmptyFields: isBoolean,
    exportShowRoleMarks: isBoolean,
    // Namensfeld statt Unterschriftsfeld (seit 4.4.0), der Name je Nutzerkonto
    exportUseUsername: isBoolean,
    exportSignName: (value) => typeof value === 'string' && value.length > 0 && value.length <= 80,
    exportIncludeExtra: isBoolean,
    exportIncludeText: isBoolean,
    // Verlauf & Anhaenge im Arbeitsschritt: untereinander oder in Reitern
    detailSideLayout: (value) => value === 'stacked' || value === 'tabs'
};
// Diese Einstellungen gelten je Nutzerkonto (auf diesem PC), nicht fuer alle,
// die sich hier anmelden: uiPrefs.<key>ByUser.<kontoname>
const PER_USER_UI_PREF_KEYS = new Set(['detailSideLayout', 'exportSignName', 'exportUseUsername']);
const ALLOWED_UI_PREF_KEYS = new Set(Object.keys(UI_PREF_VALIDATORS));

ipcMain.handle('settings:getUiPrefs', () => {
    const settings = loadLocalSettings();
    const prefs = settings && settings.uiPrefs && typeof settings.uiPrefs === 'object' ? settings.uiPrefs : {};
    const result = {};
    const user = getCurrentUsername().toLowerCase();
    for (const key of ALLOWED_UI_PREF_KEYS) {
        const value = PER_USER_UI_PREF_KEYS.has(key) ? (prefs[`${key}ByUser`] || {})[user] : prefs[key];
        if (UI_PREF_VALIDATORS[key](value)) result[key] = value;
    }
    return result;
});

ipcMain.handle('settings:setUiPref', (event, { key, value } = {}) => {
    if (!ALLOWED_UI_PREF_KEYS.has(key) || !UI_PREF_VALIDATORS[key](value)) {
        return { success: false, error: 'Ungueltige Anzeige-Einstellung.' };
    }
    try {
        const settings = loadLocalSettings() || {};
        const prefs = settings.uiPrefs && typeof settings.uiPrefs === 'object' ? settings.uiPrefs : {};
        const change = PER_USER_UI_PREF_KEYS.has(key)
            ? { [`${key}ByUser`]: { ...prefs[`${key}ByUser`], [getCurrentUsername().toLowerCase()]: value } }
            : { [key]: value };
        saveLocalSettings({ uiPrefs: Object.assign({}, prefs, change) });
        return { success: true };
    } catch (err) {
        console.error('Fehler beim Speichern der Anzeige-Einstellung:', err);
        return { success: false, error: 'Einstellung konnte nicht lokal gespeichert werden.' };
    }
});

// ==========================================
// VORLAGEN fuer den Arbeitsschritte-Import (seit 4.4.0 in der Datenbank)
// ==========================================
// Dateien (.txt/.csv) gibt es nur noch zum Einlesen und Exportieren, z.B. fuer
// andere Instanzen oder Abteilungen. Pfade bestimmt immer ein Dialog.
const TEMPLATE_MAX_BYTES = 2 * 1024 * 1024;
const TEMPLATE_MAX_NAME = 100;

function checkTemplateContent(content) {
    const text = String(content || '');
    if (Buffer.byteLength(text, 'utf-8') > TEMPLATE_MAX_BYTES) throw createUserError('Die Vorlage ist zu groß (max. 2 MB).');
    return text;
}

// Von Hand im alten Windows-Format gespeicherte Dateien: sonst gingen die Umlaute verloren
function readTemplateText(file) {
    const data = fs.readFileSync(file);
    const text = data.toString('utf-8');
    // windows-1252 statt latin1: sonst werden Gedankenstrich, Euro und „“ zu Steuerzeichen
    return text.includes('\uFFFD') ? new TextDecoder('windows-1252').decode(data) : text;
}

ipcMain.handle('templates:list', () => {
    return safeDbCall(async () => { await requireElevatedSession(); return dbFunctions.listTemplates(db); });
});

ipcMain.handle('templates:read', (event, id) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        const template = await dbFunctions.getTemplate(db, id);
        if (!template) throw createUserError('Diese Vorlage gibt es nicht (mehr).');
        return template;
    });
});

ipcMain.handle('templates:save', (event, { name, content, overwrite } = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        const cleanName = String(name || '').replace(/[\x00-\x1f]+/g, ' ').trim();
        if (!cleanName) throw createUserError('Bitte einen Namen für die Vorlage eingeben.');
        if (cleanName.length > TEMPLATE_MAX_NAME) throw createUserError(`Der Name der Vorlage ist zu lang (max. ${TEMPLATE_MAX_NAME} Zeichen).`);
        return dbFunctions.saveTemplate(db, { name: cleanName, content: checkTemplateContent(content), overwrite: overwrite === true });
    });
});

ipcMain.handle('templates:delete', (event, id) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.deleteTemplate(db, id);
    });
});

// Vorhandene Dateien zum Uebernehmen in die Datenbank auswaehlen. Gespeichert
// wird erst ueber templates:save, nach der Pruefung in der Oberflaeche.
ipcMain.handle('templates:pickFiles', async () => {
    try {
        await requireElevatedSession();
        // Bis 4.3.0 eingestellter Vorlagen-Ordner, nur noch Startpunkt des Dialogs
        const oldDir = (loadConfigReadOnly() || currentConfig || {}).templatesDir;
        const result = await dialog.showOpenDialog(BrowserWindow.getFocusedWindow() || undefined, {
            title: 'Vorlagen einlesen (.txt / .csv)',
            defaultPath: oldDir || undefined,
            filters: [{ name: 'Vorlagen', extensions: ['txt', 'csv'] }],
            properties: ['openFile', 'multiSelections']
        });
        if (result.canceled || !result.filePaths || !result.filePaths.length) return { success: false, canceled: true };
        const files = [];
        const failed = [];
        for (const file of result.filePaths) {
            try {
                if (fs.statSync(file).size > TEMPLATE_MAX_BYTES) throw new Error('zu groß');
                files.push({ name: path.basename(file, path.extname(file)), content: readTemplateText(file) });
            } catch (err) {
                failed.push(path.basename(file));
            }
        }
        return { success: true, data: { files, failed } };
    } catch (err) {
        return { success: false, error: err && err.message ? err.message : String(err) };
    }
});

ipcMain.handle('templates:export', async (event, { name, content } = {}) => {
    try {
        await requireElevatedSession();
        const text = checkTemplateContent(content);
        const fileName = `${String(name || '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_').replace(/[. ]+$/, '').trim() || 'Vorlage'}.txt`;
        const result = await dialog.showSaveDialog(BrowserWindow.getFocusedWindow() || undefined, {
            title: 'Vorlage exportieren',
            defaultPath: fileName,
            filters: [{ name: 'Textdatei', extensions: ['txt'] }]
        });
        if (result.canceled || !result.filePath) return { success: false, canceled: true };
        fs.writeFileSync(result.filePath, text, 'utf-8');
        return { success: true, data: { filePath: result.filePath } };
    } catch (err) {
        return { success: false, error: err && err.message ? err.message : String(err) };
    }
});

// Erlaubt es, den Datenordner nachträglich zu ändern (z.B. Admin-Bereich).
// Startet die App danach automatisch neu, damit die Datenbankverbindung
// sauber auf den neuen Ordner umgestellt wird.
ipcMain.handle('settings:changeDataDir', async () => {
    try { await requireAdminSession(); } catch (err) { return { success: false, error: err.message }; }
    const chosen = await chooseDataDirectory('Neuen Datenordner auswählen. Die App wird danach neu gestartet.');
    if (!chosen) {
        return { success: false, canceled: true };
    }
    saveLocalSettings({ dataDir: chosen });
    app.relaunch();
    app.exit(0);
    return { success: true };
});

ipcMain.handle('admin:login', async (event, plainPassword) => {
    const result = await safeDbCall(async () => {
        const hash = userRights.getAdminPasswordHash(db);
        if (!hash) throw createUserError('Es ist kein Admin-Kennwort festgelegt. Ein Konto mit Adminlevel kann es in den Einstellungen setzen.');
        return verifyPasswordHash(plainPassword, hash);
    });
    if (!result.success) return result;
    if (!result.data) return { success: false };
    adminSessionUnlocked = true;
    adminSessionSource = 'password';
    // Bis 3.48 war 123456 das oeffentlich bekannte Standardkennwort.
    return { success: true, isDefaultPassword: plainPassword === '123456' };
});

// Gegenstueck zum Admin-Login: wird aufgerufen, wenn der Nutzer das Admin
// Level im Frontend wieder abschaltet, damit der serverseitige Status nicht
// laenger aktiv bleibt als der im Fenster angezeigte.
ipcMain.handle('admin:lock', () => {
    clearAdminSession();
    return { success: true };
});

// Passwortloses Aktivieren des Admin Level nur fuer das aktuell eingeloggte
// Konto und nur, wenn dessen Adminlevel JETZT gesetzt
// ist. Die Live-Pruefung verhindert, dass ein beim Login gesetztes, danach
// aber entferntes Flag bis zum App-Neustart weiterverwendet werden kann.
ipcMain.handle('admin:autoUnlock', async () => {
    const result = await safeDbCall(() => refreshLoggedInAdminAccountStatus());
    if (!result.success || !result.data) {
        loggedInIsAdminAccount = false;
        clearAdminSession();
        return { success: false, error: result.error };
    }
    adminSessionUnlocked = true;
    adminSessionSource = 'account';
    return { success: true };
});

// Teamleitung aus- und wieder einschalten (Ansicht wie ein normaler Nutzer).
ipcMain.handle('lead:setActive', async (event, active) => {
    if (!active) {
        leadSessionActive = false;
        return { success: true };
    }
    const result = await safeDbCall(async () => (await getOwnAccountRights()).isLead);
    leadSessionActive = !!(result.success && result.data);
    return leadSessionActive ? { success: true } : { success: false, error: 'Dieses Konto hat keine Teamleitungsrechte.' };
});

ipcMain.handle('admin:changePassword', (event, newPlainPassword) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        assertPasswordLength(newPlainPassword);
        const hash = hashPassword(String(newPlainPassword));
        await dbFunctions.withRetry(() => userRights.setAdminPasswordHash(db, hash), 'setAdminPasswordHash');
        return true;
    });
});

// ==========================================
// IPC HANDLER: Team-Chat (BETA - eigene Chat.sqlite, siehe db.js)
// ==========================================
ipcMain.handle('chat:list', async (event, { partner } = {}) => {
    return safeDbCall(async () => {
        // Frisch nachladen, damit ein zwischenzeitliches Ein-/Ausschalten durch
        // einen Admin (auf einem anderen PC) beim naechsten Poll erkannt wird.
        const freshConfig = loadConfigReadOnly();
        if (freshConfig) currentConfig = freshConfig;
        const enabled = !currentConfig || currentConfig.chatEnabled !== false;
        if (!enabled || !await canUseChat()) {
            return { enabled: false, messages: [] };
        }
        // Direktchats: Absender/Empfaenger kommt immer aus der Anmeldung, nie aus
        // der Oberflaeche - so sieht jeder nur die eigenen Gespraeche.
        const me = getCurrentUsername();
        return {
            enabled: true,
            messages: await dbFunctions.getChatMessages(chatDb),
            me,
            partners: me ? await dbFunctions.getDirectOverview(chatDb, me) : [],
            direct: me && partner ? await dbFunctions.getDirectMessages(chatDb, me, String(partner)) : null
        };
    });
});

ipcMain.handle('chat:send', async (event, { kuerzel, message, partner } = {}) => {
    return safeDbCall(async () => {
        await requireChatAccess();
        const freshConfig = loadConfigReadOnly();
        if (freshConfig) currentConfig = freshConfig;
        if (currentConfig && currentConfig.chatEnabled === false) {
            throw createUserError('Der Chat wurde vom Administrator deaktiviert.');
        }
        // Seit 3.29.0 ist die Chat-Identitaet immer der eingeloggte Kontoname
        // (siehe resolveIdentity() im Frontend) - die fruehere Wahl zwischen
        // Windows-Nutzername und einem frei eingegebenen Kuerzel entfaellt.
        // Das IPC-/DB-Feld heisst weiterhin "kuerzel" (chat_messages-Spalte),
        // enthaelt aber immer den Kontonamen. Ein grosszuegiges Laengenlimit
        // bleibt trotzdem sinnvoll (Layout-Schutz gegen absurd lange Werte).
        const trimmedKuerzel = String(kuerzel || '').trim().slice(0, 64);
        const trimmedMessage = String(message || '').trim().slice(0, 1000);
        if (!trimmedMessage) throw createUserError('Nachricht darf nicht leer sein.');
        if (partner) {
            const me = getCurrentUsername();
            const account = await requireAccount(partner);
            if (!me || account.username === me) throw createUserError('Direktnachrichten gehen nur an andere Konten.');
            if (!userRights.getAccountRights(db, account).canWrite) {
                throw createUserError(`"${account.username}" hat nur Leserechte und keinen Chat.`);
            }
            return dbFunctions.addDirectMessage(chatDb, { sender: me, recipient: account.username, message: trimmedMessage });
        }
        if (!trimmedKuerzel) throw createUserError('Kontoname ist erforderlich, um eine Nachricht zu senden.');
        return dbFunctions.addChatMessage(chatDb, { kuerzel: trimmedKuerzel, message: trimmedMessage });
    });
});

// Auswahlliste fuer Direktchats: nur die Kontonamen, ohne das eigene.
ipcMain.handle('chat:users', () => {
    return safeDbCall(async () => {
        await requireChatAccess();
        const me = getCurrentUsername();
        // Ohne Konten mit reinen Leserechten - die koennten nicht antworten
        return (await dbFunctions.listAccountRows(accountsDb))
            .filter(row => row.username !== me && userRights.getAccountRights(db, row).canWrite)
            .map(row => row.username);
    });
});

ipcMain.handle('chat:markRead', (event, { partner, lastId } = {}) => {
    return safeDbCall(async () => {
        await requireChatAccess();
        const me = getCurrentUsername();
        if (me && partner && Number.isInteger(lastId)) await dbFunctions.markDirectRead(chatDb, me, String(partner), lastId);
        return true;
    });
});

// Eigenen Direktchat fuer beide Seiten loeschen - darf jeder der beiden, ohne Admin.
ipcMain.handle('chat:deleteDirect', (event, { partner } = {}) => {
    return safeDbCall(async () => {
        await requireChatAccess();
        await dbFunctions.clearDirectChat(chatDb, getCurrentUsername(), String(partner || ''));
        return true;
    });
});

// Meldungsfenster unten rechts bei neuen Nachrichten (siehe chatNotice.js).
// Abschaltbar unter dem Chatfenster, gemerkt je PC (local-settings.json).
const isChatNoticeEnabled = () => loadLocalSettings().chatNotice !== false;

// Konten mit reinen Leserechten haben keinen Chat (seit 4.4.0).
// Entscheidend ist das Recht des Kontos, nicht ein eingegebenes Admin-Kennwort.
// Lesefehler nicht abfangen: Sonst verschwaende der Chat bei jeder Netzstoerung.
async function canUseChat() {
    return (await getOwnAccountRights()).canWrite;
}

async function requireChatAccess() {
    if (!await canUseChat()) throw createUserError('Mit reinen Leserechten gibt es keinen Chat.');
}

async function loadChatNoticeData() {
    const me = getCurrentUsername();
    if (!me || !chatDb) return null;
    const allowed = await safeDbCall(canUseChat);
    if (!allowed.success) return null; // gerade nicht lesbar
    if (!allowed.data) return { off: true };
    const config = loadConfigReadOnly();
    if (config && config.chatEnabled === false) return { off: true };
    const loaded = await safeDbCall(async () => ({
        me,
        team: await dbFunctions.getChatMessages(chatDb),
        direct: await dbFunctions.getUnreadDirect(chatDb, me)
    }));
    return loaded.success ? loaded.data : null;
}

const chatNotice = createChatNotice({
    electron: require('electron'), BrowserWindow, ipcMain, appDir: __dirname,
    load: loadChatNoticeData, isEnabled: isChatNoticeEnabled, isDark: () => isDarkModePreferred()
});

ipcMain.handle('chat:getNotice', () => ({ success: true, data: isChatNoticeEnabled() }));
ipcMain.handle('chat:setNotice', (event, enabled) => {
    try {
        saveLocalSettings({ chatNotice: !!enabled });
        chatNotice.check();
        return { success: true, data: !!enabled };
    } catch (err) {
        return { success: false, error: err.message };
    }
});
ipcMain.handle('chat:viewing', (event, view) => chatNotice.setView(view));

// Loescht den Verlauf des Team-Chats (Admin-Bereich). Die Berechtigung
// wird bewusst auch im Main-Prozess geprueft; der Renderer ist keine
// Sicherheitsgrenze.
ipcMain.handle('chat:clear', async () => {
    return safeDbCall(async () => {
        await requireAdminSession();
        return dbFunctions.clearChat(chatDb);
    });
});

// ==========================================
// IPC HANDLER: Datenbank (Stammdaten & Prüfpunkte)
// ==========================================
// Einfacher "Lebenszeichen"-Check fuer die Verbindungsanzeige im Header.
// Nutzt dieselbe Neuverbindungslogik wie jeder andere Datenbankzugriff auch.
ipcMain.handle('db:ping', async () => {
    return safeDbCall(async () => {
        db.prepare('SELECT 1').get();
        return true;
    });
});

ipcMain.handle('db:getDataset', (event, barcode) => {
    return safeDbCall(() => dbFunctions.getDataset(db, barcode));
});

// Laedt einen einzelnen Arbeitsschritt frisch aus der Datenbank - wird beim
// Anklicken eines Arbeitsschritts in der Liste verwendet (siehe db.js).
ipcMain.handle('db:getEntryById', (event, id) => {
    return safeDbCall(() => dbFunctions.getEntryById(db, id));
});

ipcMain.handle('db:getAllDatasets', () => {
    return safeDbCall(() => dbFunctions.getAllDatasets(db));
});

// Wurde der geladene Datensatz seitdem umbenannt, darf unter dem alten Barcode
// nichts mehr geschrieben werden (er kann schon neu vergeben sein).
async function assertNotRenamed(barcode, marker) {
    if (marker === undefined) return;
    const moved = await dbFunctions.followRename(db, barcode, marker);
    if (moved && moved.barcode !== barcode) {
        throw createUserError(`Die Kennung wurde in ${moved.barcode} geändert. Bitte in ein paar Sekunden erneut speichern.`);
    }
}

ipcMain.handle('db:followRename', (event, { barcode, marker } = {}) => {
    return safeDbCall(() => dbFunctions.followRename(db, String(barcode || ''), marker));
});

ipcMain.handle('db:getAllBarcodes', (event, options) => {
    return safeDbCall(() => dbFunctions.getAllBarcodes(db, { activeOnly: !!(options && options.activeOnly) }));
});

ipcMain.handle('db:setDatasetsArchived', (event, { barcodes, archived } = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.setDatasetsArchived(db, barcodes, archived === true, loggedInUsername);
    });
});

ipcMain.handle('db:saveStammdaten', (event, payload = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        const barcode = String(payload.barcode || '').trim();
        if (!barcode) throw createUserError('Kennung darf nicht leer sein.');
        await assertNotRenamed(barcode, payload.renameMarker);

        const existing = await dbFunctions.getDataset(db, barcode);
        if (!existing && payload.baseline) {
            // Der Datensatz war geladen und ist jetzt weg - nicht unter dem
            // alten Barcode neu anlegen.
            throw createUserError('Dieser Datensatz wurde inzwischen gelöscht oder umbenannt. Bitte neu laden.');
        }
        if (!existing) {
            // Neue Datensaetze werden in der Oberfläche bewusst im Admin-Bereich
            // angelegt. Diese Grenze muss auch im Main-Prozess gelten.
            await requireElevatedSession();
        } else if (!await hasElevatedSession()) {
            // Die pro Feld konfigurierbare Admin-Pflicht nicht nur ueber disabled
            // Inputs im Renderer durchsetzen. Nur tatsaechlich geaenderte Felder
            // werden geprueft, da beim Speichern immer alle Stammdaten mitkommen.
            const settings = await dbFunctions.getStammdatenFieldSettings(db);
            const protectedKeys = new Set(
                (settings || []).filter(row => Number(row.requires_admin) === 1).map(row => row.field_key)
            );
            const keys = Object.keys(DEFAULT_STAMMDATEN_FIELD_LABELS);
            for (const key of keys) {
                if (!protectedKeys.has(key)) continue;
                // Mit Basisstand (baseline) zaehlt nur, was der Nutzer selbst geaendert hat -
                // sonst wuerde eine zwischenzeitliche Aenderung eines anderen Nutzers
                // faelschlich als Aenderung dieses Nutzers gewertet.
                const oldValue = String((payload.baseline ? payload.baseline[key] : existing[key]) ?? '');
                const newValue = String(payload[key] ?? '');
                if (oldValue !== newValue) {
                    const row = (settings || []).find(r => r.field_key === key);
                    const label = (row && row.custom_label) || DEFAULT_STAMMDATEN_FIELD_LABELS[key];
                    throw createUserError(`Das Feld "${label}" darf nur mit aktivem Admin Level oder als Teamleitung geändert werden.`);
                }
            }
        }

        if (payload.baseline && existing) {
            const fields = {};
            Object.keys(DEFAULT_STAMMDATEN_FIELD_LABELS).forEach(k => { fields[k] = payload[k]; });
            // Angezeigter (ggf. vom Admin umbenannter) Feldname fuer die Konfliktmeldung
            const labelRows = await dbFunctions.getStammdatenFieldSettings(db);
            const labels = { ...DEFAULT_STAMMDATEN_FIELD_LABELS };
            (labelRows || []).forEach(row => {
                if (row.custom_label && String(row.custom_label).trim()) labels[row.field_key] = row.custom_label;
            });
            return dbFunctions.upsertStammdatenMerge(db, {
                barcode, baseline: payload.baseline, fields, labels
            });
        }
        return dbFunctions.upsertStammdaten(db, { ...payload, barcode });
    });
});

function unlinkAttachmentFiles(rows) {
    (rows || []).forEach(row => {
        let filePath;
        try {
            filePath = getAttachmentStoredPath(row && row.stored_name);
        } catch (err) {
            // Ein alter/manipulierter DB-Eintrag mit ungueltigem stored_name darf
            // das bereits erfolgreiche DB-Loeschen nicht nachtraeglich als Fehler
            // erscheinen lassen und vor allem niemals ausserhalb des Anhang-Ordners
            // aufgeloest werden.
            console.error('[Anhang-Löschfehler] Ungueltiger gespeicherter Dateiname:', row && row.stored_name, err.message);
            return;
        }
        fs.unlink(filePath, (err) => {
            if (err && err.code !== 'ENOENT') {
                console.error('[Anhang-Löschfehler]', filePath, err);
            }
        });
    });
}

ipcMain.handle('db:deleteDataset', async (event, barcode) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        // Anhangdateien bleiben liegen, bis der Papierkorb sie endgueltig loescht.
        return dbFunctions.deleteDataset(db, barcode, loggedInUsername);
    });
});

// Loescht ALLE Arbeitsschritte (inkl. Anhaenge) eines Barcodes, OHNE die
// Stammdaten anzutasten - wird verwendet, wenn ein Datei-Import den alten
// Arbeitsplan komplett ersetzen soll (mit vorheriger Nutzer-Bestaetigung).
ipcMain.handle('db:deleteAllEntriesForBarcode', async (event, barcode) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.deleteAllEntriesForBarcode(db, barcode, loggedInUsername);
    });
});

// Ersetzt den Arbeitsplan eines Barcodes atomar (Loeschen + Stammdaten + Import
// in EINER Transaktion). Die alten Schritte wandern in den Papierkorb, ihre
// Anhangdateien bleiben dafuer liegen.
ipcMain.handle('db:replaceEntriesWithImport', (event, { barcode, stammdaten, entries, templateName } = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.replaceEntriesWithImport(db, barcode, stammdaten || {}, entries || [], loggedInUsername, templateName);
    });
});

function validateEntryRole(role) {
    if (role === null || role === undefined || role === '') return null;
    if (role === 'master' || role === 'slave') return role;
    throw createUserError('Ungueltige Master/Slave-Rolle. Erlaubt sind nur Master, Slave oder keine Rolle.');
}

// Textfelder der Detailansicht: eigener Name, "nur mit Admin Level aenderbar",
// Pflichtfeld; das Zusatzfeld ist erst nach dem Aktivieren sichtbar. Ohne
// Einstellung bleibt alles wie bisher (nur der Titel ist geschuetzt).
const DEFAULT_DETAIL_NAMES = { title: 'Titel / Kurzbeschreibung', text: 'Zusatzfeld 2', extra: 'Zusatzfeld 1' };
const DETAIL_COLUMNS = { title: 'title', text: 'text', extra: 'extra_text' };

function normalizeDetailFields(raw) {
    const result = {};
    for (const key of Object.keys(DETAIL_COLUMNS)) {
        const value = (raw && raw[key]) || {};
        result[key] = {
            label: String(value.label || '').trim().slice(0, 60),
            admin: value.admin === undefined ? key === 'title' : value.admin === true,
            required: value.required === true
        };
    }
    // Zusatzfeld 1 ist neu und erst nach dem Aktivieren da, Zusatzfeld 2 (Spalte text) war immer da
    result.extra.enabled = !!(raw && raw.extra && raw.extra.enabled === true);
    result.text.enabled = !(raw && raw.text && raw.text.enabled === false);
    return result;
}

async function loadDetailFields() {
    return normalizeDetailFields(await dbFunctions.getDetailFields(db));
}

ipcMain.handle('db:getDetailFields', () => {
    return safeDbCall(() => loadDetailFields());
});

ipcMain.handle('db:updateDetailFields', (event, fields) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        return dbFunctions.setDetailFields(db, normalizeDetailFields(fields));
    });
});

// Stichwort-Markierung in "Alle Datensaetze": Wort im Titel offener Arbeitsschritte
ipcMain.handle('db:getTitleMarker', () => {
    return safeDbCall(() => dbFunctions.getTitleMarker(db));
});

ipcMain.handle('db:setTitleMarker', (event, marker) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        return dbFunctions.setTitleMarker(db, marker || {});
    });
});

ipcMain.handle('db:addEntry', (event, payload = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await assertNotRenamed(payload.barcode, payload.renameMarker);
        const role = validateEntryRole(payload.role);
        if (role !== null || payload.protocol) await requireElevatedSession();
        const created = await dbFunctions.addEntry(db, { ...payload, role });
        if (created && created.id != null) sessionNewEntryIds.add(Number(created.id));
        return created;
    });
});

ipcMain.handle('db:updateEntry', (event, payload = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        const id = Number(payload.id);
        const current = await dbFunctions.getEntryById(db, id);
        if (!current) throw createUserError('Arbeitsschritt wurde nicht gefunden.');

        const role = validateEntryRole(payload.role);
        const statusChanged = String(current.status || '') !== String(payload.status || '');
        const roleChanged = (current.role || null) !== role;
        // Ohne Angabe (Statuswechsel) bleibt das Kennzeichen "Protokoll" stehen
        const protocolChanged = payload.protocol !== undefined && payload.protocol !== null && !!payload.protocol !== !!current.protocol;
        // Messwerte: nur der Ist-Wert ist aenderbar, die Vorgaben kommen aus der Vorlage
        if (payload.measurements !== undefined) {
            const limits = input => JSON.stringify(dbFunctions.parseMeasurements(input).map(m => [m.name, m.unit, m.min, m.max]));
            if (limits(current.measurements) !== limits(dbFunctions.normalizeMeasurements(payload.measurements))) {
                throw createUserError('Die Vorgaben der Messwerte lassen sich nur über Vorlagen festlegen.');
            }
        }

        const detailFields = await loadDetailFields();
        for (const [key, column] of Object.entries(DETAIL_COLUMNS)) {
            if (column === 'extra_text' && payload.extra_text === undefined) continue;
            const oldValue = String(current[column] || '');
            const newValue = String(payload[column] || '');
            if (oldValue === newValue) continue;
            const field = detailFields[key];
            const name = field.label || DEFAULT_DETAIL_NAMES[key];
            if (field.admin && !sessionNewEntryIds.has(id) && !await hasElevatedSession()) {
                throw createUserError(`Das Feld "${name}" bestehender Arbeitsschritte darf nur mit aktivem Admin Level oder als Teamleitung geändert werden.`);
            }
            // Leer gebliebene Altbestaende stoeren nicht (Statuswechsel), nur das Leeren.
            if (field.required && oldValue.trim() && !newValue.trim()) {
                throw createUserError(`Das Feld "${name}" ist ein Pflichtfeld.`);
            }
        }

        if (roleChanged || protocolChanged) await requireElevatedSession();
        if (statusChanged && current.role === 'master' && !await hasElevatedSession()) {
            const freshConfig = loadConfigReadOnly();
            if (freshConfig) currentConfig = freshConfig;
            if (currentConfig && currentConfig.masterStatusRequiresAdmin === true) {
                throw createUserError('Der Status eines Master-Arbeitsschritts darf nur mit aktivem Admin Level oder als Teamleitung geaendert werden.');
            }
        }

        const result = await dbFunctions.updateEntry(db, { ...payload, role });
        if (result && !result.conflict) sessionNewEntryIds.delete(id); // erster erfolgreicher Save beendet Neuanlage-Freigabe
        return result;
    });
});

// Entfernt Zeitangaben (Slave-Zeitsumme und Zeit des Arbeitsschritts - beides
// Zeiten ALLER Nutzer, siehe db:getGlobalActivity) aus Verlaufszeilen, solange
// kein Admin Level aktiv ist.
async function stripSlaveMinutesUnlessAdmin(rows) {
    // Im Zweifel den Verlauf ohne Zeiten zeigen statt gar nicht.
    if (await hasElevatedSession().catch(() => false)) return rows;
    const strip = (row) => (row && typeof row === 'object' ? { ...row, slave_minutes: null, entry_minutes: null } : row);
    return Array.isArray(rows) ? rows.map(strip) : strip(rows);
}

// "Master-Schritte nur fuer Admins und Teamleitung anzeigen" gilt auch fuer den Verlauf.
async function isMasterHiddenInHistory() {
    return readHideMasterEntries() === true && !await hasElevatedSession().catch(() => false);
}

ipcMain.handle('db:getStatusHistory', (event, entryId) => {
    return safeDbCall(async () => stripSlaveMinutesUnlessAdmin(await dbFunctions.getStatusHistory(db, entryId)));
});

ipcMain.handle('db:addStatusHistory', (event, payload) => {
    return safeDbCall(async () => { await requireWriteAccess(); return dbFunctions.addStatusHistory(db, payload); });
});

// Sollzeit eines Arbeitsschritts direkt aendern (Klick auf "Soll" in der
// Arbeitsschritt-Liste) - nur mit Schreibrechten UND aktivem Admin Level.
ipcMain.handle('db:updateEntryTargetMinutes', (event, payload = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.updateEntryTargetMinutes(db, {
            id: Number(payload.id),
            minutes: payload.minutes,
            initials: payload.initials
        });
    });
});

ipcMain.handle('db:getStammdatenHistory', (event, barcode) => {
    return safeDbCall(() => dbFunctions.getStammdatenHistory(db, barcode));
});

ipcMain.handle('db:getLatestActivityForBarcode', (event, barcode) => {
    return safeDbCall(async () => stripSlaveMinutesUnlessAdmin(
        await dbFunctions.getLatestActivityForBarcode(db, barcode, { hideMaster: await isMasterHiddenInHistory() })));
});

ipcMain.handle('db:addStammdatenHistory', (event, payload) => {
    return safeDbCall(async () => { await requireWriteAccess(); return dbFunctions.addStammdatenHistory(db, payload); });
});

ipcMain.handle('db:deleteEntry', async (event, id) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        const result = await dbFunctions.deleteEntry(db, id, { deletedBy: loggedInUsername });
        sessionNewEntryIds.delete(Number(id));
        return result;
    });
});

// Sonderweg fuer "Verwerfen" einer in DIESER Sitzung neu angelegten, noch
// nicht erstmals gespeicherten Neuanlage. So bleibt das normale Loeschen eines
// bestehenden Arbeitsschritts Admin-geschuetzt, ohne ungespeicherte Platzhalter
// als Karteileichen stehen zu lassen.
ipcMain.handle('db:discardNewEntry', async (event, id) => {
    return safeDbCall(async () => {
        const numericId = Number(id);
        if (!sessionNewEntryIds.has(numericId)) {
            throw createUserError('Dieser Arbeitsschritt ist keine verwerfbare Neuanlage dieser Sitzung.');
        }
        const attachmentRows = await dbFunctions.getAttachments(db, numericId);
        const result = await dbFunctions.deleteEntry(db, numericId, { discard: true });
        sessionNewEntryIds.delete(numericId);
        unlinkAttachmentFiles(attachmentRows);
        return result;
    });
});

// ==========================================
// PAPIERKORB UND BARCODE AENDERN - nur mit aktivem Admin Level
// ==========================================
function getBarcodeMirrorField() {
    const fresh = loadConfigReadOnly();
    if (fresh) currentConfig = fresh;
    const field = (currentConfig && currentConfig.barcodeMirrorField) || '';
    return BARCODE_MIRROR_FIELDS.has(field) ? field : '';
}

// Abgelaufene Pakete werden bei jedem Programmstart und beim Ansehen des
// Papierkorbs entfernt.
async function purgeExpiredTrashEntries(options) {
    unlinkAttachmentFiles(await dbFunctions.purgeExpiredTrash(db, options));
}

// Unabhaengig von Admin Level und Schreibrechten. Ein Fehler darf den Start
// nicht stoeren - der naechste Start versucht es erneut.
async function cleanupTrashAtStartup() {
    try {
        await purgeExpiredTrashEntries({ quick: true });
    } catch (err) {
        console.error('[Papierkorb] Aufräumen beim Start fehlgeschlagen:', err);
    }
}

ipcMain.handle('trash:list', () => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        await purgeExpiredTrashEntries();
        return dbFunctions.listTrash(db);
    });
});

ipcMain.handle('trash:count', () => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        await purgeExpiredTrashEntries();
        return dbFunctions.countTrash(db);
    });
});

ipcMain.handle('trash:findByBarcode', (event, barcode) => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        return dbFunctions.findTrashedDatasets(db, String(barcode || '').trim());
    });
});

ipcMain.handle('trash:restore', (event, id) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.restoreTrash(db, Number(id), {
            restoredBy: loggedInUsername, mirrorField: getBarcodeMirrorField()
        });
    });
});

ipcMain.handle('trash:purge', (event, id) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        unlinkAttachmentFiles(await dbFunctions.purgeTrash(db, Number(id)));
        return true;
    });
});

ipcMain.handle('db:renameBarcode', (event, { oldBarcode, newBarcode } = {}) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.renameBarcode(db, String(oldBarcode || ''), String(newBarcode || '').trim(), {
            changedBy: loggedInUsername, mirrorField: getBarcodeMirrorField()
        });
    });
});

// Umsortieren ist seit dem Master/Slave-Feature nur noch mit aktivem Admin
// Level erlaubt (nicht nur im Frontend ausgegraut, sondern auch hier serverseitig
// erzwungen) - sonst koennte jeder Schreibberechtigte eine Master/Slave-Kette
// versehentlich durcheinanderbringen.
ipcMain.handle('db:reorderEntries', (event, orderedIds) => {
    return safeDbCall(async () => { await requireWriteAccess(); await requireElevatedSession(); return dbFunctions.reorderEntries(db, orderedIds); });
});

ipcMain.handle('db:importEntries', (event, { barcode, entries, templateName }) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        await requireElevatedSession();
        return dbFunctions.importEntries(db, barcode, entries, templateName);
    });
});

// ==========================================
// IPC HANDLER: Stammdaten-Feld-Einstellungen (Admin Level pro Feld)
// ==========================================
ipcMain.handle('db:getStammdatenFieldSettings', () => {
    return safeDbCall(() => dbFunctions.getStammdatenFieldSettings(db));
});

ipcMain.handle('db:updateStammdatenFieldSettings', (event, settings) => {
    return safeDbCall(async () => { await requireAdminSession(); return dbFunctions.updateStammdatenFieldSettings(db, settings); });
});

// ==========================================
// IPC HANDLER: Status-Optionen (geteilt zwischen allen Nutzern)
// ==========================================
// Diese Werte landen spaeter als CSS-Klassen bzw. data-lucide-Attribute im
// Renderer. Deshalb niemals freie Strings aus IPC/DB als Darstellungswert
// akzeptieren, sondern nur die in der UI angebotene feste Palette.
const ALLOWED_STATUS_COLORS = new Set([
    'bg-red-100 text-red-800 border-red-200',
    'bg-blue-100 text-blue-800 border-blue-200',
    'bg-yellow-100 text-yellow-800 border-yellow-200',
    'bg-green-100 text-green-800 border-green-200',
    'bg-purple-100 text-purple-800 border-purple-200',
    'bg-orange-100 text-orange-800 border-orange-200',
    'bg-pink-100 text-pink-800 border-pink-200',
    'bg-cyan-100 text-cyan-800 border-cyan-200',
    'bg-teal-100 text-teal-800 border-teal-200',
    'bg-indigo-100 text-indigo-800 border-indigo-200',
    'bg-lime-100 text-lime-800 border-lime-200',
    'bg-emerald-100 text-emerald-800 border-emerald-200',
    'bg-sky-100 text-sky-800 border-sky-200',
    'bg-amber-100 text-amber-800 border-amber-200',
    'bg-rose-100 text-rose-800 border-rose-200',
    'bg-fuchsia-100 text-fuchsia-800 border-fuchsia-200',
    'bg-violet-100 text-violet-800 border-violet-200',
    'bg-gray-100 text-gray-600 border-gray-200'
]);
// Status-Symbole gibt es nicht mehr (seit 3.50.11). Die Spalte "icon" in
// status_options bleibt aus Kompatibilitaetsgruenden bestehen und bekommt bei
// neuen Status einen festen Wert.
const STATUS_ICON_PLACEHOLDER = 'circle';

function validateStatusAppearance(color) {
    if (!ALLOWED_STATUS_COLORS.has(color)) {
        throw createUserError('Ungueltige Status-Farbe. Bitte eine Farbe aus der vorgegebenen Auswahl verwenden.');
    }
    return { color };
}
ipcMain.handle('db:getStatusOptions', () => {
    return safeDbCall(() => dbFunctions.getStatusOptions(db));
});

ipcMain.handle('db:addStatusOption', (event, payload) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const appearance = validateStatusAppearance(payload && payload.color);
        return dbFunctions.addStatusOption(db, { ...payload, ...appearance, icon: STATUS_ICON_PLACEHOLDER });
    });
});

ipcMain.handle('db:renameStatus', (event, { id, newName }) => {
    return safeDbCall(async () => { await requireAdminSession(); return dbFunctions.renameStatusOption(db, id, newName); });
});

ipcMain.handle('db:deleteStatusOption', (event, id) => {
    return safeDbCall(async () => { await requireAdminSession(); return dbFunctions.deleteStatusOption(db, id); });
});

ipcMain.handle('db:getGlobalActivity', () => {
    return safeDbCall(async () => {
        // Die Slave-Zeitsumme an automatischen Master-Meldungen enthaelt Zeiten
        // ALLER Nutzer - wie die uebrigen Gesamtzeiten nur mit aktivem Admin
        // Level. Ohne Admin Level wird sie hier entfernt, nicht erst im Renderer.
        return stripSlaveMinutesUnlessAdmin(await dbFunctions.getGlobalActivity(db, undefined, { hideMaster: await isMasterHiddenInHistory() }));
    });
});

ipcMain.handle('db:updateStatusAppearance', (event, { id, color }) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const appearance = validateStatusAppearance(color);
        return dbFunctions.updateStatusAppearance(db, id, appearance);
    });
});

// Setzt die beiden Fortschritts-Flags eines Status ("gilt als Erledigt" /
// "in der Erledigt-Anzeige ignorieren") - siehe Spalte "Erledigt" in der
// Uebersicht "Alle Datensaetze".
ipcMain.handle('db:updateStatusFlags', (event, { id, countsAsDone, ignoreInProgress }) => {
    return safeDbCall(async () => { await requireAdminSession(); return dbFunctions.updateStatusFlags(db, id, { countsAsDone, ignoreInProgress }); });
});

// Legt fest, auf welchen EINEN Status ein Master-Arbeitsschritt automatisch
// springt, wenn alle seine Slaves erledigt sind (Master/Slave-Feature).
ipcMain.handle('db:setMasterDoneStatus', (event, { id, enabled }) => {
    return safeDbCall(async () => { await requireAdminSession(); return dbFunctions.setMasterDoneStatus(db, id, !!enabled); });
});

// "Im Master Status Verlauf anzeigen" je Status (mehrere moeglich, ausser
// dem Master-Ziel-Status).
ipcMain.handle('db:setStatusShowInMasterHistory', (event, { id, enabled }) => {
    return safeDbCall(async () => { await requireAdminSession(); return dbFunctions.setStatusShowInMasterHistory(db, id, !!enabled); });
});

// Fenster "Master Status" (seit 3.45.0): Arbeitsschritte im Master-Ziel-Status
// ueber alle Barcodes - nur mit aktivem Admin Level.
ipcMain.handle('db:getMasterStatusEntries', () => {
    return safeDbCall(async () => {
        await requireElevatedSession();
        const cfg = loadConfigReadOnly() || currentConfig;
        if (cfg && cfg.masterStatusWindowEnabled === false) {
            throw createUserError('Das Fenster "Master Status" ist in den Einstellungen deaktiviert.');
        }
        return dbFunctions.getMasterStatusEntries(db);
    });
});

// Statusauswahl je Art des Arbeitsschrittes (Master/Slave/ohne Rolle/alle), seit 3.44.8.
ipcMain.handle('db:setStatusVisibility', (event, { id, forMaster, forSlave, forNormal, forAll }) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        return dbFunctions.setStatusVisibility(db, id, { forMaster: !!forMaster, forSlave: !!forSlave, forNormal: !!forNormal, forAll: !!forAll });
    });
});

// ==========================================
// ANMELDELISTE / ONLINE-STATUS (Admin Bereich, USERS.sqlite)
// ==========================================
const USER_HEARTBEAT_INTERVAL_MS = 5 * 60 * 1000; // alle 5 Minuten

// Traegt fuer den eingeloggten Nutzer den jetzigen Zeitpunkt in USERS.sqlite
// ein. Laeuft periodisch im Hintergrund (siehe initializeApp) - Fehler werden
// bewusst nur protokolliert, nicht dem Nutzer als Toast angezeigt: ein
// fehlgeschlagener Heartbeat (z.B. Netzlaufwerk kurz nicht erreichbar) soll
// die eigentliche Arbeit an der App nicht stoeren, der naechste Versuch in 5
// Minuten repariert das von selbst. Nutzt safeDbCall, damit bei einem
// Verbindungsabbruch dieselbe Reconnect-Logik greift wie bei allen anderen
// Datenbankzugriffen.
async function recordUserHeartbeatNow() {
    const username = getCurrentUsername();
    if (!username) return;

    const result = await safeDbCall(() => dbFunctions.recordUserHeartbeat(usersDb, username, RUNNING_APP_VERSION));
    if (!result.success) {
        console.warn('[Anmeldeliste] Heartbeat fehlgeschlagen:', result.error);
    }
}

// ==========================================
// AUTOMATISCHES BACKUP (Admin Bereich)
// ==========================================
// Sichert - im Standard alle 1 Tag, im Admin Bereich einstellbar auf 1-7 Tage -
// die drei Datenbanken (Workflow Manager.sqlite, Chat.sqlite, USERS.sqlite)
// nach "<Datenordner>/backups/<JJJJ-MM-TT>/". Im selben Durchlauf wird
// (seit 3.24.2) auch der gemeinsame Anhang-Speicher unter
// "<Datenordner>/backups/attachments" aktualisiert (siehe
// syncAttachmentsArchive) - dadurch sind Datenbank- und Anhang-Sicherung
// immer zum exakt gleichen Zeitpunkt auf demselben Stand. Aeltere
// datumsbenannte Backup-Ordner als die im Admin Bereich eingestellte
// Aufbewahrungsdauer (14-28 Tage, Standard 14) werden automatisch
// geloescht. Die automatische Pruefung laesst sich im Admin Bereich
// komplett deaktivieren - ein manuelles "Jetzt sichern" bleibt davon
// unabhaengig immer moeglich (siehe backup:runNow).
//
// MEHRERE GLEICHZEITIG LAUFENDE APP-INSTANZEN: Da mehrere Nutzer gleichzeitig
// die App geoeffnet haben koennen, darf nicht jede Instanz gleichzeitig ihr
// eigenes Backup fuer denselben Tag anlegen. Als Absicherung dient eine
// kleine Lock-Datei, die mit dem 'wx'-Dateisystem-Flag erzeugt wird - das
// schlaegt garantiert (atomar) fehl, wenn die Datei schon existiert. Nur die
// Instanz, die die Lock-Datei als Erste erfolgreich anlegt, fuehrt das
// Backup durch; alle anderen erkennen den Fehlschlag und lassen es.
//
// Getrennt von "wurde versucht" (Lock-Datei) wird "ist fertig" separat ueber
// eine .complete-Markierung festgehalten. Stuerzt die sichernde Instanz
// mitten im Kopiervorgang ab, bleibt zwar die Lock-Datei stehen, aber ohne
// .complete - eine spaetere Pruefung erkennt eine mehr als 30 Minuten alte
// Lock-Datei als verwaist und erlaubt einen neuen Versuch (Selbstheilung,
// ohne eine komplexe verteilte Sperrlogik zu benoetigen).
const BACKUP_CHECK_INTERVAL_MS = 60 * 60 * 1000; // stuendlich pruefen (faengt Tageswechsel bei lang laufenden Instanzen ab)
const BACKUP_STALE_LOCK_MS = 30 * 60 * 1000; // 30 Minuten - danach gilt eine Lock-Datei als verwaist

// Erlaubte Bandbreiten fuer die im Admin Bereich einstellbaren Werte - siehe
// DEFAULT_CONFIG. Bei einem Wert ausserhalb dieser Grenzen (z.B. eine
// manipulierte config.json) wird auf den naechstgelegenen gueltigen Wert
// begrenzt statt einen Fehler zu werfen oder mit einem sinnlosen Wert
// weiterzumachen.
function clampBackupIntervalDays(value) {
    const n = parseInt(value, 10);
    if (isNaN(n)) return DEFAULT_CONFIG.backupIntervalDays;
    return Math.min(7, Math.max(1, n));
}
function clampBackupRetentionDays(value) {
    const n = parseInt(value, 10);
    if (isNaN(n)) return DEFAULT_CONFIG.backupRetentionDays;
    return Math.min(28, Math.max(14, n));
}

function getBackupsDir() {
    return path.join(dataDir, 'backups');
}

// REDUNDANTER BACKUP-PFAD (wie in HintHub/UnitHub): Jedes vollstaendige Backup
// wird zusaetzlich in einen frei waehlbaren Ordner gespiegelt (gleicher Aufbau
// wie backups/). Gesichert wird in einen eigenen Unterordner: Das Aufraeumen
// loescht dort datumsbenannte Ordner, das darf nie fremde Daten treffen.
const REDUNDANT_BACKUP_SUBDIR = 'WorkflowManager-Backups';

// null = aus oder noch kein Ordner gewaehlt.
function getRedundantBackupsDir() {
    const cfg = loadConfigReadOnly() || currentConfig || DEFAULT_CONFIG;
    if (cfg.backupRedundantEnabled !== true) return null;
    const base = typeof cfg.backupRedundantPath === 'string' ? cfg.backupRedundantPath.trim() : '';
    return base ? path.join(base, REDUNDANT_BACKUP_SUBDIR) : null;
}

// Mit Zeitgrenze: Ein getrenntes Netzlaufwerk darf nichts aufhalten.
function isDirectoryReachable(dir) {
    let timer;
    return Promise.race([
        fs.promises.stat(dir).then(stat => stat.isDirectory(), () => false),
        new Promise(resolve => { timer = setTimeout(() => resolve(false), 5000); })
    ]).finally(() => clearTimeout(timer));
}

function readCompleteMarker(dayDir) {
    try {
        return fs.readFileSync(path.join(dayDir, '.complete'), 'utf-8');
    } catch (err) {
        return null;
    }
}

// Kopiert das fertige Tagesbackup und die noch fehlenden Anhaenge in den
// redundanten Pfad. Der Tagesordner erscheint dort erst, wenn alles da ist -
// sonst holt catchUpRedundantBackup() es beim naechsten Durchlauf nach.
async function mirrorBackupToRedundant(date) {
    const targetDir = getRedundantBackupsDir();
    if (!targetDir) return { status: 'off' };
    const sourceDayDir = path.join(getBackupsDir(), date);
    if (readCompleteMarker(sourceDayDir) === null) {
        return { status: 'failed', error: 'Das Standard-Backup dieses Tages ist nicht vollständig.' };
    }
    const baseDir = path.dirname(targetDir);
    if (!await isDirectoryReachable(baseDir)) {
        return { status: 'failed', error: `Der redundante Backup-Pfad ist nicht erreichbar: ${baseDir}` };
    }

    const lockPath = path.join(targetDir, `.lock-${date}`);
    const lockToken = `${process.pid}|${os.hostname()}|${crypto.randomUUID()}`;
    const ownsLock = async () => await fs.promises.readFile(lockPath, 'utf-8').catch(() => null) === lockToken;
    try {
        await fs.promises.mkdir(targetDir, { recursive: true });
        try {
            await fs.promises.writeFile(lockPath, lockToken, { flag: 'wx' });
        } catch (err) {
            if (err.code !== 'EEXIST') throw err;
            if (Date.now() - (await fs.promises.stat(lockPath)).mtimeMs <= BACKUP_STALE_LOCK_MS) {
                return { status: 'busy', error: 'Der redundante Backup-Pfad wird gerade von einer anderen Instanz beschrieben.' };
            }
            await fs.promises.writeFile(lockPath, lockToken);
        }

        // Sperre frisch halten: Die erste Kopie vieler Anhaenge kann laenger als
        // 30 Minuten dauern und darf dann nicht als abgestuerzt gelten.
        const heartbeat = setInterval(async () => {
            try {
                if (await ownsLock()) await fs.promises.utimes(lockPath, new Date(), new Date());
            } catch (err) { /* Netz kurz weg - naechster Takt versucht es erneut */ }
        }, 5 * 60 * 1000);
        if (heartbeat.unref) heartbeat.unref();

        try {
            const attachments = await syncAttachmentsArchive(
                path.join(getBackupsDir(), 'attachments'), path.join(targetDir, 'attachments'));
            if (attachments.failed || attachments.error) {
                return { status: 'failed', error: 'Nicht alle Anhänge konnten in den redundanten Pfad kopiert werden.' };
            }
            const dayDir = path.join(targetDir, date);
            const tempDir = path.join(targetDir, `.tmp-${date}`);
            await fs.promises.rm(tempDir, { recursive: true, force: true });
            await fs.promises.cp(sourceDayDir, tempDir, { recursive: true });
            await fs.promises.rm(dayDir, { recursive: true, force: true });
            await fs.promises.rename(tempDir, dayDir);
            return { status: 'ok' };
        } finally {
            clearInterval(heartbeat);
            try { if (await ownsLock()) await fs.promises.unlink(lockPath); } catch (err) { /* egal */ }
        }
    } catch (err) {
        console.error('[Backup] Redundanter Pfad fehlgeschlagen:', err);
        return { status: 'failed', error: err.message || String(err) };
    }
}

// Datum des letzten Backups, das im redundanten Pfad noch fehlt (oder dort
// aelter ist), sonst null.
function getMissingRedundantDate(targetDir) {
    const latest = getMostRecentCompletedBackupDate(getBackupsDir());
    if (!latest) return null;
    const same = readCompleteMarker(path.join(targetDir, latest)) === readCompleteMarker(path.join(getBackupsDir(), latest));
    return same ? null : latest;
}

// Pfad war beim Sichern nicht erreichbar oder wurde erst spaeter eingerichtet.
async function catchUpRedundantBackup() {
    const targetDir = getRedundantBackupsDir();
    if (!targetDir || !await isDirectoryReachable(path.dirname(targetDir))) return;
    const missing = getMissingRedundantDate(targetDir);
    if (missing) await mirrorBackupToRedundant(missing);
}

// Findet das Datum des zuletzt ERFOLGREICH abgeschlossenen Backups (mit
// .complete-Markierung) - liefert null, wenn noch keins existiert. Ein
// unvollstaendiger (abgestuerzter) Versuch zaehlt bewusst NICHT, damit ein
// gescheitertes Backup beim naechsten Check trotz konfiguriertem Intervall
// erneut versucht wird, statt bis zum naechsten Intervall zu warten.
function getMostRecentCompletedBackupDate(backupsDir) {
    if (!fs.existsSync(backupsDir)) return null;
    let entries;
    try {
        entries = fs.readdirSync(backupsDir, { withFileTypes: true });
    } catch (err) {
        return null;
    }
    const completedDates = entries
        .filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name))
        .filter(e => fs.existsSync(path.join(backupsDir, e.name, '.complete')))
        .map(e => e.name)
        .sort(); // JJJJ-MM-TT sortiert sich alphabetisch = chronologisch
    return completedDates.length ? completedDates[completedDates.length - 1] : null;
}

// Lokales Datum (nicht UTC) als "JJJJ-MM-TT" - unabhaengig vom Datumsformat
// des Systems, sortiert sich als Ordnername von selbst chronologisch richtig.
function todayDateString() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

// Rekursive Ordnergroesse in Bytes - nur fuer die Anzeige im Admin Bereich
// gebraucht (Liste vorhandener Backups), daher bewusst simpel gehalten statt
// performance-optimiert; laeuft nur, wenn der Admin die Liste tatsaechlich
// aufruft, nicht im Hintergrund-Takt.
async function getDirSizeBytes(dir) {
    let total = 0;
    let entries;
    try {
        entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch (err) {
        return 0; // Ordner existiert nicht (mehr) - z.B. leeres/fehlendes attachments
    }
    for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
            total += await getDirSizeBytes(full);
        } else {
            try {
                const stat = await fs.promises.stat(full);
                total += stat.size;
            } catch (err) { /* Datei zwischenzeitlich verschwunden - ignorieren */ }
        }
    }
    return total;
}

// Fuehrt - falls fuer heute noch nicht geschehen - ein komplettes Backup
// durch. `force=true` (manueller "Jetzt sichern"-Button im Admin Bereich)
// ignoriert die .complete-Pruefung und sichert in jedem Fall neu, respektiert
// aber weiterhin die Lock-Datei (kein doppeltes gleichzeitiges Backup).
// Haelt einen DAUERHAFTEN, NUR WACHSENDEN Spiegel aller Anhaenge unter
// "<Datenordner>/backups/attachments/" - unabhaengig von einzelnen
// Tagesordnern. Da ein einmal hochgeladener Anhang sich nie mehr aendert,
// reicht es, jede Datei GENAU EINMAL dorthin zu kopieren; ein spaeterer
// Sync-Lauf ueberspringt bereits vorhandene Dateien. Das vermeidet, dieselbe
// Datei bei jedem faelligen Backup erneut in einen neuen Tagesordner zu
// kopieren, was den Speicherbedarf sonst mit der Anzahl aufbewahrter
// Backup-Tage vervielfacht haette.
//
// BEWUSST NIEMALS LOESCHEND: wird ein Anhang in der App entfernt (oder ein
// ganzer Arbeitsschritt/Datensatz geloescht), bleibt die Datei hier trotzdem
// erhalten - das ist gewollt und schuetzt zusaetzlich vor versehentlichem
// Loeschen. Ordner mit dem Namensmuster "JJJJ-MM-TT" faellt dieser Ordner
// (er heisst schlicht "attachments") NICHT unter das automatische
// 14-28-Tage-Aufraeumen (cleanupOldBackups filtert strikt auf Datumsnamen).
//
// Wird seit 3.24.2 NICHT mehr bei jeder stuendlichen Pruefung unabhaengig
// vom Backup-Intervall aufgerufen, sondern NUR NOCH GENAU DANN, wenn
// performBackupIfNeeded() tatsaechlich eine neue Datenbank-Sicherung
// durchfuehrt (siehe Aufruf dort). Grund: vorher liefen DB-Sicherung
// (z.B. nur alle 1-7 Tage laut Intervall) und Anhang-Archivierung (jede
// Stunde) zeitlich auseinander - der Anhang-Ordner konnte dadurch bereits
// Dateien enthalten, die es im zugehoerigen, noch nicht faelligen
// Tages-Backup der Datenbank gar nicht gab (oder umgekehrt). Jetzt werden
// Datenbank und Anhaenge in ein und demselben Durchlauf gesichert, sodass
// beide Staende immer zueinander passen. Braucht weiterhin keine eigene
// Lock-Datei - da hier nur fehlende Dateien ERGAENZT werden (kein
// Loeschen/Ueberschreiben), fuehrt ein gleichzeitiger Lauf mehrerer
// Instanzen bestenfalls zu doppelter, aber ungefaehrlicher Arbeit, nicht
// zu einem inkonsistenten Zustand.
async function syncAttachmentsArchive(sourceDir = ATTACHMENTS_DIR, archiveDir = path.join(getBackupsDir(), 'attachments')) {
    if (!fs.existsSync(sourceDir)) return { copied: 0 };

    try {
        if (!fs.existsSync(archiveDir)) {
            fs.mkdirSync(archiveDir, { recursive: true });
        }

        // .tmp = gerade laufende Kopie einer anderen Instanz
        const liveFiles = (await fs.promises.readdir(sourceDir)).filter(name => !name.endsWith('.tmp'));
        let copied = 0;
        let failed = 0;
        for (const fileName of liveFiles) {
            const srcPath = path.join(sourceDir, fileName);
            const destPath = path.join(archiveDir, fileName);
            const tmpPath = `${destPath}.tmp`;
            try {
                const srcSize = (await fs.promises.stat(srcPath)).size;
                if (fs.existsSync(destPath)) {
                    // Vorhandene Kopie nur dann als archiviert werten, wenn sie
                    // vollstaendig ist (gleiche Groesse). Eine abgebrochene
                    // Kopie wird so beim naechsten Lauf repariert.
                    if ((await fs.promises.stat(destPath)).size === srcSize) continue;
                }
                // Erst in eine temporaere Datei kopieren, pruefen, dann umbenennen -
                // so liegt am Zielpfad nie eine halbe Datei.
                await fs.promises.copyFile(srcPath, tmpPath);
                if ((await fs.promises.stat(tmpPath)).size !== srcSize) {
                    throw new Error('Groesse der Kopie weicht vom Original ab.');
                }
                await fs.promises.rename(tmpPath, destPath);
                copied++;
            } catch (err) {
                failed++;
                console.error(`[Backup] Anhang konnte nicht archiviert werden: ${fileName}`, err);
                try { fs.rmSync(tmpPath, { force: true }); } catch (_) { /* egal */ }
                // Einzelner Fehlschlag stoppt nicht den restlichen Lauf - beim
                // naechsten Lauf wird diese Datei erneut versucht.
            }
        }
        if (copied > 0) console.log(`[Backup] ${copied} neue(r) Anhang/Anhänge archiviert.`);
        return { copied, failed };
    } catch (err) {
        console.error('[Backup] Anhang-Archivierung fehlgeschlagen:', err);
        return { copied: 0, error: err.message };
    }
}


// Erst das Backup im Datenordner, danach (ausserhalb seiner Sperre) die Kopie:
// Ein langsamer oder fehlender zweiter Pfad darf es nicht scheitern lassen.
async function performBackupIfNeeded(force = false) {
    const result = await performLocalBackup(force);
    if (result.ran) result.redundant = await mirrorBackupToRedundant(result.date);
    return result;
}

async function performLocalBackup(force) {
    if (!dataDir) return { ran: false, reason: 'Kein Datenordner konfiguriert.' };

    const backupsDir = getBackupsDir();
    const today = todayDateString();
    const dayDir = path.join(backupsDir, today);
    // Temporaerer Zielordner waehrend der Sicherung - beginnt mit einem Punkt
    // und traegt kein reines Datumsformat, wird daher weder vom Aufraeumen
    // (cleanupOldBackups) noch von der Anzeige im Admin Bereich als echtes
    // Backup missverstanden.
    const tempDir = path.join(backupsDir, `.tmp-${today}`);
    // Beim finalen Austausch wird ein vorhandenes gutes Tagesbackup kurzfristig
    // hierhin umbenannt. Bleibt die App/der PC exakt in diesem Fenster stehen,
    // kann der naechste Lauf es wiederherstellen.
    const previousDir = path.join(backupsDir, `.previous-${today}`);
    const lockPath = path.join(backupsDir, `.lock-${today}`);
    const completeMarker = path.join(dayDir, '.complete');

    try {
        if (!fs.existsSync(backupsDir)) {
            fs.mkdirSync(backupsDir, { recursive: true });
        }

        // Crash-Recovery fuer den finalen Verzeichnis-Swap: Falls ein vorheriger
        // Lauf das alte Tagesbackup bereits zu .previous-* umbenannt hatte, aber
        // vor dem Einsetzen des neuen Backups abbrach, das letzte gute Backup
        // wieder an seinen regulaeren Namen setzen.
        if (fs.existsSync(previousDir)) {
            if (!fs.existsSync(dayDir)) {
                fs.renameSync(previousDir, dayDir);
            } else {
                // dayDir existiert ebenfalls -> der neue Swap war erfolgreich;
                // der alte Sicherheitsordner ist nur noch Aufraeum-Rest.
                fs.rmSync(previousDir, { recursive: true, force: true });
            }
        }

        if (!force && fs.existsSync(completeMarker)) {
            return { ran: false, reason: 'Heute bereits gesichert.' };
        }

        if (!force) {
            // Config bewusst rein lesend (loadConfigReadOnly) nachladen, nicht
            // die evtl. veraltete currentConfig aus dem Arbeitsspeicher - eine
            // Einstellungsaenderung durch einen Admin (auch an einer anderen
            // Instanz) soll beim naechsten stuendlichen Check ankommen. Bei
            // einem kurzzeitig nicht erreichbaren Netzlaufwerk lieber mit dem
            // letzten bekannten Stand weitermachen, als versehentlich mit den
            // Standardwerten zu sichern.
            const cfg = loadConfigReadOnly() || currentConfig || DEFAULT_CONFIG;

            if (cfg.backupEnabled === false) {
                return { ran: false, reason: 'Automatisches Backup ist deaktiviert.' };
            }

            const intervalDays = clampBackupIntervalDays(cfg.backupIntervalDays);
            const mostRecent = getMostRecentCompletedBackupDate(backupsDir);
            if (mostRecent) {
                const daysSince = Math.floor(
                    (Date.now() - new Date(mostRecent + 'T00:00:00').getTime()) / (24 * 60 * 60 * 1000)
                );
                if (daysSince < intervalDays) {
                    return { ran: false, reason: `Letztes Backup vor ${daysSince} Tag(en) - Intervall ist ${intervalDays} Tag(e).` };
                }
            }
        }

        // Verwaiste Lock-Datei (aelter als 30 Minuten, vorheriger Versuch
        // vermutlich abgestuerzt) entfernen, damit ein neuer Versuch moeglich ist.
        if (fs.existsSync(lockPath)) {
            try {
                const lockAge = Date.now() - fs.statSync(lockPath).mtimeMs;
                if (lockAge > BACKUP_STALE_LOCK_MS) {
                    fs.unlinkSync(lockPath);
                } else {
                    return { ran: false, reason: 'Backup wird bereits von einer anderen Instanz durchgeführt.' };
                }
            } catch (err) { /* Lock zwischenzeitlich verschwunden - normal weitermachen */ }
        }

        // Atomarer "Claim": schlaegt zuverlaessig fehl, wenn eine andere
        // Instanz zwischen den obigen Zeilen und hier zuerst war. Ein eindeutiger
        // Token verhindert, dass ein sehr alter Besitzer beim spaeteren Aufraeumen
        // versehentlich eine inzwischen neu erzeugte Lock-Datei loescht.
        const backupLockToken = `${process.pid}|${os.hostname()}|${crypto.randomUUID()}`;
        try {
            fs.writeFileSync(lockPath, backupLockToken, { flag: 'wx', encoding: 'utf-8' });
        } catch (err) {
            if (err && err.code === 'EEXIST') {
                return { ran: false, reason: 'Backup wird bereits von einer anderen Instanz durchgeführt.' };
            }
            throw err;
        }

        // Solange diese Instanz lebt, die mtime regelmaessig erneuern. Dadurch
        // wird auch ein laengerer erster Anhang-Abgleich nicht nach 30 Minuten
        // faelschlich als abgestuerzt betrachtet. Nach einem echten Prozessabbruch
        // stoppt der Heartbeat automatisch und die Stale-Recovery greift weiter.
        const backupLockHeartbeat = setInterval(() => {
            try {
                if (fs.readFileSync(lockPath, 'utf-8') === backupLockToken) {
                    const now = new Date();
                    fs.utimesSync(lockPath, now, now);
                }
            } catch (err) { /* Lock verloren/Netz kurz weg -> der eigentliche Backup-Lauf entscheidet */ }
        }, 5 * 60 * 1000);
        if (backupLockHeartbeat.unref) backupLockHeartbeat.unref();

        try {
            // WICHTIG: Erst in einen TEMPORAEREN Ordner sichern und diesen erst
            // nach vollstaendigem Erfolg an seinen endgueltigen Platz
            // verschieben. Frueher wurde ein bereits vorhandenes Tagesbackup
            // ZUERST geloescht und danach neu erstellt - schlug die Sicherung
            // dann fehl (Netzlaufwerk weg, Platte voll, App beendet), war ein
            // zuvor funktionierendes Backup zerstoert. Besonders heikel beim
            // manuellen "Jetzt sichern", das man ja gerade zur Absicherung
            // drueckt. Jetzt bleibt ein vorhandenes Backup bis zum letzten
            // Moment unangetastet.
            if (fs.existsSync(tempDir)) {
                fs.rmSync(tempDir, { recursive: true, force: true }); // Rest eines frueheren Fehlversuchs
            }
            fs.mkdirSync(tempDir, { recursive: true });

            // Die drei Datenbanken als konsistenten SQLite-Snapshot sichern.
            // Seit 3.27.7 nutzt backupEncryptedDatabase() dafuer VACUUM INTO statt
            // better-sqlite3s Online-Backup-API: Bei verschluesselter Quelle kann die
            // Backup-API Quelle und intern erzeugtes Ziel als inkompatibel ablehnen.
            // Das lokale Snapshot-Ziel wird mit demselben SQLCipher-Schluessel
            // verschluesselt/verifiziert und erst danach auf das Netzlaufwerk kopiert.
            if (db) await dbFunctions.backupEncryptedDatabase(db, path.join(tempDir, 'Workflow Manager.sqlite'), databaseKey);
            if (chatDb) await dbFunctions.backupEncryptedDatabase(chatDb, path.join(tempDir, 'Chat.sqlite'), databaseKey);
            if (usersDb) await dbFunctions.backupEncryptedDatabase(usersDb, path.join(tempDir, 'USERS.sqlite'), databaseKey);
            // accounts.sqlite (seit 3.29.0): enthaelt den einzigen Ort, an dem der
            // SQLCipher-Schluessel (verpackt pro Konto) noch existiert - ohne
            // dieses Backup waere ein versehentliches Loeschen/Beschaedigen bei
            // neu eingerichteten Datenordnern (keine Key.txt mehr vorhanden) nicht
            // mehr wiederherstellbar. Unverschluesselt, daher kein SQLCipher-Key noetig.
            if (accountsDb) await dbFunctions.backupAccountsDatabase(accountsDb, path.join(tempDir, 'accounts.sqlite'));

            // Anhaenge werden NICHT mehr pro Tagesordner dupliziert - seit
            // 3.24.0 gibt es dafuer stattdessen einen einzigen, dauerhaft
            // wachsenden Anhang-Speicher (siehe syncAttachmentsArchive).
            // Grund: bei vielen/grossen Anhaengen und mehreren Tagen
            // Aufbewahrung wuchs der Backup-Ordner sonst um ein Vielfaches,
            // obwohl sich Anhaenge nach dem Hochladen nie mehr aendern -
            // dieselbe Datei musste also in jedem einzelnen Tagesordner
            // erneut liegen.
            //
            // Seit 3.24.2 wird dieser Anhang-Speicher genau HIER, also im
            // selben Durchlauf wie die drei Datenbanken, aktualisiert (statt
            // wie zuvor unabhaengig davon bei jeder stuendlichen Pruefung).
            // So sind Datenbank- und Anhang-Sicherung immer exakt zum
            // gleichen Zeitpunkt auf demselben Stand - es kann kein
            // zeitlicher Versatz zwischen beiden mehr entstehen. Ein Fehler
            // bei der Anhang-Archivierung wird dabei bewusst NICHT als
            // Fehlschlag der gesamten Sicherung gewertet (syncAttachmentsArchive
            // faengt eigene Fehler intern ab) - eine erfolgreiche
            // Datenbank-Sicherung soll nicht an einer einzelnen defekten
            // Anhang-Datei scheitern.
            await syncAttachmentsArchive();

            // Alles hat geklappt -> .complete setzen und erst JETZT atomar
            // umschalten. Ein vorhandenes gutes Tagesbackup wird NICHT geloescht,
            // sondern zunaechst zu .previous-* umbenannt. Scheitert das Einsetzen
            // des neuen Ordners, wird das alte sofort zurueckbenannt. Auch ein
            // Prozess-/PC-Abbruch exakt dazwischen ist beim naechsten Lauf durch
            // die Recovery weiter oben reparierbar.
            fs.writeFileSync(path.join(tempDir, '.complete'), new Date().toISOString(), 'utf-8');
            try {
                if (fs.existsSync(previousDir)) {
                    fs.rmSync(previousDir, { recursive: true, force: true });
                }
                if (fs.existsSync(dayDir)) {
                    fs.renameSync(dayDir, previousDir);
                }
                fs.renameSync(tempDir, dayDir);
                if (fs.existsSync(previousDir)) {
                    fs.rmSync(previousDir, { recursive: true, force: true });
                }
            } catch (swapErr) {
                try {
                    if (!fs.existsSync(dayDir) && fs.existsSync(previousDir)) {
                        fs.renameSync(previousDir, dayDir);
                    }
                } catch (restoreErr) {
                    console.error('[Backup] Altes Tagesbackup konnte nach Swap-Fehler nicht automatisch wiederhergestellt werden:', restoreErr);
                }
                throw swapErr;
            }

            console.log(`[Backup] Erfolgreich gesichert nach: ${dayDir}`);
            return { ran: true, date: today };
        } finally {
            // Bei einem Fehlschlag bleibt der temporaere Ordner liegen -
            // aufraeumen, damit er nicht als vermeintliches Backup missverstanden
            // wird und beim naechsten Versuch nicht stoert.
            try {
                if (fs.existsSync(tempDir)) fs.rmSync(tempDir, { recursive: true, force: true });
            } catch (err) { /* egal, naechster Versuch raeumt erneut auf */ }
            clearInterval(backupLockHeartbeat);
            try {
                if (fs.readFileSync(lockPath, 'utf-8') === backupLockToken) fs.unlinkSync(lockPath);
            } catch (err) { /* Lock bereits verschwunden/ersetzt */ }
        }
    } catch (err) {
        console.error('[Backup] Fehlgeschlagen:', err);
        return { ran: false, reason: err.message || String(err) };
    }
}

// Entfernt Reste hart abgebrochener Sicherungen frueherer Tage (.tmp-/.lock-).
// Ordner mit frischer Sperre bleiben: Dort wird gerade gearbeitet.
async function cleanupAbortedBackups(backupsDir, names) {
    const today = todayDateString();
    const dates = new Set(names.map(name => /^\.(?:tmp|lock)-(\d{4}-\d{2}-\d{2})$/.exec(name)).filter(Boolean).map(m => m[1]));
    for (const date of dates) {
        if (date >= today) continue;
        const lockPath = path.join(backupsDir, `.lock-${date}`);
        try {
            const lock = await fs.promises.stat(lockPath).catch(err => { if (err.code === 'ENOENT') return null; throw err; });
            if (lock && Date.now() - lock.mtimeMs <= BACKUP_STALE_LOCK_MS) continue;
            await fs.promises.rm(path.join(backupsDir, `.tmp-${date}`), { recursive: true, force: true });
            await fs.promises.rm(lockPath, { force: true });
        } catch (err) {
            console.error(`[Backup] Rest einer abgebrochenen Sicherung nicht gelöscht: ${date}`, err);
        }
    }
}

// Behaelt die neuesten N vollstaendigen Tagesbackups. Nach Anzahl statt nach
// Alter: Auch nach Wochen ohne Sicherung (Betriebsruhe) bleiben alle erhalten.
async function cleanupBackupsDir(backupsDir, keep) {
    let entries;
    try {
        entries = await fs.promises.readdir(backupsDir, { withFileTypes: true });
    } catch (err) {
        return;
    }
    await cleanupAbortedBackups(backupsDir, entries.map(e => e.name));
    // Nur datumsbenannte Ordner - "attachments" usw. werden nie angefasst.
    const days = entries.filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name)).map(e => e.name).sort();
    const complete = days.filter(day => fs.existsSync(path.join(backupsDir, day, '.complete')));
    if (complete.length <= keep) return;
    const oldestKept = complete[complete.length - keep];

    for (const day of days.filter(name => name < oldestKept)) {
        const fullPath = path.join(backupsDir, day);
        try {
            await fs.promises.rm(fullPath, { recursive: true, force: true });
            console.log(`[Backup] Alten Ordner gelöscht (mehr als ${keep} Tagesbackups): ${fullPath}`);
        } catch (err) {
            console.error(`[Backup] Konnte alten Ordner nicht löschen: ${fullPath}`, err);
        }
    }
}

// Laeuft unabhaengig von backupEnabled und fuer beide Pfade mit derselben Anzahl.
async function cleanupOldBackups() {
    const cfg = loadConfigReadOnly() || currentConfig || DEFAULT_CONFIG;
    const keep = clampBackupRetentionDays(cfg.backupRetentionDays);
    await cleanupBackupsDir(getBackupsDir(), keep);
    const redundantDir = getRedundantBackupsDir();
    if (redundantDir && await isDirectoryReachable(redundantDir)) await cleanupBackupsDir(redundantDir, keep);
}

async function runBackupCheck() {
    // Nur, wenn automatisches Backup ueberhaupt aktiviert ist - deaktiviert
    // soll ausser dem manuellen "Jetzt sichern" gar nichts automatisch
    // schreiben (siehe Admin Bereich, Haekchen "Automatisches Backup aktiviert").
    const cfg = loadConfigReadOnly() || currentConfig || DEFAULT_CONFIG;
    if (cfg.backupEnabled !== false) {
        // Seit 3.24.2 wird syncAttachmentsArchive() NICHT mehr separat hier
        // aufgerufen, sondern findet nur noch INNERHALB von
        // performBackupIfNeeded() statt - und zwar nur dann, wenn dort
        // tatsaechlich eine neue Datenbank-Sicherung durchgefuehrt wird
        // (also gemaess des eingestellten Intervalls, nicht bei jeder
        // stuendlichen Pruefung). Damit sind Datenbank- und Anhang-Stand
        // im Backup-Ordner immer zum exakt gleichen Zeitpunkt aktuell.
        await performBackupIfNeeded(false);
    }
    // Aufraeumen laeuft IMMER, auch bei deaktiviertem automatischem Backup -
    // bereits vorhandene alte Sicherungen sollen trotzdem aufgeraeumt werden.
    await catchUpRedundantBackup();
    await cleanupOldBackups();
}

// Beim App-Start vom Hauptfenster abgefragt: liefert den eingeloggten
// Kontonamen und dessen Schreibrecht (steht seit 3.29.0 bereits durch den
// Login im Startfenster fest, siehe establishSessionAndDatabaseKey).
ipcMain.handle('session:getInfo', () => {
    // isAdmin: seit 3.30.0 - true, wenn das eingeloggte Konto das Adminlevel-
    // Flag hat und main.js die Admin-Sitzung deshalb schon beim Login
    // automatisch entsperrt hat (siehe promptLogin/adminSessionUnlocked). Das
    // Frontend nutzt das, um isAdminLevelActive/updateAdminLevelUI() ohne
    // erneute Passworteingabe nachzuziehen (siehe initSession()).
    return { success: true, data: { username: getCurrentUsername(), canWrite: !!loggedInCanWrite, isAdmin: !!adminSessionUnlocked, isLead: loggedInIsLeadAccount, leadActive: leadSessionActive, rightsConfirmed: loginRightsConfirmed } };
});

// "Abmelden" (seit 3.30.0): startet die App komplett neu, damit erneut das
// Login-Fenster erscheint - dieselbe Technik wie "Datenordner ändern"
// (settings:changeDataDir). Ein sauberer Prozess-Neustart ist deutlich
// robuster als ein "live"-Zuruecksetzen aller Sitzungsvariablen und offenen
// Datenbankverbindungen mitten im laufenden Betrieb.
//
// Gespeicherter Nutzername und gespeichertes Passwort bleiben erhalten, das
// Formular erscheint vorbefuellt. Nur "Automatisch anmelden" wird
// abgeschaltet - sonst liefe das Abmelden ins Leere.
ipcMain.handle('session:logout', () => {
    setAutoLogin(false);
    app.relaunch();
    app.exit(0);
    return { success: true };
});

// Nutzungsvereinbarung (Protokollierung von Aenderungen mit Kontoname,
// siehe termsModal im Frontend) - wird beim App-Start einmal pro
// Konto geprueft. Liegt in USERS.sqlite (usersDb), nicht in der
// Haupt-Datenbank, da es sich um eine reine Pro-Nutzer-Angelegenheit handelt.
// Zeitpunkt der letzten inhaltlichen Aenderung der Nutzungsvereinbarung
// (4.4.0: Chat, Anmeldeliste, Zeiten auch fuer die Teamleitung). Wer vorher zugestimmt hat,
// bekommt die Vereinbarung einmal neu angezeigt. Bei einer kuenftigen
// Textaenderung diesen Wert auf den neuen Zeitpunkt (UTC) setzen.
const TERMS_CHANGED_AT = '2026-12-25T22:45:00.000Z';

ipcMain.handle('terms:check', async () => {
    return safeDbCall(async () => {
        const username = getCurrentUsername();
        const accepted = await dbFunctions.hasAcceptedTerms(usersDb, username, TERMS_CHANGED_AT);
        return { username, accepted };
    });
});

ipcMain.handle('terms:accept', async () => {
    return safeDbCall(async () => {
        const username = getCurrentUsername();
        if (!username) return { success: false };
        await dbFunctions.recordTermsAcceptance(usersDb, username);
        return { success: true };
    });
});

// ==========================================
// IPC HANDLER: NUTZERKONTEN (seit 3.29.0, ersetzt die alte Schreibrechte-Liste)
// ==========================================
// Admin-Bereich, Karte "Nutzerkonten": Liste OHNE Krypto-Felder (siehe
// listAccountsSafe in db.js - salt/wrapped_key/iv/auth_tag/scrypt-Parameter
// verlassen den Main-Prozess nie).
// Adminlevel und Schreibrecht kommen aus userRights.js, nicht aus accounts.sqlite.
ipcMain.handle('accounts:list', () => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const safeRows = await dbFunctions.listAccountsSafe(accountsDb);
        const fullRows = new Map((await dbFunctions.listAccountRows(accountsDb)).map(row => [row.username, row]));
        return safeRows.map(row => {
            const rights = userRights.getAccountRights(db, fullRows.get(row.username));
            return { ...row, can_write: rights.canWrite ? 1 : 0, is_admin: rights.isAdmin ? 1 : 0, is_lead: rights.isLead ? 1 : 0, rights_confirmed: rights.confirmed };
        });
    });
});

// Neues Konto anlegen: verpackt den bereits im Speicher geladenen DB-Schluessel
// (der Admin ist ja selbst eingeloggt) mit dem vergebenen Erstpasswort.
ipcMain.handle('accounts:create', (event, { username, password }) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        assertPasswordLength(password);
        const created = await dbFunctions.createAccount(accountsDb, {
            username, password: String(password), dbKeyBuffer: Buffer.from(databaseKey, 'hex'), canWrite: true
        });
        try {
            await saveAccountRights(await requireAccount(created), { isAdmin: false, canWrite: true });
        } catch (err) {
            await dbFunctions.deleteAccount(accountsDb, created); // kein Konto ohne Rechte zuruecklassen
            throw err;
        }
        try {
            await dbFunctions.deleteDirectChatsOfUser(chatDb, created);
        } catch (err) {
            console.error('[Chat] Alte Direktchats konnten nicht entfernt werden:', err.message);
        }
        return created;
    });
});

// Passwort eines (auch fremden) Kontos zuruecksetzen - ueberschreibt nur die
// Zeile des Zielkontos, der DB-Schluessel selbst aendert sich dabei nie.
ipcMain.handle('accounts:resetPassword', (event, { username, password }) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        assertPasswordLength(password);
        await changeAccountPassword(await requireAccount(username), password, Buffer.from(databaseKey, 'hex'));
        return true;
    });
});

ipcMain.handle('accounts:setCanWrite', (event, { username, canWrite }) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const account = await requireAccount(username);
        await saveAccountRights(account, { canWrite: !!canWrite });
        await dbFunctions.setAccountCanWrite(accountsDb, account.username, !!canWrite); // Kopie fuer aeltere Versionen
        return true;
    });
});

// Adminlevel eines Kontos umschalten (seit 3.30.0). Ein Konto mit Adminlevel
// entsperrt beim Login automatisch die Admin-Sitzung (siehe
// initializeAccountRights) - das gemeinsame Admin-Kennwort bleibt trotzdem
// unveraendert nutzbar.
ipcMain.handle('accounts:setIsAdmin', (event, { username, isAdmin }) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const account = await requireAccount(username);
        const nextIsAdmin = !!isAdmin;
        if (!nextIsAdmin) await assertNotLastAdmin(account);
        const currentSessionLocked = account.username === loggedInUsername
            && !nextIsAdmin
            && adminSessionSource === 'account';
        await saveAccountRights(account, { isAdmin: nextIsAdmin });
        await dbFunctions.setAccountIsAdmin(accountsDb, account.username, nextIsAdmin); // Kopie fuer aeltere Versionen

        // Aendert der eingeloggte Nutzer sein eigenes Flag, den lokalen Spiegel
        // sofort nachziehen. Eine konto-basierte Sitzung wird bei Herabstufung
        // gesperrt; eine separat per Admin-Kennwort freigeschaltete Sitzung
        // bleibt bewusst gueltig.
        if (account.username === loggedInUsername) {
            loggedInIsAdminAccount = nextIsAdmin;
            if (nextIsAdmin) { // Adminlevel ersetzt die Teamleitung
                loggedInIsLeadAccount = false;
                leadSessionActive = false;
            }
            if (currentSessionLocked) clearAdminSession();
        }
        return { currentSessionLocked };
    });
});

ipcMain.handle('accounts:setIsLead', (event, { username, isLead }) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const account = await requireAccount(username);
        if (!isLead) {
            await saveAccountRights(account, { isLead: false });
        } else {
            // Ersetzt ein Adminlevel in EINEM Schritt. Einzeln ginge es beim eigenen
            // Konto nicht: Ohne Adminlevel sind die Einstellungen sofort gesperrt.
            await assertNotLastAdmin(account);
            await saveAccountRights(account, { isAdmin: false, isLead: true });
            // Kopien fuer aeltere Versionen (Teamleitung schliesst Schreibrechte ein)
            await dbFunctions.setAccountIsAdmin(accountsDb, account.username, false);
            await dbFunctions.setAccountCanWrite(accountsDb, account.username, true);
        }
        if (account.username !== loggedInUsername) return { currentSessionLocked: false };

        // Eigenes Konto: Rolle gilt sofort, nicht erst nach der naechsten Anmeldung.
        const currentSessionLocked = !!isLead && adminSessionSource === 'account';
        loggedInIsLeadAccount = !!isLead;
        leadSessionActive = !!isLead;
        if (isLead) {
            loggedInIsAdminAccount = false;
            loggedInCanWrite = true;
        }
        if (currentSessionLocked) clearAdminSession();
        return { currentSessionLocked };
    });
});

// Das letzte verbleibende Konto darf sich nicht selbst loeschen lassen -
// sonst kann sich niemand mehr einloggen und den Schluessel wiederherstellen.
ipcMain.handle('accounts:delete', (event, username) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const count = await dbFunctions.countAccounts(accountsDb);
        if (count <= 1) {
            throw createUserError('Das letzte verbleibende Konto kann nicht gelöscht werden.');
        }
        const account = await requireAccount(username);
        await assertNotLastAdmin(account);
        await dbFunctions.deleteAccount(accountsDb, account.username);
        await dbFunctions.withRetry(() => userRights.removeAccount(db, account.username), 'removeAccountRights');
        return true;
    });
});

// Eigenes Passwort aendern (jeder eingeloggte Nutzer, kein Admin Level
// noetig). Sicherheitspruefung: das ALTE Passwort muss den aktuell im
// Speicher geladenen DB-Schluessel tatsaechlich entpacken koennen, BEVOR
// irgendetwas neu verpackt wird.
ipcMain.handle('account:changeOwnPassword', (event, { oldPassword, newPassword }) => {
    return safeDbCall(async () => {
        assertPasswordLength(newPassword);
        const account = await requireAccount(loggedInUsername);
        let unwrapped;
        try {
            unwrapped = dbFunctions.unwrapDbKey(account, String(oldPassword || ''));
        } catch (err) {
            throw createUserError('Aktuelles Passwort ist falsch.');
        }
        if (unwrapped.toString('hex') !== databaseKey) {
            // Sollte praktisch nie vorkommen (Konto und geladener Schluessel
            // gehoeren zum selben Datenordner) - sicherheitshalber trotzdem prüfen.
            throw createUserError('Aktuelles Passwort ist falsch.');
        }
        await changeAccountPassword(account, newPassword, unwrapped);
        return true;
    });
});

// Liefert die Anmeldeliste (Admin Bereich) - wer war wann zuletzt aktiv.
// Rein lesend, kein eigener Heartbeat-Aufruf hier: der laeuft unabhaengig
// davon alle 5 Minuten im Hintergrund (siehe recordUserHeartbeatNow).
ipcMain.handle('users:list', () => {
    return safeDbCall(async () => { await requireAdminSession(); return dbFunctions.getUserSessions(usersDb); });
});

// Liefert die Liste vorhandener Backup-Ordner (Datum, Groesse, ob
// vollstaendig abgeschlossen) fuer die Anzeige im Admin Bereich.
ipcMain.handle('backup:list', async () => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const backupsDir = getBackupsDir();
        if (!fs.existsSync(backupsDir)) return [];

        const entries = await fs.promises.readdir(backupsDir, { withFileTypes: true });
        const dateFolders = entries.filter(e => e.isDirectory() && /^\d{4}-\d{2}-\d{2}$/.test(e.name));

        // Zweiter Pfad: nur abfragen, wenn er eingerichtet ist. Ist er nicht
        // erreichbar, gilt dort nichts als gesichert.
        const redundantDir = getRedundantBackupsDir();
        const redundantReachable = !!redundantDir && await isDirectoryReachable(path.dirname(redundantDir));

        const results = [];
        for (const entry of dateFolders) {
            const fullPath = path.join(backupsDir, entry.name);
            const completeMarkerPath = path.join(fullPath, '.complete');
            const complete = fs.existsSync(completeMarkerPath);
            // Die .complete-Datei enthaelt seit jeher den exakten Zeitpunkt
            // (new Date().toISOString()), zu dem die Sicherung fertiggestellt
            // wurde (siehe performBackupIfNeeded) - wird hier zusaetzlich zum
            // reinen Vorhandensein ausgelesen, damit der Admin Bereich neben
            // dem Datum auch die Uhrzeit anzeigen kann. Bei unvollstaendigen
            // Sicherungen (kein .complete) oder falls der Dateiinhalt aus
            // irgendeinem Grund kein gueltiges Datum ergibt, bleibt
            // completedAt bewusst null - das Frontend zeigt dann nur das
            // Datum ohne Uhrzeit.
            let completedAt = null;
            if (complete) {
                try {
                    const raw = (await fs.promises.readFile(completeMarkerPath, 'utf-8')).trim();
                    if (raw && !isNaN(Date.parse(raw))) completedAt = raw;
                } catch { /* completedAt bleibt null */ }
            }
            const sizeBytes = await getDirSizeBytes(fullPath);
            const row = { date: entry.name, sizeBytes, complete, completedAt };
            if (redundantDir) {
                // Gleicher Merker = gleicher Stand. Eine aeltere Kopie desselben
                // Tages zaehlt nicht als gesichert.
                row.redundantComplete = complete && redundantReachable
                    && readCompleteMarker(path.join(redundantDir, entry.name)) === readCompleteMarker(fullPath);
            }
            results.push(row);
        }
        results.sort((a, b) => b.date.localeCompare(a.date)); // neueste zuerst
        return results;
    });
});

// Manueller "Jetzt sichern"-Button im Admin Bereich - ignoriert die
// "heute schon erledigt"-Pruefung, respektiert aber weiterhin die Lock-Datei
// (kein doppeltes gleichzeitiges Backup, falls gerade automatisch eines laeuft).
// syncAttachmentsArchive() wird seit 3.24.2 NICHT mehr separat hier
// aufgerufen, sondern laeuft bereits innerhalb von performBackupIfNeeded()
// im selben Durchlauf wie die Datenbank-Sicherung.
ipcMain.handle('backup:runNow', async () => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const result = await performBackupIfNeeded(true);
        if (!result.ran) {
            throw createUserError(result.reason || 'Backup konnte nicht durchgeführt werden.');
        }
        return { redundant: result.redundant };
    });
});

// Warnhinweis unter dem redundanten Pfad in den Einstellungen.
ipcMain.handle('backup:redundantStatus', () => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const targetDir = getRedundantBackupsDir();
        if (!targetDir) return { warning: '' };
        const baseDir = path.dirname(targetDir);
        if (!await isDirectoryReachable(baseDir)) {
            return { warning: 'Der Ordner ist von diesem PC aus gerade nicht erreichbar.' };
        }
        return { warning: getMissingRedundantDate(targetDir) ? 'Das letzte Backup liegt noch nicht in diesem Ordner.' : '' };
    });
});

ipcMain.handle('backup:setRedundantEnabled', (event, enabled) => {
    return updateConfigAsAdmin(cfg => { cfg.backupRedundantEnabled = !!enabled; });
});

// Vor dem Speichern wird geprueft, ob sich dort schreiben laesst - ein falscher
// Pfad soll sofort auffallen, nicht erst beim naechsten Backup.
ipcMain.handle('backup:chooseRedundantPath', async (event) => {
    try {
        await requireAdminSession();
        const result = await dialog.showOpenDialog(BrowserWindow.fromWebContents(event.sender), {
            title: 'Redundanten Backup-Pfad auswählen',
            properties: ['openDirectory', 'createDirectory']
        });
        if (result.canceled || !result.filePaths.length) return { success: false, canceled: true };
        const chosen = result.filePaths[0];
        const targetDir = path.join(chosen, REDUNDANT_BACKUP_SUBDIR);
        const relative = path.relative(path.resolve(dataDir), path.resolve(targetDir));
        if (!relative.startsWith('..') && !path.isAbsolute(relative)) {
            throw createUserError('Bitte einen Ordner außerhalb des Datenordners wählen.');
        }
        fs.mkdirSync(targetDir, { recursive: true });
        const probe = path.join(targetDir, `.probe-${process.pid}`);
        fs.writeFileSync(probe, '');
        fs.unlinkSync(probe);
        const saved = await updateConfigAsAdmin(cfg => { cfg.backupRedundantPath = chosen; });
        return saved.success ? { success: true, data: chosen } : saved;
    } catch (err) {
        return { success: false, error: err.message || String(err) };
    }
});

// ==========================================
// ANHÄNGE (PDF/Bilder je Arbeitsschritt)
// ==========================================
// Endung und MIME-Typ werden als FESTE Paare behandelt. Ein blosses
// "image/*" waere zu weit gefasst (z.B. image/svg+xml) und koennte bei einem
// manipulierten Renderer zu unerwarteten aktiven Dateiformaten fuehren.
const ATTACHMENT_TYPE_BY_EXTENSION = new Map([
    ['.pdf',  { mimeType: 'application/pdf', aliases: ['application/pdf'] }],
    ['.png',  { mimeType: 'image/png', aliases: ['image/png'] }],
    ['.jpg',  { mimeType: 'image/jpeg', aliases: ['image/jpeg'] }],
    ['.jpeg', { mimeType: 'image/jpeg', aliases: ['image/jpeg'] }],
    ['.gif',  { mimeType: 'image/gif', aliases: ['image/gif'] }],
    ['.webp', { mimeType: 'image/webp', aliases: ['image/webp'] }],
    ['.bmp',  { mimeType: 'image/bmp', aliases: ['image/bmp', 'image/x-ms-bmp'] }],
    ['.doc',  { mimeType: 'application/msword', aliases: ['application/msword'] }],
    ['.docx', { mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', aliases: ['application/vnd.openxmlformats-officedocument.wordprocessingml.document'] }],
    ['.xls',  { mimeType: 'application/vnd.ms-excel', aliases: ['application/vnd.ms-excel'] }],
    ['.xlsx', { mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', aliases: ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'] }]
]);
const MAX_ATTACHMENT_SIZE_BYTES = 15 * 1024 * 1024; // 15 MB

function getSafeAttachmentType(fileName, mimeType, { allowMissingMime = true } = {}) {
    const ext = path.extname(String(fileName || '')).toLowerCase();
    const typeInfo = ATTACHMENT_TYPE_BY_EXTENSION.get(ext);
    if (!typeInfo) {
        throw createUserError('Nur PDF-, Bild-, Word- und Excel-Dateien sind als Anhang erlaubt.');
    }

    // File.type kann unter Windows fuer bekannte Endungen leer sein. Die
    // Endung ist deshalb die primaere Whitelist; ist ein MIME-Typ vorhanden,
    // muss er aber zu dieser Endung passen. Gespeichert wird anschliessend immer
    // der kanonische MIME-Typ aus unserer eigenen Tabelle, nie der freie IPC-Wert.
    const suppliedMime = String(mimeType || '').trim().toLowerCase();
    const acceptedMimes = new Set(typeInfo.aliases.map(v => v.toLowerCase()));
    if (!suppliedMime) {
        if (!allowMissingMime) throw createUserError('Der Dateityp des Anhangs fehlt.');
    } else if (!acceptedMimes.has(suppliedMime)) {
        throw createUserError('Dateiendung und Dateityp des Anhangs passen nicht zusammen.');
    }

    return { ext, mimeType: typeInfo.mimeType };
}

function getAttachmentStoredPath(storedName) {
    const name = String(storedName || '');
    if (!name || path.basename(name) !== name || name.includes('..') || name.includes('/') || name.includes('\\')) {
        throw createUserError('Ungueltiger gespeicherter Anhang-Dateiname.');
    }
    return path.join(ATTACHMENTS_DIR, name);
}

// Validiert auch bereits in der Datenbank vorhandene Anhaenge, bevor deren
// Pfad an shell.openPath oder die Inline-Vorschau geht. So kann ein manipuliert
// oder historisch fehlerhaft gespeicherter DB-Eintrag nicht dazu fuehren, dass
// die App eine unerlaubte Dateiendung startet. Bei Alt-Datensaetzen ohne
// gespeicherten MIME-Typ wird die Endung gegen die feste Whitelist geprueft und
// daraus der kanonische MIME-Typ abgeleitet; widerspruechliche MIME-Werte werden
// weiterhin abgelehnt.
function getValidatedAttachment(row) {
    if (!row) throw createUserError('Anhang wurde nicht gefunden.');
    const typeInfo = getSafeAttachmentType(row.original_name, row.mime_type, { allowMissingMime: true });
    const storedExt = path.extname(String(row.stored_name || '')).toLowerCase();
    if (storedExt !== typeInfo.ext) {
        throw createUserError('Gespeicherter Anhang ist inkonsistent (Dateityp/Dateiendung).');
    }
    return {
        filePath: getAttachmentStoredPath(row.stored_name),
        mimeType: typeInfo.mimeType
    };
}

ipcMain.handle('attachments:list', (event, entryId) => {
    return safeDbCall(async () => {
        const rows = await dbFunctions.getAttachments(db, entryId);
        return rows.map(row => ({ ...row, previewable: canPreviewAttachment(row) }));
    });
});

ipcMain.handle('attachments:add', async (event, { entryId, name, mimeType, dataBase64 }) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        const attachmentType = getSafeAttachmentType(name, mimeType, { allowMissingMime: true });
        const ext = attachmentType.ext;

        if (typeof dataBase64 !== 'string' || dataBase64.length === 0) {
            throw createUserError('Der Anhang enthält keine Dateidaten.');
        }
        // Vor Buffer.from bereits die kodierte Groesse begrenzen, damit ein
        // manipuliertes Renderer-Skript nicht erst eine extrem grosse Base64-
        // Zeichenkette im Main-Prozess dekodieren lassen kann.
        const maxBase64Chars = Math.ceil(MAX_ATTACHMENT_SIZE_BYTES / 3) * 4 + 16;
        if (dataBase64.length > maxBase64Chars) {
            throw createUserError('Die Datei ist zu groß (max. 15 MB pro Anhang).');
        }
        const buffer = Buffer.from(dataBase64, 'base64');
        if (buffer.length === 0) {
            throw createUserError('Der Anhang ist leer oder konnte nicht gelesen werden.');
        }
        if (buffer.length > MAX_ATTACHMENT_SIZE_BYTES) {
            throw createUserError('Die Datei ist zu groß (max. 15 MB pro Anhang).');
        }

        const storedName = `${crypto.randomUUID()}${ext}`;
        const filePath = getAttachmentStoredPath(storedName);
        fs.writeFileSync(filePath, buffer);

        try {
            return await dbFunctions.addAttachment(db, {
                entryId, originalName: name, storedName, mimeType: attachmentType.mimeType, size: buffer.length
            });
        } catch (dbErr) {
            // Falls der Datenbank-Eintrag fehlschlägt, verwaiste Datei wieder entfernen
            fs.unlink(filePath, () => {});
            throw dbErr;
        }
    });
});

ipcMain.handle('attachments:delete', async (event, id) => {
    return safeDbCall(async () => {
        await requireWriteAccess();
        const row = await dbFunctions.deleteAttachment(db, id);
        if (row) unlinkAttachmentFiles([row]);
        return row;
    });
});

// Findet Dateien im attachments-Ordner, die keinem Eintrag mehr in der
// Datenbank zugeordnet sind ("Datenleichen", z.B. wenn eine Datei beim
// Loeschen gerade in einem anderen Programm geoeffnet war). Rein lesend -
// loescht noch nichts, siehe attachments:deleteOrphaned.
ipcMain.handle('attachments:findOrphaned', async () => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const allFiles = fs.readdirSync(ATTACHMENTS_DIR).filter(f => {
            // Unterordner (sollte es eigentlich nicht geben) sicherheitshalber ignorieren
            return fs.statSync(path.join(ATTACHMENTS_DIR, f)).isFile();
        });
        const referenced = new Set(
            db.prepare('SELECT stored_name FROM attachments').all().map(r => r.stored_name)
        );
        // Dateien im Papierkorb werden noch gebraucht.
        (await dbFunctions.getTrashStoredNames(db)).forEach(name => referenced.add(name));
        return allFiles
            .filter(f => !referenced.has(f))
            .map(f => {
                const stat = fs.statSync(path.join(ATTACHMENTS_DIR, f));
                return { name: f, size: stat.size };
            });
    });
});

// UMGEKEHRTE Richtung zu findOrphaned: findet Datenbank-Eintraege, deren
// Datei im attachments-Ordner NICHT (mehr) existiert - z.B. nach einem
// unvollstaendigen Wiederherstellen eines Backups (siehe Admin Bereich,
// Karte "Automatisches Backup" -> Anleitung "Sicherung zurückspielen").
// Rein lesend/diagnostisch - loescht oder aendert nichts, der Admin
// entscheidet selbst, was mit betroffenen Arbeitsschritten geschehen soll
// (z.B. die fehlende Datei von anderer Stelle nachtraeglich einspielen).
ipcMain.handle('attachments:findMissing', async () => {
    return safeDbCall(async () => {
        await requireAdminSession();
        const all = await dbFunctions.getAllAttachmentsWithContext(db);
        return all.filter(a => !fs.existsSync(getAttachmentStoredPath(a.stored_name)));
    });
});

// Loescht die uebergebenen, zuvor per findOrphaned gefundenen Dateien
// physisch vom Datentraeger. Sicherheitshalber werden Dateinamen mit
// Pfadtrennzeichen abgelehnt, damit nicht versehentlich (oder absichtlich)
// ausserhalb des attachments-Ordners geloescht werden kann.
ipcMain.handle('attachments:deleteOrphaned', async (event, fileNames) => {
    return safeDbCall(async () => {
        await requireAdminSession();
        let deletedCount = 0;
        // Zwischen Suchen und Loeschen kann etwas im Papierkorb gelandet sein.
        const inTrash = await dbFunctions.getTrashStoredNames(db);
        (fileNames || []).forEach(name => {
            if (inTrash.has(name)) return;
            let filePath;
            try {
                filePath = getAttachmentStoredPath(name);
            } catch (err) {
                return; // ungueltigen/verdächtigen Namen niemals auflösen
            }
            if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
                fs.unlinkSync(filePath);
                deletedCount++;
            }
        });
        return deletedCount;
    });
});

ipcMain.handle('attachments:open', async (event, id) => {
    return safeDbCall(async () => {
        const row = await dbFunctions.getAttachmentById(db, id);
        const { filePath } = getValidatedAttachment(row);
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            throw createUserError('Die Anhang-Datei wurde nicht gefunden.');
        }
        const errorMsg = await shell.openPath(filePath);
        if (errorMsg) throw createUserError('Datei konnte nicht geöffnet werden: ' + errorMsg);
        return true;
    });
});

// Liefert die Rohdaten eines Anhangs (Base64) für die Inline-Vorschau
// (Bilder/PDFs) im Programm selbst, ohne eine externe Anwendung zu starten.
const PREVIEWABLE_ATTACHMENT_MIMES = new Set([
    'application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/bmp'
]);

function isPreviewableMime(mimeType) {
    return PREVIEWABLE_ATTACHMENT_MIMES.has(String(mimeType || '').toLowerCase());
}

// Fuer die Anhangliste: Nur Anhaenge mit Vorschau bekommen das Auge.
function canPreviewAttachment(row) {
    try { return isPreviewableMime(getValidatedAttachment(row).mimeType); } catch (err) { return false; }
}

ipcMain.handle('attachments:getData', async (event, id) => {
    return safeDbCall(async () => {
        const row = await dbFunctions.getAttachmentById(db, id);
        if (!row) throw createUserError('Anhang wurde nicht gefunden.');
        const { filePath, mimeType } = getValidatedAttachment(row);
        if (!isPreviewableMime(mimeType)) {
            return { previewable: false };
        }
        if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) {
            throw createUserError('Die Anhang-Datei wurde nicht gefunden.');
        }
        const stat = fs.statSync(filePath);
        if (stat.size > MAX_ATTACHMENT_SIZE_BYTES) {
            throw createUserError('Die Vorschau ist zu groß (max. 15 MB).');
        }
        const buffer = fs.readFileSync(filePath);
        return {
            previewable: true,
            mimeType,
            originalName: row.original_name,
            dataBase64: buffer.toString('base64')
        };
    });
});

// ==========================================
// PDF-EXPORT
// ==========================================
function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

// Bildet dieselbe Farbpalette ab, die auch in tailwind-local.css für die
// Status-Badges in der App verwendet wird - für den PDF-Export brauchen wir
// echte Hex-Werte statt Tailwind-Klassennamen (die kennt das PDF ja nicht).
const STATUS_COLOR_HEX = {
    yellow: { bg: "#fef9c3", text: "#854d0e", border: "#fef08a" },
    green:  { bg: "#dcfce7", text: "#166534", border: "#bbf7d0" },
    blue:   { bg: "#dbeafe", text: "#1e40af", border: "#bfdbfe" },
    purple: { bg: "#f3e8ff", text: "#6b21a8", border: "#e9d5ff" },
    pink:   { bg: "#fce7f3", text: "#9d174d", border: "#fbcfe8" },
    orange: { bg: "#ffedd5", text: "#9a3412", border: "#fed7aa" },
    cyan:   { bg: "#cffafe", text: "#155e75", border: "#a5f3fc" },
    red:    { bg: "#fee2e2", text: "#991b1b", border: "#fecaca" },
    teal:   { bg: "#ccfbf1", text: "#115e59", border: "#99f6e4" },
    indigo: { bg: "#e0e7ff", text: "#3730a3", border: "#c7d2fe" },
    lime: { bg: "#ecfccb", text: "#3f6212", border: "#d9f99d" },
    emerald: { bg: "#d1fae5", text: "#065f46", border: "#a7f3d0" },
    sky: { bg: "#e0f2fe", text: "#075985", border: "#bae6fd" },
    amber: { bg: "#fef3c7", text: "#92400e", border: "#fde68a" },
    rose: { bg: "#ffe4e6", text: "#9f1239", border: "#fecdd3" },
    fuchsia: { bg: "#fae8ff", text: "#86198f", border: "#f5d0fe" },
    violet: { bg: "#ede9fe", text: "#5b21b6", border: "#ddd6fe" },
    gray:   { bg: "#f3f4f6", text: "#4b5563", border: "#e5e7eb" }
};

// Extrahiert aus einem Klassen-String wie "bg-yellow-100 text-yellow-800
// border-yellow-200" die passenden Hex-Farben für den PDF-Export.
function resolveStatusColorHex(colorClassString) {
    const match = /bg-([a-z]+)-/.exec(colorClassString || "");
    const family = match ? match[1] : null;
    return STATUS_COLOR_HEX[family] || STATUS_COLOR_HEX.gray;
}

// Standardnamen der Stammdaten-Felder für den PDF-Export/Ausdruck - Spiegel von
// STAMMDATEN_FIELD_LABELS im Frontend. Ein Admin kann diese im Admin Bereich
// pro Feld umbenennen (siehe stammdaten_field_settings); hier nur die
// Rückfallebene, falls (noch) kein eigener Name vergeben wurde.
const DEFAULT_STAMMDATEN_FIELD_LABELS = {
    feld1: 'Feld 1',
    feld2: 'Feld 2',
    feld3: 'Feld 3',
    feld4: 'Feld 4',
    feld5: 'Feld 5',
    feld6: 'Feld 6',
    feld7: 'Feld 7',
    feld8: 'Feld 8',
    feld9: 'Feld 9',
    feld10: 'Feld 10'
};

// Anzeigenamen aller Stammdaten-Felder: eigener Name aus dem Admin Bereich,
// sonst "Feld 1" bis "Feld 10".
async function loadStammdatenFieldLabels() {
    const rows = await dbFunctions.getStammdatenFieldSettings(db);
    const labels = { ...DEFAULT_STAMMDATEN_FIELD_LABELS };
    (rows || []).forEach(row => {
        if (row.custom_label) labels[row.field_key] = row.custom_label;
    });
    return labels;
}

// Zentrale Einstellungen fuer Ausdruck und PDF (seit 4.3.1), liegen in der
// Datenbank und gelten fuer alle Nutzer.
const DEFAULT_REPORT_SETTINGS = {
    title: 'Arbeitsschrittprotokoll',
    fileName: '{Titel}_{Kennung}',
    footer: '',
    pageNumbers: true,
    creator: true,
    // false = Zusatzfeld immer ausgeben, true = beim Drucken abwaehlbar
    extraOptional: false,
    textOptional: false,
    // true = beim Drucken laesst sich statt des Unterschriftsfelds ein Name eintragen
    nameField: false,
    nameFieldLabel: 'Name',
    // true = "Drucken / PDF" bzw. der zentrale Ausdruck nur mit Schreibrechten oder hoeher
    printWriteOnly: false,
    centralWriteOnly: false,
    // Zentraler Ausdruck: zweiter Knopf, dessen Inhalt hier fuer alle feststeht
    centralEnabled: false,
    centralButton: 'Protokoll',
    centralTitle: 'Protokoll',
    centralHistory: true,
    centralExtra: true,
    centralText: true,
    centralHideEmpty: false,
    centralRoleMarks: true,
    centralRoles: 'all',    // all, master, slave, both oder protocol
    centralSign: 'name',    // name, signature oder none
    centralNameLabel: 'Name'
};

function normalizeReportSettings(settings) {
    const s = settings && typeof settings === 'object' ? settings : {};
    const line = (value, max) => String(value || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
    return {
        title: line(s.title, 80) || DEFAULT_REPORT_SETTINGS.title,
        fileName: line(s.fileName, 150) || DEFAULT_REPORT_SETTINGS.fileName,
        footer: line(s.footer, 150),
        pageNumbers: s.pageNumbers !== false,
        creator: s.creator !== false,
        extraOptional: s.extraOptional === true,
        textOptional: s.textOptional === true,
        nameField: s.nameField === true,
        nameFieldLabel: line(s.nameFieldLabel, 40) || DEFAULT_REPORT_SETTINGS.nameFieldLabel,
        printWriteOnly: s.printWriteOnly === true,
        centralWriteOnly: s.centralWriteOnly === true,
        centralEnabled: s.centralEnabled === true,
        centralButton: line(s.centralButton, 25) || DEFAULT_REPORT_SETTINGS.centralButton,
        centralTitle: line(s.centralTitle, 80) || DEFAULT_REPORT_SETTINGS.centralTitle,
        centralHistory: s.centralHistory !== false,
        centralExtra: s.centralExtra !== false,
        centralText: s.centralText !== false,
        centralHideEmpty: s.centralHideEmpty === true,
        centralRoleMarks: s.centralRoleMarks !== false,
        centralRoles: ['master', 'slave', 'both', 'protocol'].includes(s.centralRoles) ? s.centralRoles : 'all',
        // Gehoert zum zentralen Ausdruck: ist der aus, ist auch das Kennzeichen aus
        protocolEnabled: s.protocolEnabled === true && s.centralEnabled === true,
        centralSign: ['signature', 'none'].includes(s.centralSign) ? s.centralSign : 'name',
        centralNameLabel: line(s.centralNameLabel, 40) || DEFAULT_REPORT_SETTINGS.centralNameLabel
    };
}

// Zentraler Ausdruck: Vom Nutzer kommt nur der Name, alles andere aus den
// Einstellungen - auch wenn die Oberflaeche etwas anderes mitschickt.
// Den Verlauf bekommen Konten mit reinen Leserechten auch hier nicht.
// Der Ersteller steht hier nie, sein Haken gilt nur fuer "Drucken / PDF".
function resolveCentralReport(settings, requested, mayReadHistory) {
    const s = normalizeReportSettings(settings);
    if (!s.centralEnabled) throw new Error('Dieser Ausdruck ist nicht mehr eingeschaltet.');
    const { signName } = normalizeReportOptions(requested);
    // Ist die Protokoll-Funktion aus, gilt eine alte Auswahl "Protokoll" als "Alle"
    const centralRoles = s.centralRoles === 'protocol' && !s.protocolEnabled ? 'all' : s.centralRoles;
    if (s.centralSign === 'name' && !signName) throw new Error('Bitte einen Namen eintragen.');
    return {
        settings: { ...s, title: s.centralTitle, creator: false, extraOptional: true, textOptional: true,
            nameField: s.centralSign === 'name', nameFieldLabel: s.centralNameLabel },
        options: {
            includeHistory: s.centralHistory && mayReadHistory, includeExtra: s.centralExtra, includeText: s.centralText,
            hideEmptyFields: s.centralHideEmpty, showRoleMarks: s.centralRoleMarks,
            roles: centralRoles === 'both' ? ['master', 'slave'] : [centralRoles],
            protocol: centralRoles === 'protocol',
            signature: s.centralSign === 'signature', signName
        }
    };
}

function loadReportSettings() {
    return normalizeReportSettings(dbFunctions.getReportSettings(db));
}

// Fuer die Kachel in den Einstellungen: null, wenn die Datenbank gerade nicht
// lesbar ist - dann bleibt der zuletzt geladene Stand stehen.
function readReportSettingsForUi() {
    try {
        return db ? loadReportSettings() : null;
    } catch (err) {
        return null;
    }
}

// Dateiname ohne Endung aus den Bausteinen {Titel}, {Kennung}, {Datum} und
// {Feld1} bis {Feld10}.
function buildReportFileName(dataset, settings) {
    const s = normalizeReportSettings(settings);
    const d = new Date();
    const pad = n => String(n).padStart(2, '0');
    const values = {
        titel: s.title,
        kennung: dataset.barcode,
        datum: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    };
    for (let i = 1; i <= 10; i++) values['feld' + i] = dataset['feld' + i];
    // Leere Angaben fallen samt Unterstrich weg
    const name = s.fileName
        .split('_')
        .map(part => part.replace(/\{(Titel|Kennung|Datum|Feld(?:10|[1-9]))\}/gi, (m, key) => String(values[key.toLowerCase()] ?? '').trim()))
        .filter(Boolean)
        .join('_')
        .replace(/[\\/:*?"<>|\r\n]+/g, '_')
        .slice(0, 180)
        .replace(/[. ]+$/, '');
    return name || 'Export';
}

// Text als CSS-Zeichenkette (fuer die Seitenraender) - alles ausser
// Buchstaben, Ziffern und Leerzeichen als Hex-Code, damit nichts ausbricht.
function cssString(text) {
    return '"' + Array.from(String(text), c => /[A-Za-z0-9 ]/.test(c) ? c : '\\' + c.codePointAt(0).toString(16) + ' ').join('') + '"';
}

// options (seit 3.50.0): includeHistory (Standard an) und hideEmptyFields
// (Standard aus) - ohne Angabe sieht der Ausdruck aus wie bisher.
function normalizeReportOptions(options) {
    const o = options && typeof options === 'object' ? options : {};
    // roles (seit 3.50.11): nur Arbeitsschritte dieser Rollen ausgeben, z. B.
    // ['master'], ['slave'] oder beide. Ohne gueltige Angabe: alle Arbeitsschritte.
    const roles = Array.isArray(o.roles) ? [...new Set(o.roles.filter(r => r === 'master' || r === 'slave'))] : [];
    return {
        includeHistory: o.includeHistory !== false,
        hideEmptyFields: o.hideEmptyFields === true,
        showRoleMarks: o.showRoleMarks !== false,
        signature: o.signature === true,
        signName: typeof o.signName === 'string' ? o.signName.replace(/\s+/g, ' ').trim().slice(0, 80) : '',
        includeExtra: o.includeExtra !== false,
        includeText: o.includeText !== false,
        // Nur Protokoll-Arbeitsschritte: ersetzt die Auswahl nach Master/Slave
        protocol: o.protocol === true,
        roles: roles.length > 0 && o.protocol !== true ? roles : null
    };
}

function filterEntriesByRole(entries, roles, protocol) {
    const list = entries || [];
    if (protocol) return list.filter(e => e.protocol);
    return roles ? list.filter(e => roles.includes(e.role)) : list;
}

function buildReportHtml(dataset, statusColorMap, logoBase64, appVersion, appAuthor, fieldLabels, options, settings, creatorName, detailFields) {
    // Ohne settings (nur in Tests) ohne Fusszeile, Kennung je Seite, Seitenzahl und Ersteller
    const report = normalizeReportSettings(settings || { pageNumbers: false, creator: false });
    const pageStyle = 'font-family: Arial, Helvetica, sans-serif; font-size: 9px; color: #6b7280;';
    const pageBoxes = (report.footer ? ` @bottom-left { content: ${cssString(report.footer)}; ${pageStyle} }` : '')
        // Kennung immer auf jeder Seite, damit lose Blaetter zuzuordnen sind
        + (settings ? ` @bottom-center { content: ${cssString('Kennung: ' + String(dataset.barcode ?? ''))}; ${pageStyle} color: #1f2937; font-weight: bold; }` : '')
        + (report.pageNumbers ? ` @bottom-right { content: "Seite " counter(page) " von " counter(pages); ${pageStyle} }` : '');
    const { includeHistory, hideEmptyFields, showRoleMarks, signature, signName, roles, protocol, includeExtra, includeText } = normalizeReportOptions(options);
    fieldLabels = fieldLabels || DEFAULT_STAMMDATEN_FIELD_LABELS;
    const detail = detailFields || {};
    const detailNames = {
        title: detail.title?.label || 'Titel',
        text: detail.text?.label || 'Zusatzfeld 2',
        extra: detail.extra?.label || 'Zusatzfeld 1'
    };
    // Abwaehlen wirkt nur, wenn die Einstellung es erlaubt
    const showExtra = detail.extra?.enabled === true && (includeExtra || !report.extraOptional);
    const showText = detail.text?.enabled !== false && (includeText || !report.textOptional);
    // Stehen beide Felder in der Spalte, bekommt jeder Text seinen Namen davor
    const showBoth = showExtra && showText;
    const heute = new Date().toLocaleDateString('de-DE', { year: 'numeric', month: '2-digit', day: '2-digit' });
    const uhrzeit = new Date().toLocaleTimeString('de-DE', { hour: '2-digit', minute: '2-digit' });

    const logoHtml = logoBase64
        ? `<img src="data:image/png;base64,${logoBase64}" class="report-logo" alt="Logo">`
        : '';

    const rows = filterEntriesByRole(dataset.eintraege, roles, protocol).map(e => {
        const NEUANLAGE_COLOR = { bg: "#e0e7ff", text: "#3730a3", border: "#c7d2fe" };
        const colors = e.status === 'NEUANLAGE' ? NEUANLAGE_COLOR : (statusColorMap[e.status] || STATUS_COLOR_HEX.gray);

        const historyHtml = (e.history && e.history.length > 0)
            ? e.history.map(h => {
                const dt = new Date(h.changed_at);
                const formatted = dt.toLocaleString('de-DE', {
                    day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit'
                });
                if (h.field_name === 'Text' || h.field_name === 'Zusatztext') {
                    // Mehrzeilige Texte bewusst ohne alten/neuen Wert - koennen sehr lang sein.
                    const name = h.field_name === 'Text' ? detailNames.text : detailNames.extra;
                    return `<div class="history-line">${formatted} Uhr – <b>${escapeHtml(h.initials)}</b> → ${escapeHtml(name)} geändert</div>`;
                }
                if (h.field_name === 'Messwert') {
                    return `<div class="history-line">${formatted} Uhr – <b>${escapeHtml(h.initials)}</b> → Messwert ${escapeHtml(h.new_value)}</div>`;
                }
                if (h.field_name === 'Titel') {
                    return `<div class="history-line">${formatted} Uhr – <b>${escapeHtml(h.initials)}</b> → ${escapeHtml(detailNames.title)} geändert: "${escapeHtml(h.old_value || '(leer)')}" → "${escapeHtml(h.new_value || '(leer)')}"</div>`;
                }
                if (h.field_name === 'Sollzeit') {
                    // Gleiche Schreibweise wie formatMinutes() im Frontend.
                    const fmt = (v) => { const m = Number(v) || 0; if (m < 60) return `${m} Min`; const r = m % 60; return r === 0 ? `${Math.floor(m / 60)} Std` : `${Math.floor(m / 60)} Std ${r} Min`; };
                    return `<div class="history-line">${formatted} Uhr – <b>${escapeHtml(h.initials)}</b> → Sollzeit geändert: ${escapeHtml(fmt(h.old_value))} → ${escapeHtml(fmt(h.new_value))}</div>`;
                }
                return `<div class="history-line">${formatted} Uhr – <b>${escapeHtml(h.initials)}</b> → ${escapeHtml(h.new_value || h.status)}</div>`;
            }).join('')
            : '<span class="empty">-</span>';

        // Master/Slave wie in der App: farbiger Streifen links plus Kuerzel M / S.
        const roleClass = !showRoleMarks ? '' : (e.role === 'master' ? 'master' : (e.role === 'slave' ? 'slave' : ''));
        const roleMark = roleClass
            ? `<span class="role-dot role-${roleClass}" title="${roleClass === 'master' ? 'Master' : 'Slave'}-Arbeitsschritt">${roleClass === 'master' ? 'M' : 'S'}</span> `
            : '';

        let measures = [];
        try { measures = JSON.parse(e.measurements || '[]'); } catch (err) { /* ohne Messwerte drucken */ }
        const measureHtml = measures.map(m => {
            const num = v => (v === '' ? null : Number(String(v).replace(',', '.')));
            const value = num(m.value), min = num(m.min), max = num(m.max);
            const known = value !== null && (min !== null || max !== null);
            const ok = known && (min === null || value >= min) && (max === null || value <= max);
            const withUnit = v => (m.unit ? `${v} ${m.unit}` : v);
            const range = m.min && m.max ? `${withUnit(m.min)} – ${withUnit(m.max)}` : (m.min ? `min. ${withUnit(m.min)}` : (m.max ? `max. ${withUnit(m.max)}` : ''));
            const mark = known ? `<b style="color:${ok ? '#15803d' : '#b91c1c'}">${ok ? '✓' : '✗'} ${escapeHtml(m.value)}</b>` : escapeHtml(m.value || '______');
            return `<div>${escapeHtml(m.name)}: ${mark} ${escapeHtml(m.unit)}${range ? ` <span style="color:#6b7280">(Soll ${escapeHtml(range)})</span>` : ''}</div>`;
        }).join('');

        const texts = [showExtra && [detailNames.extra, e.extra_text], showText && [detailNames.text, e.text]]
            .filter(part => part && part[1])
            .map(([name, value]) => (showBoth ? `<b>${escapeHtml(name)}:</b> ` : '') + escapeHtml(value)).join('\n\n');

        return `
        <tr>
            <td${roleClass ? ` class="role-cell role-cell-${roleClass}"` : ''}>${roleMark}${escapeHtml(e.title)}</td>
            <td class="text">${texts}${measureHtml ? `<div style="white-space:normal;${texts ? ' margin-top:6px;' : ''}">${measureHtml}</div>` : ''}</td>
            <td class="status">
                <span class="status-badge" style="background:${colors.bg}; color:${colors.text}; border:1px solid ${colors.border};">
                    ${escapeHtml(e.status)}
                </span>
            </td>
            ${includeHistory ? `<td class="history">${historyHtml}</td>` : ''}
        </tr>
    `;
    }).join('');

    // Reihenfolge wie in der App (Feld 4 vor Feld 3)
    const stammdatenRows = ['feld1', 'feld2', 'feld4', 'feld3', 'feld5', 'feld6', 'feld7', 'feld8', 'feld9', 'feld10']
        .filter(key => !hideEmptyFields || String(dataset[key] ?? '').trim() !== '')
        .map(key => `<tr><td class="label">${escapeHtml(fieldLabels[key])}</td><td>${escapeHtml(dataset[key])}</td></tr>`)
        .join('\n            ');
    // Ersteller des Ausdrucks wie ein Stammdatenfeld, immer als letzte Zeile
    const creatorRow = report.creator && creatorName
        ? `\n            <tr><td class="label">Ersteller</td><td>${escapeHtml(creatorName)}</td></tr>` : '';

    const rowsOrEmpty = rows || `<tr><td colspan="${includeHistory ? 4 : 3}" class="empty">Keine Arbeitsschritte vorhanden.</td></tr>`;

    return `
    <!DOCTYPE html>
    <html lang="de">
    <head>
    <meta charset="UTF-8">
    <title>${escapeHtml(buildReportFileName(dataset, report))}</title>
    <style>${pageBoxes ? `\n        @page {${pageBoxes} }` : ''}
        * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
        body { font-family: Arial, Helvetica, sans-serif; color: #1f2937; margin: 32px; font-size: 12px; }
        h1 { font-size: 18px; margin: 0 0 4px 0; }
        .subtitle { color: #6b7280; font-size: 11px; margin: 0 0 20px 0; }
        .stammdaten { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
        .stammdaten td { padding: 6px 10px; border: 1px solid #e5e7eb; }
        .stammdaten td.label { background: #f9fafb; font-weight: bold; width: 140px; }
        h2 { font-size: 14px; margin: 0 0 10px 0; border-bottom: 2px solid #1f2937; padding-bottom: 4px; }
        table.arbeitsschritte { width: 100%; border-collapse: collapse; }
        table.arbeitsschritte th { background: #1f2937; color: white; text-align: left; padding: 8px 10px; font-size: 11px; }
        table.arbeitsschritte td { padding: 8px 10px; border: 1px solid #e5e7eb; vertical-align: top; }
        table.arbeitsschritte td.status { font-weight: bold; white-space: nowrap; }
        .status-badge { display: inline-block; padding: 3px 10px; border-radius: 999px; font-size: 10px; font-weight: bold; text-transform: uppercase; }
        table.arbeitsschritte td.text { white-space: pre-wrap; overflow-wrap: anywhere; }
        table.arbeitsschritte td.role-cell-master { border-left: 4px solid #10b981; }
        table.arbeitsschritte td.role-cell-slave { border-left: 4px solid #f59e0b; }
        .role-dot { display: inline-block; width: 15px; height: 15px; line-height: 13px; text-align: center; border-radius: 50%; border: 1px solid; font-size: 9px; font-weight: bold; margin-right: 4px; vertical-align: 1px; }
        .role-dot.role-master { background: #d1fae5; color: #065f46; border-color: #a7f3d0; }
        .role-dot.role-slave { background: #fef3c7; color: #92400e; border-color: #fde68a; }
        td.history { font-size: 10px; color: #4b5563; min-width: 140px; }
        .history-line { margin-bottom: 3px; }
        .history-line:last-child { margin-bottom: 0; }
        table.arbeitsschritte td.empty { text-align: center; color: #9ca3af; font-style: italic; }
        table.arbeitsschritte tr:nth-child(even) { background: #f9fafb; }
        .report-header { display: flex; align-items: center; gap: 16px; margin-bottom: 20px; }
        .report-logo { width: auto; height: 44px; flex-shrink: 0; }
        .report-header-text h1 { margin: 0; }
        .report-header-text .subtitle { margin: 0; }
    </style>
    </head>
    <body>
        <div class="report-header">
            ${logoHtml}
            <div class="report-header-text">
                <h1>${escapeHtml(report.title)}</h1>
                <p class="subtitle">Erstellt am ${heute} um ${uhrzeit} Uhr · WorkFlow Manager${appVersion ? ' v' + escapeHtml(appVersion) : ''}</p>
            </div>
        </div>

        <table class="stammdaten">
            <tr><td class="label">Kennung</td><td>${escapeHtml(dataset.barcode)}</td></tr>
            ${stammdatenRows}${creatorRow}
        </table>

        <h2>Arbeitsschritte</h2>
        <table class="arbeitsschritte">
            <thead>
                <tr><th>${escapeHtml(detailNames.title)}</th><th>${escapeHtml(showBoth || (!showExtra && !showText) ? 'Details' : (showText ? detailNames.text : detailNames.extra))}</th><th>Status</th>${includeHistory ? '<th>Änderungsverlauf</th>' : ''}</tr>
            </thead>
            <tbody>
                ${rowsOrEmpty}
            </tbody>
        </table>${report.nameField && signName ? `
        <div style="display: flex; align-items: flex-end; gap: 40px; padding-top: 36px; break-inside: avoid;">
            <div style="flex: 1;"><div style="padding-bottom: 3px; font-size: 14px; font-weight: bold;">${heute}</div><div style="border-top: 1px solid #1f2937; padding-top: 3px; font-size: 9px; color: #6b7280;">Datum</div></div>
            <div style="flex: 2; min-width: 0; overflow-wrap: anywhere;"><div style="padding-bottom: 3px; font-size: 14px; font-weight: bold;">${escapeHtml(signName)}</div><div style="border-top: 1px solid #1f2937; padding-top: 3px; font-size: 9px; color: #6b7280;">${escapeHtml(report.nameFieldLabel)}</div></div>
        </div>` : signature ? `
        <div style="display: flex; gap: 40px; padding-top: 56px; break-inside: avoid;">
            <div style="flex: 1; border-top: 1px solid #1f2937; padding-top: 3px; font-size: 9px; color: #6b7280;">Datum</div>
            <div style="flex: 2; border-top: 1px solid #1f2937; padding-top: 3px; font-size: 9px; color: #6b7280;">Unterschrift</div>
        </div>` : ''}
    </body>
    </html>`;
}

// Gilt fuer Vorschau, PDF und Druck. Die Oberflaeche blendet den Knopf nur aus.
async function requirePrintAccess(settings, options) {
    const central = !!options && options.central === true;
    if (!(central ? settings.centralWriteOnly : settings.printWriteOnly)) return;
    try {
        await requireWriteAccess();
    } catch (err) {
        throw new Error('Dafür sind mindestens Schreibrechte nötig.');
    }
}

// Lädt Datensatz, Status-Farben, Änderungsverlauf und Logo und baut daraus das
// fertige Report-HTML - wird sowohl für den PDF-Export als auch fürs Drucken genutzt.
async function prepareReportHtml(barcode, appVersion, appAuthor, options) {
    let settings = loadReportSettings();
    await requirePrintAccess(settings, options);
    if (options && options.central === true) {
        ({ settings, options } = resolveCentralReport(settings, options, loggedInCanWrite || adminSessionUnlocked));
    } else {
        // Protokoll-Filter, Unterschrift und Name gibt es allein beim zentralen Ausdruck
        options = { ...options, protocol: false, signature: false, signName: '' };
    }
    const { includeHistory, roles, protocol } = normalizeReportOptions(options);
    const dataset = await dbFunctions.getDataset(db, barcode);
    if (!dataset) {
        throw new Error('Datensatz wurde nicht gefunden.');
    }
    dataset.eintraege = filterEntriesByRole(dataset.eintraege, roles, protocol);

    // Status-Farben aus der (geteilten) status_options-Tabelle laden, damit die
    // Farben im Ausdruck exakt den Farben in der App entsprechen.
    const statusOptions = await dbFunctions.getStatusOptions(db);
    const statusColorMap = {};
    statusOptions.forEach(s => {
        statusColorMap[s.name] = resolveStatusColorHex(s.color);
    });

    // Anzeigenamen der Stammdaten-Felder laden (koennen im Admin Bereich pro
    // Feld umbenannt werden, siehe Kapitel 9.9 im Handbuch) - im Ausdruck sollen
    // dieselben (ggf. umbenannten) Bezeichnungen wie in der App erscheinen.
    const fieldLabels = await loadStammdatenFieldLabels();
    const detailFields = await loadDetailFields();

    // Änderungsverlauf (Zeitpunkt + Nutzer) je Arbeitsschritt laden
    if (includeHistory) {
        for (const entry of (dataset.eintraege || [])) {
            entry.history = await dbFunctions.getStatusHistory(db, entry.id);
        }
    }

    // Logo als Base64 einlesen (falls vorhanden) - eine data:-URL kann keine
    // relativen Dateipfade auflösen, daher muss das Bild eingebettet werden.
    let logoBase64 = null;
    try {
        const logoPath = path.join(__dirname, 'logo.png');
        if (fs.existsSync(logoPath)) {
            logoBase64 = fs.readFileSync(logoPath).toString('base64');
        }
    } catch (err) {
        console.error('[Report] Logo konnte nicht geladen werden:', err);
    }

    return {
        html: buildReportHtml(dataset, statusColorMap, logoBase64, appVersion, appAuthor, fieldLabels, options, settings, loggedInUsername, detailFields),
        fileName: buildReportFileName(dataset, settings)
    };
}

// WICHTIG: Das Offscreen-Fenster in jedem Fall wieder abbauen. Schlaegt loadURL
// oder printToPDF fehl (z.B. Netzlaufwerk waehrend des Exports weg), blieb es
// frueher unsichtbar bestehen - es belegte weiter Speicher und verhinderte, dass
// 'window-all-closed' jemals feuert.
async function renderReportPdf(html) {
    let pdfWindow = null;
    try {
        pdfWindow = new BrowserWindow({
            show: false,
            webPreferences: { offscreen: true }
        });

        await pdfWindow.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(html));
        return await pdfWindow.webContents.printToPDF({
            printBackground: true,
            pageSize: 'A4',
            margins: { marginType: 'default' }
        });
    } finally {
        if (pdfWindow && !pdfWindow.isDestroyed()) pdfWindow.destroy();
    }
}

// Vorschau aus dem Optionsfenster (der Windows-Druckdialog hat keine eigene)
ipcMain.handle('export:preview', async (event, { barcode, appVersion, appAuthor, options } = {}) => {
    try {
        const { html } = await prepareReportHtml(barcode, appVersion, appAuthor, options);
        return { success: true, data: await renderReportPdf(html) };
    } catch (err) {
        console.error('[Vorschau-Fehler]', err);
        return { success: false, error: 'Vorschau fehlgeschlagen: ' + err.message };
    }
});

ipcMain.handle('export:pdf', async (event, { barcode, appVersion, appAuthor, options }) => {
    try {
        const { html, fileName } = await prepareReportHtml(barcode, appVersion, appAuthor, options);

        const saveResult = await dialog.showSaveDialog({
            title: 'PDF speichern',
            defaultPath: `${fileName}.pdf`,
            filters: [{ name: 'PDF-Datei', extensions: ['pdf'] }]
        });

        if (saveResult.canceled || !saveResult.filePath) {
            return { success: false, canceled: true };
        }

        fs.writeFileSync(saveResult.filePath, await renderReportPdf(html));
        return { success: true, path: saveResult.filePath };
    } catch (err) {
        console.error('[PDF-Export-Fehler]', err);
        return { success: false, error: 'PDF-Export fehlgeschlagen: ' + err.message };
    }
});

ipcMain.handle('export:print', async (event, { barcode, appVersion, appAuthor, options }) => {
    let printWindow = null;
    try {
        const { html } = await prepareReportHtml(barcode, appVersion, appAuthor, options);

        printWindow = new BrowserWindow({ show: false });
        await printWindow.loadURL('data:text/html;charset=UTF-8,' + encodeURIComponent(html));

        const printResult = await new Promise((resolve) => {
            printWindow.webContents.print({ silent: false, printBackground: true }, (success, failureReason) => {
                resolve({ success, failureReason });
            });
        });

        printWindow.destroy();
        printWindow = null;

        // "cancelled" bedeutet nur, dass der Nutzer den Druckdialog abgebrochen hat - kein echter Fehler
        if (!printResult.success) {
            if (printResult.failureReason === 'cancelled') {
                return { success: false, canceled: true };
            }
            return { success: false, error: 'Drucken fehlgeschlagen: ' + printResult.failureReason };
        }

        return { success: true };
    } catch (err) {
        if (printWindow) printWindow.destroy();
        console.error('[Druck-Fehler]', err);
        return { success: false, error: 'Drucken fehlgeschlagen: ' + err.message };
    }
});

// ==========================================
// AUTO-UPDATE (über den gemeinsamen Datenordner, kein Installer nötig)
// ==========================================
// Im Datenordner (derselbe, in dem auch die Datenbank liegt) gibt es einen
// Unterordner "update/". Es gibt zwei Arten von Updates:
//
//  - KLEIN ("asar"): nur die app.asar (die Datei, in der electron-builder den
//    kompletten App-Code bündelt - main.js, db.js, workflow-manager.html, etc.)
//    wird ersetzt. Schnell, der Normalfall.
//  - GROSS ("runtime"): der komplette Programmordner (Electron, Chromium,
//    native Module) wird über ein Zip aus dem Update-Ordner ersetzt.
//
// Welche Art gilt, steht im "manifest.json" (Format und Regeln: update-shared.js,
// erzeugt von publish-update.js): Version, Änderungstext, der "Runtime-
// Schlüssel" und je Datei Größe + SHA-256. Passt der Schlüssel des Manifests zu
// dieser Installation, genügt die neue app.asar - sonst wird das Runtime-Paket
// installiert. Dateien mit falscher Größe/Prüfsumme (z.B. weil sie noch
// kopiert werden) werden nie installiert.
//
// Kompatibilität: Ohne manifest.json gilt der alte Mechanismus (version.txt +
// app.asar, nur klein). Mit manifest.json werden version.txt/app.asar von dieser
// Version ignoriert - sie sind nur noch für ältere Clients (bis 3.31.x) da.
//
// WICHTIG: Electron "patcht" das normale fs-Modul so, dass jeder Pfad,
// der "app.asar" enthält, automatisch als Datei INNERHALB eines Archivs
// interpretiert wird (nützlich zum transparenten Lesen aus .asar-Archiven,
// aber hinderlich, wenn man die app.asar-Datei selbst wie eine normale Datei
// behandeln will - kopieren, Existenz prüfen, Ordner mit einer app.asar
// löschen). "original-fs" ist Electrons unveränderte, "echte" fs-Implementierung,
// die genau das nicht tut - daher hier für ALLE Zugriffe auf app.asar-Pfade
// verwendet (nicht das normale fs).
const originalFs = require('original-fs');
const updateShared = require('./update-shared');
const UPDATE_KINDS = require('./update-kinds.json'); // siehe evaluateKinds in update-shared.js
const { createGithubSource } = require('./update-github');
const { extractZip } = require('./update-unzip');
const UPDATE_PUBLIC_KEY = require('./update-public-key');

const UPDATE_STAGE_DIR_NAME = '_wfm_update_new';
const UPDATE_OLD_DIR_NAME = '_wfm_update_old';
// Merkzettel fuer den naechsten Start: welche Version gerade eingesetzt wird und
// (nur bei Misserfolg, vom Batch-Skript geschrieben) warum es nicht geklappt hat.
const UPDATE_PENDING_FILE_NAME = '_wfm_update_pending.json';
const UPDATE_RESULT_FILE_NAME = '_wfm_update_result.txt';
const UPDATE_MANIFEST_MAX_BYTES = 256 * 1024;

let cachedRuntimeKey = null;
let lastLoggedUpdateProblem = '';
let updateInstallInProgress = false;

// ---------- Update-Quelle: Ordner (Netzlaufwerk) oder GitHub ----------
// GitHub-Modus: beim Start und danach stuendlich wird das signierte Manifest vom
// neuesten Release geholt und im Speicher gehalten. update:checkStatus (vom
// Renderer jede Minute aufgerufen) liest nur diesen Stand - kein Netzzugriff
// pro Minute. Eine Pflichtsperre ueber die Datenbank (min_app_version) greift
// dadurch trotzdem binnen einer Minute (siehe checkGithubStatus).
const GITHUB_UPDATE_CHECK_INTERVAL_MS = 60 * 60 * 1000;
const GITHUB_FIRST_CHECK_WAIT_MS = 10 * 1000;
const UPDATE_SOURCE_REREAD_MS = 5 * 60 * 1000;

const githubUpdate = {
    manifest: null,     // zuletzt erfolgreich geladenes UND signaturgeprueftes Manifest
    minManifest: null,  // Manifest der Mindestversion (nur wenn noetig, siehe loadMinVersionManifest)
    error: '',          // Meldung des letzten Fehlversuchs ('' = ok)
    attempted: false,
    promise: null
};
let lastUpdateSourceRead = 0;
let cachedUpdateSource = userRights.DEFAULT_UPDATE_SOURCE;

let githubSourceInstance = null;
function getGithubSource() {
    if (!githubSourceInstance) {
        githubSourceInstance = createGithubSource({
            // net.fetch nutzt den System-Proxy (Firmennetz), global fetch nicht.
            fetchFn: (url, options) => net.fetch(url, options),
            publicKey: UPDATE_PUBLIC_KEY,
            fsImpl: originalFs,
            repositoryUrl: process.env.WFM_UPDATE_GITHUB_URL || undefined
        });
    }
    return githubSourceInstance;
}

// 'folder' oder 'github'. Die Einstellung steht zentral in der verschluesselten
// Datenbank (siehe userRights.js, ein Eintrag in config.json zaehlt nicht); damit
// laufende Instanzen eine Umstellung bemerken, wird sie alle paar Minuten neu gelesen.
function getUpdateSource() {
    const now = Date.now();
    if (now - lastUpdateSourceRead > UPDATE_SOURCE_REREAD_MS) {
        try {
            if (db) {
                cachedUpdateSource = userRights.getUpdateSource(db);
                lastUpdateSourceRead = now;
            }
        } catch (err) { /* letzten bekannten Stand behalten, beim naechsten Mal erneut lesen */ }
    }
    return cachedUpdateSource;
}

function refreshGithubManifest() {
    if (githubUpdate.promise) return githubUpdate.promise;
    githubUpdate.promise = (async () => {
        try {
            const { manifest } = await getGithubSource().fetchLatestManifest();
            githubUpdate.manifest = manifest;
            githubUpdate.error = '';
            await syncMinVersion(manifest);
            await loadMinVersionManifest();
        } catch (err) {
            githubUpdate.error = err && err.message ? err.message : String(err);
            if (githubUpdate.error !== lastLoggedUpdateProblem) {
                console.warn('[Update/GitHub] ' + githubUpdate.error);
                lastLoggedUpdateProblem = githubUpdate.error;
            }
        } finally {
            githubUpdate.attempted = true;
            githubUpdate.promise = null;
        }
        return githubUpdate.manifest;
    })();
    return githubUpdate.promise;
}

// GitHub-Modus: Steckt in DIESER App ein Pflichtupdate oder ein von einem Admin
// freigegebenes Update, traegt sie dessen Version als Mindestversion in die
// Datenbank ein (ohne Freigabe waere sie gar nicht gestartet, siehe
// confirmStartupApproval). Aeltere Apps sehen das beim naechsten Pruefen und
// sperren sich (siehe checkGithubStatus). Der Wert steigt nur, nie sinkt er.
async function syncMinVersion(manifest) {
    const version = updateShared.minVersionFor(manifest, app.getVersion());
    if (!usersDb || !version) return;
    try {
        if (await dbFunctions.raiseMinAppVersion(usersDb, version)) {
            console.log('[Update] Mindestversion auf ' + version + ' angehoben.');
        }
    } catch (err) {
        console.warn('[Update] Mindestversion konnte nicht eingetragen werden:', err.message);
    }
}

// Version, die diese App haben MUSS, solange die neueste noch auf eine Freigabe wartet:
// die Mindestversion aus der Datenbank - oder ein neueres Pflichtupdate, das hinter der
// Freigabe steckt und hier noch auf keinem PC gestartet wurde.
function readRequiredVersion() {
    const minVersion = readMinAppVersion();
    const manifest = githubUpdate.manifest;
    const { plan } = manifest ? evaluateGithubManifest(manifest) : {};
    if (!plan || !plan.approval) return minVersion;
    const mandatory = updateShared.highestMandatory(manifest);
    return mandatory && updateShared.compareVersions(mandatory, minVersion || '0.0.0') === 1 ? mandatory : minVersion;
}

// Diese App liegt unter der verlangten Version, die neueste Version wartet aber noch
// auf die Freigabe: Dann wird genau die verlangte Version angeboten.
async function loadMinVersionManifest() {
    const minVersion = readRequiredVersion();
    if (!updateShared.isBelowMinVersion(app.getVersion(), minVersion)) return;
    const { plan } = evaluateGithubManifest(githubUpdate.manifest);
    if (!plan || !plan.approval || updateShared.compareVersions(minVersion, plan.approval) !== -1) return;
    if (githubUpdate.minManifest && githubUpdate.minManifest.version === minVersion) return;
    githubUpdate.minManifest = (await getGithubSource().fetchManifestOf(minVersion)).manifest;
}

// Entscheidung der Admins zur Freigabe dieser Version: state = 'open', 'approved' oder 'skipped'.
function getDecisionFor(version, handle = usersDb) {
    const d = handle ? dbFunctions.getUpdateDecision(handle) : null;
    if (!d || updateShared.compareVersions(d.version, version) === -1) return { version, state: 'open', by: '', at: null };
    return { version, state: d.decision, by: d.by, at: d.at };
}

// Freigeben und Ueberspringen: aktives Admin Level oder ein Konto mit Adminlevel,
// auch wenn das Admin Level in der Kopfzeile gerade ausgeschaltet ist.
async function requireUpdateAdmin() {
    if (adminSessionUnlocked) return requireAdminSession();
    if (!await refreshLoggedInAdminAccountStatus()) throw createUserError('Dieses Update kann nur ein Admin freigeben.');
}

function refreshGithubIfEnabled() {
    if (!app.isPackaged || getUpdateSource() !== 'github') return;
    refreshGithubManifest();
}

function readMinAppVersion() {
    try {
        return usersDb ? dbFunctions.getMinAppVersion(usersDb) : null;
    } catch (err) {
        return null;
    }
}

// Alles, was NICHT in der app.asar steckt: Electron-Version, SQLCipher-Modul und
// die manuelle "runtimeRevision" aus package.json (siehe update-shared.js).
function getRunningRuntimeKey() {
    if (cachedRuntimeKey) return cachedRuntimeKey;
    let sqlite = 'unknown';
    try {
        const modulePackage = path.join(__dirname, 'node_modules', 'better-sqlite3-multiple-ciphers', 'package.json');
        sqlite = JSON.parse(fs.readFileSync(modulePackage, 'utf-8')).version;
    } catch (err) {
        console.warn('[Update] Version des SQLCipher-Moduls nicht lesbar:', err.message);
    }
    cachedRuntimeKey = updateShared.makeRuntimeKey({
        electron: process.versions.electron,
        sqlite,
        revision: require('./package.json').runtimeRevision
    });
    return cachedRuntimeKey;
}

function getUpdatePaths() {
    if (!dataDir) return null;
    const updateDir = path.join(dataDir, 'update');
    return {
        updateDir,
        manifestFile: path.join(updateDir, 'manifest.json'),
        // Alter Mechanismus (bis 3.31.x), bleibt für ältere Clients und als Fallback.
        versionFile: path.join(updateDir, 'version.txt'),
        asarFile: path.join(updateDir, 'app.asar'),
        // Optional: kurze Beschreibung, was sich im Update geaendert hat. Fehlt
        // sie, zeigt das Update-Fenster einfach keinen Änderungstext an.
        changelogFile: path.join(updateDir, 'changelog.txt')
    };
}

function readLegacyPlan(paths) {
    if (!fs.existsSync(paths.versionFile) || !originalFs.existsSync(paths.asarFile)) {
        return { plan: null, reason: 'Im Update-Ordner liegt weder ein manifest.json noch eine version.txt mit app.asar.' };
    }
    const version = fs.readFileSync(paths.versionFile, 'utf-8').trim();
    const comparison = updateShared.compareVersions(version, app.getVersion());
    if (comparison === null) {
        return { plan: null, reason: `Ungültige Versionsangabe (Update: "${version}", installiert: "${app.getVersion()}").`, problem: true };
    }
    if (comparison <= 0) {
        return { plan: null, reason: `Das bereitgestellte Update (${version}) ist nicht neuer als die installierte Version (${app.getVersion()}).` };
    }

    // changelog.txt ist optional und rein informativ - ein Lesefehler darf die
    // eigentliche Update-Erkennung nicht verhindern.
    let changelog = '';
    try {
        if (fs.existsSync(paths.changelogFile)) {
            changelog = fs.readFileSync(paths.changelogFile, 'utf-8').trim().slice(0, updateShared.CHANGELOG_MAX_CHARS);
        }
    } catch (err) {
        console.error('[changelog.txt konnte nicht gelesen werden]', err);
    }

    return {
        plan: { kind: 'asar', source: 'legacy', version, file: 'app.asar', size: null, sha256: null, filePath: paths.asarFile, changelog }
    };
}

function readManifestPlan(paths) {
    const stat = fs.statSync(paths.manifestFile);
    if (stat.size <= 0 || stat.size > UPDATE_MANIFEST_MAX_BYTES) {
        return { plan: null, reason: 'manifest.json hat eine ungültige Größe.', problem: true };
    }
    let manifest;
    try {
        manifest = JSON.parse(fs.readFileSync(paths.manifestFile, 'utf-8'));
    } catch (err) {
        // Wird das Manifest gerade erst kopiert, ist es kurz unvollständig - kein Dauerproblem.
        return { plan: null, reason: 'manifest.json ist nicht lesbar (wird evtl. gerade noch kopiert): ' + err.message };
    }
    const result = updateShared.evaluateManifest(manifest, {
        runningKey: getRunningRuntimeKey(),
        installedVersion: app.getVersion(),
        getFileSize: name => {
            try { return originalFs.statSync(path.join(paths.updateDir, name)).size; } catch (err) { return null; }
        }
    });
    if (result.plan) result.plan.filePath = path.join(paths.updateDir, result.plan.file);
    return result;
}

// Ermittelt, was diese Installation aktuell installieren kann.
// Rückgabe: { plan } oder { plan: null, reason, problem? } (siehe update-shared.js).
function readUpdatePlan() {
    if (getUpdateSource() === 'github') return readGithubPlan();
    const paths = getUpdatePaths();
    if (!paths) return { plan: null, reason: 'Es ist kein Datenordner gesetzt.' };
    try {
        return fs.existsSync(paths.manifestFile) ? readManifestPlan(paths) : readLegacyPlan(paths);
    } catch (err) {
        return { plan: null, reason: 'Der Update-Ordner ist nicht sicher lesbar: ' + err.message, problem: true };
    }
}

function readGithubPlan() {
    if (!githubUpdate.manifest) {
        return { plan: null, reason: githubUpdate.error || 'Die GitHub-Prüfung ist noch nicht abgeschlossen.', problem: !!githubUpdate.error };
    }
    const latest = evaluateGithubManifest(githubUpdate.manifest);
    if (!latest.plan || !latest.plan.approval) return latest;

    const minVersion = readRequiredVersion();
    if (!updateShared.isBelowMinVersion(app.getVersion(), minVersion)) return latest; // wartet auf die Freigabe
    // Freigegeben und auf einem PC schon gestartet: ab jetzt Pflicht fuer alle.
    if (updateShared.compareVersions(minVersion, latest.plan.approval) !== -1) {
        latest.plan.approval = null;
        return latest;
    }
    if (!githubUpdate.minManifest || githubUpdate.minManifest.version !== minVersion) {
        return { plan: null, reason: githubUpdate.error || `Version ${minVersion} wurde noch nicht geladen.` };
    }
    const result = evaluateGithubManifest(githubUpdate.minManifest);
    if (result.plan) result.plan.approval = null;
    return result;
}

function evaluateGithubManifest(manifest) {
    return updateShared.evaluateManifest(manifest, {
        runningKey: getRunningRuntimeKey(),
        installedVersion: app.getVersion(),
        remoteFiles: true,
        getFileSize: () => null
    });
}

// Datum + Update-Notes der INSTALLIERTEN Version fuers "Über"-Fenster
// (build-info.json entsteht beim Build, siehe write-build-info.js). Fehlt sie
// (z.B. im Entwicklungsmodus), zeigt das Fenster diese Zeilen einfach nicht.
ipcMain.handle('app:getReleaseInfo', () => {
    try {
        const info = JSON.parse(fs.readFileSync(path.join(__dirname, 'build-info.json'), 'utf-8'));
        return { builtAt: info.builtAt || null, notes: String(info.notes || '') };
    } catch (err) {
        return { builtAt: null, notes: '' };
    }
});

// Text fuers Fenster "Lizenzen" (aus dem "Über"-Fenster): zuerst die eigene
// Lizenz (LICENSE, MIT), darunter die Hinweise zu Komponenten Dritter.
// Beide Dateien liegen mit in der app.asar (siehe build.files), fs liest
// daraus direkt. Fehlt eine Datei, wird sie ausgelassen; fehlen beide,
// zeigt das Fenster einen Hinweis.
// Fenster "Über": Links zum oeffentlichen Quellcode und zum Handbuch (dort immer
// der neueste Stand). Bewusst FESTE Adressen im Main-Prozess - der Renderer kann so keine beliebigen Adressen
// oder Programme oeffnen lassen. Geoeffnet wird im Standardbrowser.
const SOURCE_REPOSITORY_URL = 'https://github.com/Solidgamer90/WorkFlow_Manager';
const MANUAL_URL = SOURCE_REPOSITORY_URL + '/blob/main/Benutzerhandbuch.pdf';
async function openFixedPage(url) {
    try {
        await shell.openExternal(url);
        return { success: true };
    } catch (err) {
        return { success: false, error: 'Die Seite konnte nicht geöffnet werden.' };
    }
}
ipcMain.handle('app:openSourceRepository', () => openFixedPage(SOURCE_REPOSITORY_URL));
ipcMain.handle('app:openManual', () => openFixedPage(MANUAL_URL));

ipcMain.handle('app:getThirdPartyNotices', () => {
    const readText = (name) => {
        try {
            return fs.readFileSync(path.join(__dirname, name), 'utf-8').trim();
        } catch (err) {
            return '';
        }
    };
    const separator = '\n\n' + '='.repeat(80) + '\n\n';
    return [readText('LICENSE'), readText('THIRD-PARTY-NOTICES.txt')].filter(Boolean).join(separator);
});

// GitHub-Modus: Stand aus dem Speicher (siehe refreshGithubManifest) plus
// Mindestversion aus der Datenbank. Ist die eigene Version kleiner als die
// Mindestversion, ist das Update zwingend - auch wenn GitHub gerade nicht
// erreichbar ist (dann meldet das Fenster, was fehlt).
async function checkGithubStatus() {
    // Beim allerersten Aufruf nach dem Start kurz auf die Erstpruefung warten,
    // damit ein Pflichtupdate sofort beim Start erkannt wird.
    if (!githubUpdate.attempted) {
        await Promise.race([refreshGithubManifest(), delayMs(GITHUB_FIRST_CHECK_WAIT_MS)]);
    }

    const minVersion = readRequiredVersion();
    const forced = updateShared.isBelowMinVersion(app.getVersion(), minVersion);
    let { plan, reason, problem } = readGithubPlan();
    // Gesperrt, aber das gemerkte Manifest (bis zu eine Stunde alt) kennt das
    // Pflichtupdate noch nicht: sofort neu holen statt "nicht abrufbar" zu melden.
    if (forced && (!plan || updateShared.isBelowMinVersion(plan.version, minVersion))) {
        await Promise.race([refreshGithubManifest(), delayMs(GITHUB_FIRST_CHECK_WAIT_MS)]);
        ({ plan, reason, problem } = readGithubPlan());
    }

    if (!plan && !forced) {
        if (problem && reason !== lastLoggedUpdateProblem) {
            console.warn('[Update/GitHub] ' + reason);
            lastLoggedUpdateProblem = reason;
        }
        return { available: false };
    }
    if (plan) lastLoggedUpdateProblem = '';

    // Wartet auf die Freigabe: Davon erfahren nur Admins.
    let approval = null;
    if (plan && plan.approval) {
        if (!adminSessionUnlocked && !loggedInIsAdminAccount) return { available: false };
        try {
            approval = getDecisionFor(plan.approval);
        } catch (err) {
            return { available: false }; // Datenbank gerade nicht lesbar - die naechste Pruefung holt es nach
        }
    }

    return {
        available: true,
        approval,
        source: 'github',
        kind: plan ? plan.kind : 'asar',
        newVersion: plan ? plan.version : minVersion,
        currentVersion: app.getVersion(),
        changelog: plan ? plan.changelog : '',
        mandatory: forced
            ? { blocking: true, deadline: null }
            : updateShared.evaluateMandatory(plan.mandatory, APP_STARTED_AT, Date.now()),
        forced,
        // Pflicht, aber das Paket ist gerade nicht abrufbar (GitHub nicht erreichbar).
        unavailableReason: plan ? '' : (githubUpdate.error || reason || '')
    };
}

// Meldung zum letzten, gescheiterten Austausch ('' = keiner). Wird einmal pro
// Programmstart ermittelt und vom Renderer im Update-Fenster angezeigt.
let lastUpdateFailure = null;
ipcMain.handle('update:getLastFailure', () => {
    if (!app.isPackaged) return '';
    if (lastUpdateFailure === null) lastUpdateFailure = readLastUpdateFailure();
    return lastUpdateFailure;
});

ipcMain.handle('update:checkStatus', async () => {
    // Auto-Update ergibt nur im gepackten Zustand Sinn (im Entwicklungsmodus
    // gibt es kein app.asar, aus dem/in das kopiert werden könnte).
    if (!app.isPackaged) {
        return { available: false };
    }
    if (getUpdateSource() === 'github') return checkGithubStatus();

    const { plan, reason, problem } = readUpdatePlan();
    if (!plan) {
        // Ein dauerhaft fehlerhaftes Manifest würde sonst jede Minute dieselbe Zeile loggen.
        if (problem && reason !== lastLoggedUpdateProblem) {
            console.warn('[Update] ' + reason);
            lastLoggedUpdateProblem = reason;
        }
        return { available: false };
    }
    lastLoggedUpdateProblem = '';

    // Pflichtupdate: Die Frist (Tage) gilt NUR fuer Instanzen, die schon VOR der
    // Veroeffentlichung liefen. Wer die App nach der Veroeffentlichung neu startet,
    // muss sofort aktualisieren. Die Entscheidung faellt hier im Main-Prozess.
    const mandatory = updateShared.evaluateMandatory(plan.mandatory, APP_STARTED_AT, Date.now());
    return {
        available: true,
        kind: plan.kind,
        newVersion: plan.version,
        currentVersion: app.getVersion(),
        changelog: plan.changelog,
        mandatory
    };
});

// Kopiert eine Update-Datei vom (evtl. instabilen) Netzlaufwerk lokal - mit
// mehreren Versuchen UND einer Erfolgsprüfung über Dateigröße + SHA-256. Ein
// reiner Größenvergleich erkennt nicht jede stille Datenveränderung bei einer
// instabilen Netzwerkübertragung.
//
// expected = { size, sha256 } aus dem manifest.json: Die Kopie wird gegen die
// VOM PUBLISHER berechnete Prüfsumme geprüft (erkennt auch eine unvollständig
// in den Update-Ordner kopierte Datei). Ohne expected (alter Mechanismus) wird
// die Kopie gegen die Quelle geprüft.
//
// Asynchron, damit die Oberfläche bei einem grossen Runtime-Paket nicht einfriert.
const UPDATE_COPY_RETRY_ATTEMPTS = 4;
const UPDATE_COPY_RETRY_DELAY_MS = 1000;

const delayMs = ms => new Promise(resolve => setTimeout(resolve, ms));

function sha256File(filePath) {
    return new Promise((resolve, reject) => {
        const hash = crypto.createHash('sha256');
        const stream = originalFs.createReadStream(filePath);
        stream.on('error', reject);
        stream.on('data', chunk => hash.update(chunk));
        stream.on('end', () => resolve(hash.digest('hex')));
    });
}

async function copyUpdateFileWithRetry(sourcePath, destPath, expected) {
    let lastError = null;

    for (let attempt = 1; attempt <= UPDATE_COPY_RETRY_ATTEMPTS; attempt++) {
        try {
            const sourceSize = originalFs.statSync(sourcePath).size;
            if (sourceSize <= 0) throw new Error('Die Update-Datei ist leer.');
            if (expected && expected.size !== sourceSize) {
                throw new Error(`Die Update-Datei hat ${sourceSize} statt ${expected.size} Bytes (wird evtl. gerade noch in den Update-Ordner kopiert).`);
            }
            const wantedHash = expected ? expected.sha256 : await sha256File(sourcePath);

            await originalFs.promises.copyFile(sourcePath, destPath);

            const destSize = originalFs.statSync(destPath).size;
            const destHash = await sha256File(destPath);

            if (destSize === sourceSize && destHash === wantedHash) {
                return { success: true, sha256: destHash };
            }

            lastError = new Error(
                `Kopierte Datei konnte nicht verifiziert werden (erwartet: ${sourceSize} Bytes/${wantedHash}, Kopie: ${destSize} Bytes/${destHash}).`
            );
        } catch (err) {
            lastError = err;
        }

        console.warn(`[Update] Kopieren fehlgeschlagen (Versuch ${attempt}/${UPDATE_COPY_RETRY_ATTEMPTS}): ${lastError.message}`);

        // Angefangene/fehlerhafte Kopie aufraeumen, bevor der naechste Versuch startet.
        try {
            if (originalFs.existsSync(destPath)) originalFs.unlinkSync(destPath);
        } catch (cleanupErr) { /* ignorieren - wird beim naechsten Versuch ueberschrieben */ }

        if (attempt < UPDATE_COPY_RETRY_ATTEMPTS) await delayMs(UPDATE_COPY_RETRY_DELAY_MS);
    }

    return { success: false, error: lastError ? lastError.message : 'Unbekannter Fehler beim Kopieren.' };
}

function removeQuietly(targetPath) {
    try {
        originalFs.rmSync(targetPath, { recursive: true, force: true });
    } catch (err) { /* best effort - Reste werden beim naechsten Update bereinigt */ }
}

// Zur Fehlersuche: zeigen, was tatsächlich im update-Ordner liegt, statt nur
// "nicht gefunden" zu melden.
function describeUpdateDir(paths) {
    if (!paths) return '(kein Datenordner gesetzt)';
    try {
        if (!fs.existsSync(paths.updateDir)) return `Der Ordner ${paths.updateDir} existiert nicht.`;
        const files = fs.readdirSync(paths.updateDir);
        return `Tatsächlich vorhanden in ${paths.updateDir}: ${files.length > 0 ? files.join(', ') : '(Ordner ist leer)'}`;
    } catch (err) {
        return `Der Ordner ${paths.updateDir} ist nicht lesbar: ${err.message}`;
    }
}

// Zwischen Versionspruefung und Kopiervorgang kann ein Administrator gerade
// einen NEUEREN Stand veroeffentlichen. Deshalb nach der (langen) Vorbereitung
// nochmals pruefen, dass weiterhin dasselbe Update bereitliegt. Andernfalls
// wuerden wir im schlechtesten Fall eine Datei aus V2 mit der Nummer V1 installieren.
function planStillCurrent(plan) {
    const again = readUpdatePlan();
    return !!again.plan && updateShared.planSignature(again.plan) === updateShared.planSignature(plan);
}

const CHANGED_DURING_PREPARATION_ERROR = 'Das Update wurde während der Vorbereitung verändert oder ist noch nicht vollständig veröffentlicht. Bitte die Update-Prüfung erneut starten.';

// Gemeinsamer Start des losgeloesten Batch-Skripts, das den Austausch NACH dem
// Beenden der App uebernimmt. Pfade kommen ueber Umgebungsvariablen (siehe unten).
function launchSwapBatch(batchContent, env, version) {
    const pendingFile = path.join(getAppInstallDir(), UPDATE_PENDING_FILE_NAME);
    const resultFile = path.join(getAppInstallDir(), UPDATE_RESULT_FILE_NAME);
    removeQuietly(resultFile);
    try {
        fs.writeFileSync(pendingFile, JSON.stringify({ version, startedAt: Date.now() }), 'utf-8');
    } catch (err) {
        console.warn('[Update] Merkzettel nicht schreibbar:', err.message); // nur die Fehlermeldung entfaellt
    }
    const batchPath = path.join(os.tmpdir(), `workflow-manager-update-${process.pid}-${Date.now()}.bat`);
    fs.writeFileSync(batchPath, batchContent, 'ascii');
    try {
        require('child_process').spawn('cmd.exe', ['/c', batchPath], {
            detached: true,
            stdio: 'ignore',
            windowsHide: true,
            // Nicht im Programmordner starten, der gleich umbenannt wird.
            cwd: os.tmpdir(),
            env: { ...process.env, WFM_UPDATE_RESULT: resultFile, ...env }
        }).unref();
    } catch (err) {
        // Der Austausch findet nicht statt - ohne Merkzettel meldet ihn der naechste Start nicht nochmal.
        removeQuietly(pendingFile);
        removeQuietly(batchPath);
        throw new Error(`cmd.exe konnte nicht gestartet werden (${err.message}).`);
    }
}

// Beim Start: Hat der letzte Austausch nicht geklappt? Liefert die Meldung fuers
// Update-Fenster oder ''. Laeuft der Austausch evtl. noch (App von Hand gestartet),
// bleibt der Merkzettel fuer den naechsten Start liegen.
const UPDATE_SWAP_MAX_MS = 90 * 1000;

function readLastUpdateFailure() {
    const pendingFile = path.join(getAppInstallDir(), UPDATE_PENDING_FILE_NAME);
    const resultFile = path.join(getAppInstallDir(), UPDATE_RESULT_FILE_NAME);
    try {
        if (!fs.existsSync(pendingFile)) return '';
        const pending = JSON.parse(fs.readFileSync(pendingFile, 'utf-8'));
        const code = fs.existsSync(resultFile) ? fs.readFileSync(resultFile, 'utf-8').trim() : '';
        const failed = updateShared.isBelowMinVersion(app.getVersion(), pending.version);
        if (failed && !code && Date.now() - pending.startedAt < UPDATE_SWAP_MAX_MS) return '';
        removeQuietly(pendingFile);
        removeQuietly(resultFile);
        if (!failed) return '';
        const message = updateShared.describeUpdateFailure(pending.version, code);
        console.warn('[Update] ' + message);
        return message;
    } catch (err) {
        removeQuietly(pendingFile);
        return '';
    }
}

// Sucht weitere Prozesse DIESER Installation (gleicher EXE-Pfad), bevor etwas
// geladen wird - sie wuerden die app.asar sperren und den Austausch scheitern
// lassen. Laesst sich das nicht pruefen (z.B. PowerShell gesperrt), geht es ohne
// Pruefung weiter; scheitert der Austausch dann, meldet es der naechste Start.
function findOtherRunningInstances() {
    const script = "Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,ExecutablePath,CommandLine"
        + " | Where-Object { $_.ExecutablePath -eq $env:WFM_EXE_PATH }"
        + " | ForEach-Object { $t = 'main'; if ($_.CommandLine -like '*--type=*') { $t = 'child' };"
        + " '{0};{1};{2}' -f $_.ProcessId, $_.ParentProcessId, $t }";
    const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    return new Promise(resolve => {
        // Manche Startfehler (z.B. "spawn UNKNOWN") wirft execFile sofort, statt sie
        // dem Callback zu melden - die faengt der catch unten ab.
        require('child_process').execFile(powershell, ['-NoProfile', '-NonInteractive', '-Command', script], {
            windowsHide: true,
            timeout: 15 * 1000,
            env: { ...process.env, WFM_EXE_PATH: process.execPath }
        }, (err, stdout) => {
            if (err) {
                console.warn('[Update] Laufende Programme konnten nicht geprüft werden:', err.message);
                resolve(null);
                return;
            }
            resolve(updateShared.findOtherInstances(stdout, process.pid, app.getAppMetrics().map(metric => metric.pid)));
        });
    }).catch(err => {
        console.warn('[Update] Laufende Programme konnten nicht geprüft werden:', err.message);
        return null;
    });
}

async function installAsarUpdate(plan) {
    const resourcesPath = process.resourcesPath;
    const currentAsarPath = path.join(resourcesPath, 'app.asar');
    const stagedAsarPath = path.join(resourcesPath, 'app.asar.update');
    const backupAsarPath = path.join(resourcesPath, 'app.asar.bak');
    const exePath = process.execPath;

    // Neue app.asar erstmal NEBEN die aktuell laufende kopieren (die läuft ja
    // noch und kann nicht direkt überschrieben werden, solange die App offen
    // ist) - mit Wiederholungsversuchen und SHA-256-Prüfung (siehe oben).
    const copyResult = await copyUpdateFileWithRetry(
        plan.filePath,
        stagedAsarPath,
        plan.sha256 ? { size: plan.size, sha256: plan.sha256 } : null
    );
    if (!copyResult.success) {
        return {
            success: false,
            error: `Update konnte nach ${UPDATE_COPY_RETRY_ATTEMPTS} Versuchen nicht vorbereitet werden: ${copyResult.error}\n\nDie aktuell installierte Version läuft unverändert weiter - es wurde nichts überschrieben.`
        };
    }

    if (!planStillCurrent(plan)) {
        removeQuietly(stagedAsarPath);
        return { success: false, error: CHANGED_DURING_PREPARATION_ERROR };
    }

    // Eine kleine Batch-Datei übernimmt den eigentlichen Austausch NACHDEM
    // sich diese App beendet hat (erst dann ist die alte app.asar nicht mehr
    // "in Benutzung" und kann ersetzt werden) und startet die App danach neu.
    //
    // WICHTIG (Absicherung gegen einen kaputten Zwischenzustand): Die alte
    // app.asar wird NICHT sofort gelöscht, sondern erst zu "app.asar.bak"
    // UMBENANNT. Erst wenn "move" der neuen Datei an ihren Platz nachweislich
    // geklappt hat ("if exist"-Prüfung), wird das Backup gelöscht. Schlägt der
    // "move"-Schritt aus irgendeinem Grund fehl, wird das Backup automatisch
    // wieder zu "app.asar" zurückbenannt - die App bleibt so in jedem Fall
    // startfähig, statt ganz ohne app.asar dazustehen.
    //
    // WICHTIG #2 (Retry statt fixem Warten): "app.quit()" beendet den Prozess
    // nicht sofort - Fenster schliessen, DB-Verbindung trennen und Electrons
    // eigenes Aufraeumen brauchen etwas Zeit (auch Virenscanner koennen sich
    // kurz in den Dateizugriff haengen). Das "ren" wird deshalb bei einer
    // Sperre bis zu 10 mal im Sekundentakt wiederholt.
    // Schlaegt es nach allen Versuchen WEITERHIN fehl, wird der Austausch sauber
    // abgebrochen und die bisherige, unangetastete Version neu gestartet - der
    // Nutzer sieht dank des Update-Buttons im Header weiterhin, dass ein Update
    // aussteht, und kann es jederzeit erneut anstossen.
    //
    // WICHTIG #3 (Pfade mit Umlauten): Die Pfade werden NICHT in die Batch-Datei
    // hineingeschrieben, sondern ueber Umgebungsvariablen uebergeben. cmd.exe
    // liest eine .bat-Datei in der OEM-Codepage, Node schreibt UTF-8 - ein
    // Umlaut im Pfad (z.B. "C:\Users\Jörg") kam sonst verstuemmelt an. Die
    // Batch-Datei enthaelt dadurch ausschliesslich ASCII-Zeichen.
    //
    // WICHTIG #4 (Warten mit "ping" statt "timeout"): "timeout" bricht sofort
    // ab ("Input redirection is not supported"), wenn stdin umgeleitet ist - wie
    // bei diesem losgeloesten Prozess. Das feste Warten und die Wiederholungs-
    // pausen waren dadurch praktisch wirkungslos (alle Versuche binnen einer
    // Sekunde, dann startete die ALTE Version neu). "ping -n N+1" wartet
    // zuverlaessig N Sekunden, unabhaengig von stdin.
    const batchContent = updateShared.buildAsarSwapBatch();

    try {
        launchSwapBatch(batchContent, {
            WFM_UPDATE_CURRENT: currentAsarPath,
            WFM_UPDATE_STAGED: stagedAsarPath,
            WFM_UPDATE_BACKUP: backupAsarPath,
            WFM_UPDATE_EXE: exePath
        }, plan.version);
    } catch (err) {
        // Staging-Datei wieder aufraeumen, da der Austausch nie stattfinden wird.
        removeQuietly(stagedAsarPath);
        return { success: false, error: 'Update konnte nicht gestartet werden: ' + err.message };
    }

    app.quit();
    return { success: true };
}

// GROSSES Update: kompletter Programmordner. Das Zip wird lokal geholt und
// geprüft, in einen Unterordner des Programmordners ENTPACKT (gleiches
// Laufwerk -> spaeter nur Umbenennen, keine Schreibrechte im Elternordner
// noetig) und nach dem Beenden der App per Batch getauscht (siehe
// buildRuntimeSwapBatch in update-shared.js, mit automatischem Rollback).
// local-settings.json und Key.txt liegen neben der EXE und bleiben unangetastet.
async function installRuntimeUpdate(plan) {
    const installDir = getAppInstallDir();
    const exeName = path.basename(process.execPath);
    const stageDir = path.join(installDir, UPDATE_STAGE_DIR_NAME);
    const oldDir = path.join(installDir, UPDATE_OLD_DIR_NAME);
    const zipPath = path.join(os.tmpdir(), `workflow-manager-runtime-${process.pid}-${Date.now()}.zip`);

    // Reste eines frueheren, abgebrochenen Updates entfernen. Die App laeuft gerade
    // (ihre EXE existiert also), ein altes Backup ist damit nicht mehr noetig.
    removeQuietly(stageDir);
    removeQuietly(oldDir);

    const cleanup = () => {
        removeQuietly(stageDir);
        removeQuietly(zipPath);
    };

    try {
        const copyResult = await copyUpdateFileWithRetry(plan.filePath, zipPath, { size: plan.size, sha256: plan.sha256 });
        if (!copyResult.success) {
            cleanup();
            return {
                success: false,
                error: `Das Programm-Update konnte nach ${UPDATE_COPY_RETRY_ATTEMPTS} Versuchen nicht heruntergeladen werden: ${copyResult.error}\n\nDie aktuell installierte Version läuft unverändert weiter - es wurde nichts überschrieben.`
            };
        }

        if (!planStillCurrent(plan)) {
            cleanup();
            return { success: false, error: CHANGED_DURING_PREPARATION_ERROR };
        }

        fs.mkdirSync(stageDir, { recursive: true });
        await extractZip(originalFs, zipPath, stageDir);
        removeQuietly(zipPath); // Platz frei geben, das Zip wird nicht mehr gebraucht

        // Plausibilitaet: ein Programmordner braucht mindestens die EXE und die app.asar.
        if (!originalFs.existsSync(path.join(stageDir, exeName)) || !originalFs.existsSync(path.join(stageDir, 'resources', 'app.asar'))) {
            throw new Error(`Das Update-Paket enthält nicht die erwarteten Programmdateien (${exeName}, resources\\app.asar).`);
        }

        const items = fs.readdirSync(stageDir).filter(name => !updateShared.PRESERVED_INSTALL_ITEMS.includes(name));
        for (const name of items) {
            if (!updateShared.isSafeItemName(name)) throw new Error(`Unerwarteter Dateiname im Update-Paket: ${name}`);
        }
        // Die EXE zuerst: sie ist am laengsten gesperrt und dient dem Skript als Sperr-Test.
        items.sort((a, b) => (a === exeName ? -1 : b === exeName ? 1 : a.localeCompare(b)));

        // Eine letzte Pruefung direkt vor dem Start, falls das Entpacken lange gedauert hat.
        if (!planStillCurrent(plan)) {
            cleanup();
            return { success: false, error: CHANGED_DURING_PREPARATION_ERROR };
        }

        launchSwapBatch(updateShared.buildRuntimeSwapBatch({ items }), {
            WFM_UPDATE_INSTALL: installDir,
            WFM_UPDATE_STAGE: stageDir,
            WFM_UPDATE_OLD: oldDir,
            WFM_UPDATE_EXE: process.execPath,
            WFM_UPDATE_LOG: path.join(os.tmpdir(), 'workflow-manager-update.log')
        }, plan.version);
    } catch (err) {
        cleanup();
        return {
            success: false,
            error: `Das Programm-Update konnte nicht vorbereitet werden: ${err.message}\n\nDie aktuell installierte Version läuft unverändert weiter - es wurde nichts überschrieben.`
        };
    }

    app.quit();
    return { success: true };
}

// Ein spaeteres Pflichtupdate kann ein Paket erzwingen, in dem eine noch nicht
// freigegebene Version steckt (neue Programmbasis: erst das grosse Paket, dann die
// neueste Version). Das installierte Programm weiss davon nichts und wuerde nicht
// starten, deshalb vermerkt das alte vorher die Freigabe.
async function approveForMandatory(plan) {
    if (plan.approval) return; // nicht erzwungen, hier entscheidet ein Admin
    const minVersion = readMinAppVersion();
    const from = updateShared.compareVersions(minVersion || '0.0.0', app.getVersion()) === 1 ? minVersion : app.getVersion();
    const { approval } = updateShared.evaluateKinds(githubUpdate.manifest.kinds, from, plan.version);
    if (!approval || getDecisionFor(approval).state === 'approved') return;
    await dbFunctions.setUpdateDecision(usersDb, { version: approval, decision: 'approved', by: 'Pflichtupdate' });
}

// GitHub-Modus: frisches Manifest holen, das Paket in einen Temp-Ordner laden
// (Groesse + SHA-256 aus dem signierten Manifest) und dann wie beim Ordner-Update
// installieren - ab hier ist der Ablauf identisch.
async function installGithubUpdate() {
    await refreshGithubManifest();
    const { plan, reason } = readGithubPlan();
    if (!plan) {
        return { success: false, error: `Es steht kein installierbares Update bereit.\n${githubUpdate.error || reason || ''}`.trim() };
    }
    if (plan.approval) {
        await requireUpdateAdmin();
        if (getDecisionFor(plan.approval).state !== 'approved') {
            return { success: false, error: `Version ${plan.version} ist noch nicht freigegeben.` };
        }
    }

    const downloadDir = path.join(os.tmpdir(), `workflow-manager-update-${process.pid}-${Date.now()}`);
    fs.mkdirSync(downloadDir, { recursive: true });
    try {
        // Neutraler Dateiname: ".asar" im Namen wuerde Electrons fs als Archiv behandeln.
        plan.filePath = path.join(downloadDir, 'package.bin');
        try {
            await getGithubSource().downloadAsset({
                tag: plan.releaseTag, file: plan.file, size: plan.size, sha256: plan.sha256, destPath: plan.filePath
            });
        } catch (err) {
            return { success: false, error: `${err.message}\n\nDie aktuell installierte Version läuft unverändert weiter.` };
        }
        await approveForMandatory(plan); // scheitert das, wird nichts installiert
        return plan.kind === 'runtime' ? await installRuntimeUpdate(plan) : await installAsarUpdate(plan);
    } finally {
        // Beide install-Funktionen haben die Datei bis hierher bereits kopiert.
        removeQuietly(downloadDir);
    }
}

async function installUpdate() {
    if (getUpdateSource() === 'github') return installGithubUpdate();
    const { plan, reason } = readUpdatePlan();
    if (!plan) {
        const paths = getUpdatePaths();
        return { success: false, error: `Es steht kein installierbares Update bereit.\n${reason || ''}\n\n${describeUpdateDir(paths)}`.trim() };
    }
    // Der Main-Prozess ist die eigentliche Sicherheitsgrenze: readUpdatePlan()
    // liefert nie einen alten/gleich alten oder formal ungueltigen Stand.
    return plan.kind === 'runtime' ? installRuntimeUpdate(plan) : installAsarUpdate(plan);
}

// Update mit Admin-Freigabe: freigeben oder ueberspringen. version ist die Version,
// ueber die im Fenster entschieden wurde (status.approval.version).
ipcMain.handle('update:decide', (event, payload) => safeDbCall(async () => {
    const { version, decision } = payload || {};
    if (decision !== 'approved' && decision !== 'skipped') throw createUserError('Ungültige Entscheidung.');
    await requireUpdateAdmin();
    const { plan } = getUpdateSource() === 'github' ? readGithubPlan() : { plan: null };
    if (!plan || plan.approval !== version) {
        throw createUserError('Der Stand des Updates hat sich geändert. Bitte öffne das Fenster erneut.');
    }
    await dbFunctions.setUpdateDecision(usersDb, { version, decision, by: getCurrentUsername() });
    return getDecisionFor(version);
}));

ipcMain.handle('update:install', async () => {
    if (!app.isPackaged) {
        return { success: false, error: 'Updates sind nur in der gebauten App möglich.' };
    }
    // Ein grosses Update dauert (Herunterladen + Entpacken) - kein zweiter Start parallel.
    if (updateInstallInProgress) {
        return { success: false, error: 'Ein Update wird bereits vorbereitet.' };
    }

    updateInstallInProgress = true;
    try {
        const others = await findOtherRunningInstances();
        if (others) {
            updateInstallInProgress = false;
            return {
                success: false,
                error: others === 'window'
                    ? 'Der WorkFlow Manager ist auf diesem PC noch einmal geöffnet. Bitte schließe das andere Fenster und versuche es erneut. Ist keins zu sehen, beende „Workflow Manager“ im Task-Manager oder starte den PC neu.'
                    : 'Ein Rest des WorkFlow Managers läuft noch im Hintergrund und sperrt die Programmdateien. Bitte beende „Workflow Manager“ im Task-Manager oder starte den PC neu und versuche es erneut.'
            };
        }
        const result = await installUpdate();
        // Nur bei Erfolg bleibt das Flag gesetzt (die App beendet sich dann).
        if (!result.success) updateInstallInProgress = false;
        return result;
    } catch (err) {
        updateInstallInProgress = false;
        console.error('[Update-Installation fehlgeschlagen]', err);
        return { success: false, error: 'Update konnte nicht installiert werden: ' + err.message };
    }
});
