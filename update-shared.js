// WorkFlow Manager – Copyright © 2026 Solidgamer90. MIT-Lizenz, siehe LICENSE.
/**
 * Gemeinsame Update-Regeln fuer main.js (Client) und publish-update.js (Publisher).
 *
 * Bewusst OHNE Electron-Abhaengigkeit, damit das Modul auch aus einem normalen
 * Node-Prozess (publish-update.js, tests/update-*.js) genutzt werden kann.
 *
 * Zwei Arten von Updates:
 *   - "asar":    nur die app.asar wird getauscht (Normalfall, klein und schnell)
 *   - "runtime": der komplette Programmordner wird getauscht (Electron/Chromium,
 *                native Module) - ueber ein Zip im Update-Ordner.
 *
 * Welche Art ein Client bekommt, entscheidet der "Runtime-Schluessel":
 * Er beschreibt alles, was NICHT in der app.asar steckt (Electron-Version,
 * SQLCipher-Modul, manuelle Revisionsnummer "runtimeRevision" aus package.json).
 * Passt der Schluessel des Clients zu dem im manifest.json, reicht die neue
 * app.asar. Sonst braucht er das Runtime-Paket.
 */

const crypto = require('crypto');

const MANIFEST_SCHEMA = 1;
const CHANGELOG_MAX_CHARS = 4000;

// update-notes.txt ist eine fortlaufende Liste, neueste Version oben, Bloecke
// getrennt durch eine Zeile aus Bindestrichen (wie in HintHub). Wird sie zu
// lang, fallen ganze aeltere Versionsbloecke weg statt mitten im Satz
// abzuschneiden. Ohne Trennlinie im erlaubten Bereich (z.B. ein einzelner
// riesiger Block) wird wie bisher hart bei CHANGELOG_MAX_CHARS gekuerzt.
const CHANGELOG_SEPARATOR = '----------';
function truncateChangelog(text) {
    const notes = String(text || '').trim();
    if (notes.length <= CHANGELOG_MAX_CHARS) return notes;
    const head = notes.slice(0, CHANGELOG_MAX_CHARS);
    const lastSeparator = head.lastIndexOf('\n' + CHANGELOG_SEPARATOR);
    return (lastSeparator > 0 ? head.slice(0, lastSeparator) : head).trim();
}

// Ordnernamen im Programmverzeichnis, die beim Runtime-Update NIE angetastet
// werden (lokale Nutzerdaten neben der EXE).
const PRESERVED_INSTALL_ITEMS = ['local-settings.json', 'Key.txt'];

function parseVersion(value) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(value || '').trim());
    return match ? match.slice(1).map(Number) : null;
}

// 1 / 0 / -1, oder null bei ungueltiger Versionsnummer.
function compareVersions(a, b) {
    const pa = parseVersion(a);
    const pb = parseVersion(b);
    if (!pa || !pb) return null;
    for (let i = 0; i < 3; i++) {
        if (pa[i] > pb[i]) return 1;
        if (pa[i] < pb[i]) return -1;
    }
    return 0;
}

function makeRuntimeKey({ electron, sqlite, revision }) {
    const rev = Number.isInteger(revision) && revision > 0 ? revision : 1;
    return `electron@${electron}|sqlite@${sqlite}|rev@${rev}`;
}

// Dateinamen aus dem Manifest duerfen nur einfache Namen im update-Ordner sein
// (kein Pfad, kein "..").
function isSafeUpdateFileName(name) {
    return typeof name === 'string'
        && /^[A-Za-z0-9._-]{1,120}$/.test(name)
        && !/^\.+$/.test(name);
}

function isValidFileEntry(entry) {
    return !!entry
        && isSafeUpdateFileName(entry.file)
        && Number.isSafeInteger(entry.size) && entry.size > 0
        && typeof entry.sha256 === 'string' && /^[0-9a-f]{64}$/.test(entry.sha256);
}

/**
 * Entscheidet anhand des Manifests, was DIESE Installation bekommen kann.
 *
 * ctx = {
 *   runningKey:       Runtime-Schluessel der laufenden Installation
 *   installedVersion: Versionsnummer der laufenden Installation
 *   getFileSize(name): Dateigroesse im update-Ordner oder null, wenn nicht vorhanden
 *   remoteFiles:      true = GitHub-Quelle (Dateien liegen als Release-Assets, keine Groessenpruefung hier)
 * }
 *
 * Rueckgabe:
 *   { plan }                          - es gibt ein neueres, vollstaendig bereitliegendes Update
 *   { plan: null, reason }            - nichts zu tun / noch nicht vollstaendig kopiert
 *   { plan: null, reason, problem }   - Manifest fehlerhaft (Publisher-Fehler), wird geloggt
 */
// Pflichtupdate: { graceDays, publishedAt } oder null. graceDays = Frist in Tagen
// fuer bereits laufende Instanzen (0 = sofort). Ohne gueltiges publishedAt gilt
// die Frist als abgelaufen (fail-safe: Pflicht wird nie versehentlich aufgeweicht).
function readMandatory(manifest) {
    const m = manifest && manifest.mandatory;
    if (!m || typeof m !== 'object') return null;
    const graceDays = Number.isInteger(m.graceDays) && m.graceDays >= 0 ? Math.min(m.graceDays, 30) : 0;
    const published = Date.parse(manifest.publishedAt);
    return { graceDays, publishedAt: Number.isNaN(published) ? null : published };
}

// Entscheidet fuer EINE laufende Instanz, ob ein Pflichtupdate jetzt blockiert.
// Die Frist gilt nur, wenn die Instanz schon VOR der Veroeffentlichung lief;
// nach der Veroeffentlichung gestartete Instanzen muessen sofort aktualisieren.
// Rueckgabe: null (kein Pflichtupdate) oder { blocking, deadline }.
function evaluateMandatory(mandatory, appStartedAt, now) {
    if (!mandatory) return null;
    const { graceDays, publishedAt } = mandatory;
    const deadline = publishedAt === null ? null : publishedAt + graceDays * 24 * 60 * 60 * 1000;
    const runningBeforePublish = publishedAt !== null && appStartedAt < publishedAt;
    const inGrace = runningBeforePublish && graceDays > 0 && now < deadline;
    return { blocking: !inGrace, deadline: inGrace ? deadline : null };
}

// ---------- GitHub-Quelle: Signatur, Release-Tags, Mindestversion ----------

// Release-Tag, unter dem die Dateien einer Version auf GitHub liegen ("v3.51.0").
function releaseTagFor(version) {
    return 'v' + String(version || '').trim();
}

function isSafeReleaseTag(tag) {
    return typeof tag === 'string' && /^v\d+\.\d+\.\d+$/.test(tag);
}

// Ed25519-Signatur ueber die exakten Bytes der manifest.json (Base64).
function signBytes(bytes, privateKeyPem) {
    return crypto.sign(null, Buffer.from(bytes), crypto.createPrivateKey(privateKeyPem)).toString('base64');
}

function verifySignature(bytes, signatureBase64, publicKeyPem) {
    try {
        const signature = Buffer.from(String(signatureBase64 || '').trim(), 'base64');
        if (signature.length !== 64) return false;
        return crypto.verify(null, Buffer.from(bytes), crypto.createPublicKey(publicKeyPem), signature);
    } catch (err) {
        return false;
    }
}

// Mindestversion aus der Datenbank (Pflichtupdate im GitHub-Modus): blockiert,
// wenn die installierte Version kleiner ist. Ungueltige Angaben blockieren nie
// (fail-open - eine kaputte Zeile darf nicht alle aussperren).
function isBelowMinVersion(installedVersion, minVersion) {
    if (!minVersion) return false;
    return compareVersions(installedVersion, minVersion) === -1;
}

// ---------- Arten von Updates: normal, Pflicht, Admin-Freigabe ----------
// update-kinds.json (in der App) und "kinds" im Manifest nennen ALLE Versionen,
// die als Pflicht bzw. mit Admin-Freigabe veroeffentlicht wurden. Eine spaetere
// kleine Version enthaelt auch deren Aenderungen und darf sie deshalb nicht an
// der Freigabe vorbei verteilen.
function readKinds(source) {
    const list = value => (Array.isArray(value) ? value : []).filter(v => typeof v === 'string' && parseVersion(v));
    return { pflicht: list(source && source.pflicht), freigabe: list(source && source.freigabe) };
}

// Hoechste Version aus der Liste mit from < v <= to, sonst null.
function highestBetween(versions, from, to) {
    return versions
        .filter(v => compareVersions(v, from) === 1 && compareVersions(v, to) !== 1)
        .reduce((best, v) => (best === null || compareVersions(v, best) === 1 ? v : best), null);
}

// Was steckt zwischen der Version "from" und dem Update "to"?
// { mandatory: true, approval: null }     ein Pflichtupdate (schlaegt eine aeltere Freigabe)
// { mandatory: false, approval: '4.5.0' } braucht die Freigabe dieser Version
// { mandatory: false, approval: null }    normales Update
function evaluateKinds(kinds, from, to) {
    const { pflicht, freigabe } = readKinds(kinds);
    const forced = highestBetween(pflicht, from, to);
    const approval = highestBetween(freigabe, from, to);
    if (forced && (!approval || compareVersions(forced, approval) !== -1)) return { mandatory: true, approval: null };
    return { mandatory: false, approval };
}

// Hoechste als Pflicht veroeffentlichte Version, die im Manifest steckt, sonst null.
function highestMandatory(manifest) {
    return highestBetween(readKinds(manifest && manifest.kinds).pflicht, '0.0.0', manifest && manifest.version);
}

// Mindestversion, die eine App der Version "running" eintragen darf: die hoechste
// als Pflicht oder mit Freigabe VEROEFFENTLICHTE Version, die in ihr steckt.
function minVersionFor(manifest, running) {
    const { pflicht, freigabe } = readKinds(manifest && manifest.kinds);
    const versions = [...pflicht, ...freigabe];
    if (readMandatory(manifest) && parseVersion(manifest.version)) versions.push(manifest.version);
    return highestBetween(versions.filter(v => compareVersions(v, manifest.version) !== 1), '0.0.0', running);
}

function evaluateManifest(manifest, ctx) {
    const none = (reason, problem = false) => ({ plan: null, reason, problem });

    if (!manifest || typeof manifest !== 'object') return none('manifest.json ist kein gueltiges Objekt.', true);
    if (manifest.schema !== MANIFEST_SCHEMA) {
        return none(`manifest.json hat das Format ${manifest.schema}, diese Version versteht nur Format ${MANIFEST_SCHEMA}.`, true);
    }
    if (typeof manifest.runtimeKey !== 'string' || !manifest.runtimeKey) {
        return none('manifest.json enthaelt keinen Runtime-Schluessel.', true);
    }
    if (compareVersions(manifest.version, '0.0.0') === null) {
        return none(`manifest.json enthaelt eine ungueltige Version: "${manifest.version}".`, true);
    }

    let kind;
    let entry;
    let version;
    if (manifest.runtimeKey === ctx.runningKey) {
        kind = 'asar';
        entry = manifest.asar;
        version = manifest.version;
    } else {
        kind = 'runtime';
        entry = manifest.runtime;
        version = entry && entry.version;
        if (!entry) {
            return none(`Fuer diese Programmbasis (${ctx.runningKey}) gibt es kein Runtime-Paket im Update-Ordner (neu erwartet: ${manifest.runtimeKey}).`, true);
        }
        if (entry.runtimeKey !== manifest.runtimeKey) {
            return none('Das Runtime-Paket im manifest.json passt nicht zum aktuellen Stand (runtimeKey).', true);
        }
    }

    if (!isValidFileEntry(entry)) return none(`manifest.json: Eintrag "${kind}" ist unvollstaendig oder ungueltig.`, true);

    const cmp = compareVersions(version, ctx.installedVersion);
    if (cmp === null) return none(`Ungueltige Versionsangabe (Update: "${version}", installiert: "${ctx.installedVersion}").`, true);
    if (cmp <= 0) return none(`Das bereitgestellte Update (${version}) ist nicht neuer als die installierte Version (${ctx.installedVersion}).`);

    // GitHub-Quelle: Die Dateien liegen als Release-Assets und werden erst beim
    // Installieren geladen (und dort gegen Groesse + SHA-256 geprueft).
    const releaseTag = ctx.remoteFiles
        ? (entry.releaseTag || releaseTagFor(kind === 'runtime' ? version : manifest.version))
        : null;
    if (ctx.remoteFiles) {
        if (!isSafeReleaseTag(releaseTag)) return none(`manifest.json: ungueltiger Release-Tag "${releaseTag}".`, true);
    } else {
        const actualSize = ctx.getFileSize(entry.file);
        if (actualSize === null || actualSize === undefined) {
            return none(`Update-Datei ${entry.file} fehlt im Update-Ordner (wird evtl. gerade noch kopiert).`);
        }
        if (actualSize !== entry.size) {
            return none(`Update-Datei ${entry.file} hat ${actualSize} statt ${entry.size} Bytes (wird evtl. gerade noch kopiert).`);
        }
    }

    // Eine eigene Angabe als Pflicht geht immer vor. Auf dem Netzlaufwerk ist das
    // Kopieren der Dateien schon die Freigabe, dort gilt es fuer alle als Pflicht.
    // Beim grossen Paket (neue Programmbasis) kann erst die neueste Version ein Pflichtupdate
    // enthalten - dann ist auch der Zwischenschritt Pflicht.
    const kinds = evaluateKinds(manifest.kinds, ctx.installedVersion, version);
    const target = evaluateKinds(manifest.kinds, ctx.installedVersion, manifest.version);
    let mandatory = readMandatory(manifest);
    if (!mandatory && (kinds.mandatory || target.mandatory || (kinds.approval && !ctx.remoteFiles))) {
        mandatory = readMandatory({ mandatory: { graceDays: 0 }, publishedAt: manifest.publishedAt });
    }

    return {
        plan: {
            kind,
            source: 'manifest',
            version,
            file: entry.file,
            size: entry.size,
            sha256: entry.sha256,
            runtimeKey: manifest.runtimeKey,
            releaseTag,
            changelog: truncateChangelog(manifest.changelog),
            mandatory,
            // Version, deren Admin-Freigabe noetig ist, sonst null
            approval: mandatory ? null : kinds.approval
        }
    };
}

// Kennung eines Plans, um zu erkennen, dass waehrend der Vorbereitung ein
// anderer Stand veroeffentlicht wurde.
function planSignature(plan) {
    return [plan.kind, plan.source, plan.version, plan.file, plan.sha256 || ''].join('|');
}

// Namen aus dem Programmordner werden in eine Batch-Datei geschrieben, die
// bewusst nur ASCII enthaelt. Erlaubt sind daher nur unkritische Zeichen.
function isSafeItemName(name) {
    return typeof name === 'string' && /^[A-Za-z0-9 ._()+-]{1,100}$/.test(name) && !/^\.+$/.test(name);
}

/**
 * Batch-Datei fuer den Tausch der app.asar NACH Beenden der App (kleines Update).
 * Pfade kommen ueber Umgebungsvariablen, die Datei selbst ist reines ASCII.
 * Scheitert der Tausch, bleibt bzw. kommt die alte app.asar zurueck, und der
 * Grund steht als Kuerzel in WFM_UPDATE_RESULT (siehe describeUpdateFailure).
 */
function buildAsarSwapBatch({ initialWaitSeconds = 5, retries = 10 } = {}) {
    return [
        '@echo off',
        'setlocal',
        'set "CURRENT=%WFM_UPDATE_CURRENT%"',
        'set "STAGED=%WFM_UPDATE_STAGED%"',
        'set "BACKUP=%WFM_UPDATE_BACKUP%"',
        'set "APPEXE=%WFM_UPDATE_EXE%"',
        'set "RESULT=%WFM_UPDATE_RESULT%"',
        `set RETRIES=${retries}`,
        `ping -n ${initialWaitSeconds + 1} 127.0.0.1 >nul`,
        'if exist "%BACKUP%" del /f /q "%BACKUP%"',
        ':renameloop',
        'ren "%CURRENT%" "app.asar.bak"',
        'if not errorlevel 1 goto renamed',
        'set /a RETRIES-=1',
        'if %RETRIES% gtr 0 (',
        '    ping -n 2 127.0.0.1 >nul',
        '    goto renameloop',
        ')',
        // Nach allen Versuchen weiterhin gesperrt - Austausch abbrechen, die
        // bisherige app.asar wurde nie angetastet (ren ist nie geglueckt).
        'if exist "%STAGED%" del /f /q "%STAGED%"',
        'echo locked> "%RESULT%"',
        'goto relaunch',
        ':renamed',
        'move /y "%STAGED%" "%CURRENT%"',
        'if exist "%CURRENT%" (',
        '    del /f /q "%BACKUP%"',
        ') else (',
        '    ren "%BACKUP%" "app.asar"',
        '    echo move> "%RESULT%"',
        ')',
        ':relaunch',
        'start "" "%APPEXE%"',
        'del "%~f0"'
    ].join('\r\n');
}

// Meldung fuer den naechsten Start, wenn der Tausch nicht geklappt hat.
function describeUpdateFailure(version, code) {
    const intro = `Das Update auf Version ${version} konnte nicht installiert werden. `;
    if (code === 'locked' || code === 'rollback') {
        return intro + 'Die Programmdateien waren gesperrt, vermutlich durch einen noch laufenden WorkFlow Manager oder einen Virenscanner. '
            + 'Bitte alle Fenster des WorkFlow Managers schließen (hilft das nicht: PC neu starten) und es erneut versuchen.';
    }
    if (code === 'move') {
        return intro + 'Die neue Programmdatei konnte nicht eingesetzt werden, die bisherige Version wurde wiederhergestellt. Bitte erneut versuchen.';
    }
    return intro + 'Der Austausch der Programmdateien wurde nicht abgeschlossen. Bitte erneut versuchen.';
}

/**
 * Laufen aus demselben Programmordner noch andere Prozesse des WorkFlow Managers?
 * rows: "pid;parentPid;main|child" je Zeile. Die eigenen Prozesse (ownPids und
 * Kinder von ownPid) zaehlen nicht.
 * Rueckgabe: null (nichts gefunden), 'window' (weitere Instanz) oder 'background'
 * (nur Hilfsprozesse ohne Hauptprozess, also ein haengengebliebener Rest).
 */
function findOtherInstances(rows, ownPid, ownPids = []) {
    const own = new Set([ownPid, ...ownPids]);
    const others = String(rows || '').split(/\r?\n/)
        .map(line => /^(\d+);(\d+);(main|child)$/.exec(line.trim()))
        .filter(Boolean)
        .filter(match => !own.has(Number(match[1])) && Number(match[2]) !== ownPid);
    if (others.length === 0) return null;
    return others.some(match => match[3] === 'main') ? 'window' : 'background';
}

/**
 * Batch-Datei fuer den Ordner-Tausch NACH Beenden der App.
 *
 * items: Namen der obersten Ebene des neuen Programmordners (die EXE zuerst -
 *        sie ist am laengsten gesperrt und dient als Sperr-Test).
 *
 * Ablauf: Jedes Element des alten Ordners wird in OLD verschoben (Umbenennen
 * auf demselben Laufwerk, daher schnell), danach das neue aus STAGE an dieselbe
 * Stelle. Scheitert irgendein Schritt (nach Wiederholungen), werden die neuen
 * Elemente entfernt und die alten zurueckgeholt - die alte Version bleibt lauffaehig.
 * local-settings.json und Key.txt sind nie in "items" und bleiben unangetastet.
 *
 * Pfade kommen ueber Umgebungsvariablen (Umlaute/Anfuehrungszeichen), die Datei
 * selbst ist reines ASCII. Gewartet wird mit "ping" statt "timeout": timeout
 * bricht sofort ab, wenn stdin umgeleitet ist (wie bei einem losgeloesten Prozess).
 */
function buildRuntimeSwapBatch({ items, initialWaitSeconds = 5, retries = 15 }) {
    if (!Array.isArray(items) || items.length === 0) throw new Error('Keine Elemente fuer den Tausch angegeben.');
    for (const name of items) {
        if (!isSafeItemName(name)) throw new Error(`Unzulaessiger Dateiname im Update-Paket: ${name}`);
        if (PRESERVED_INSTALL_ITEMS.includes(name)) throw new Error(`Geschuetzte Datei im Update-Paket: ${name}`);
    }

    const lines = [
        '@echo off',
        'setlocal',
        'set "INSTALL=%WFM_UPDATE_INSTALL%"',
        'set "STAGE=%WFM_UPDATE_STAGE%"',
        'set "OLD=%WFM_UPDATE_OLD%"',
        'set "APPEXE=%WFM_UPDATE_EXE%"',
        'set "LOG=%WFM_UPDATE_LOG%"',
        'set "RESULT=%WFM_UPDATE_RESULT%"',
        `set "TRIES=${retries}"`,
        'goto main',
        '',
        ':sleep',
        'set /a PINGS=%~1+1',
        'ping -n %PINGS% 127.0.0.1 >nul',
        'exit /b 0',
        '',
        // move mit Wiederholungen (Sperre durch den gerade endenden Prozess,
        // Virenscanner). Fehlende Quelle gilt als erledigt.
        ':mv',
        'if not exist "%~1" exit /b 0',
        'set "LEFT=%TRIES%"',
        ':mvloop',
        'move /y "%~1" "%~2" >nul 2>&1',
        'if not errorlevel 1 exit /b 0',
        'set /a LEFT-=1',
        'if %LEFT% leq 0 exit /b 1',
        'call :sleep 1',
        'goto mvloop',
        '',
        // Neues Element entfernen (falls schon eingesetzt) und altes zurueckholen.
        ':restore',
        'if not exist "%OLD%\\%~1" exit /b 0',
        'if exist "%INSTALL%\\%~1\\" (',
        '    rd /s /q "%INSTALL%\\%~1"',
        ') else if exist "%INSTALL%\\%~1" (',
        '    del /f /q "%INSTALL%\\%~1"',
        ')',
        'move /y "%OLD%\\%~1" "%INSTALL%\\" >nul 2>&1',
        'exit /b 0',
        '',
        ':main',
        `call :sleep ${initialWaitSeconds}`,
        'if exist "%OLD%" rd /s /q "%OLD%"',
        'mkdir "%OLD%"',
        'if errorlevel 1 goto rollback',
        ''
    ];

    for (const name of items) {
        lines.push(`call :mv "%INSTALL%\\${name}" "%OLD%\\"`);
        lines.push('if errorlevel 1 goto rollback');
    }
    for (const name of items) {
        lines.push(`call :mv "%STAGE%\\${name}" "%INSTALL%\\"`);
        lines.push('if errorlevel 1 goto rollback');
    }
    lines.push('goto success', '', ':rollback');
    for (const name of [...items].reverse()) {
        lines.push(`call :restore "${name}"`);
    }
    lines.push(
        'echo %date% %time% Runtime-Update fehlgeschlagen - alte Version wiederhergestellt >> "%LOG%"',
        'echo rollback> "%RESULT%"',
        'goto finish',
        '',
        ':success',
        'echo %date% %time% Runtime-Update erfolgreich >> "%LOG%"',
        'goto finish',
        '',
        ':finish',
        'if exist "%OLD%" rd /s /q "%OLD%"',
        'if exist "%STAGE%" rd /s /q "%STAGE%"',
        'start "" "%APPEXE%"',
        'del "%~f0"'
    );
    return lines.join('\r\n');
}

module.exports = {
    MANIFEST_SCHEMA,
    readMandatory,
    evaluateMandatory,
    readKinds,
    evaluateKinds,
    minVersionFor,
    highestMandatory,
    CHANGELOG_MAX_CHARS,
    truncateChangelog,
    PRESERVED_INSTALL_ITEMS,
    parseVersion,
    compareVersions,
    makeRuntimeKey,
    isSafeUpdateFileName,
    isValidFileEntry,
    evaluateManifest,
    releaseTagFor,
    isSafeReleaseTag,
    signBytes,
    verifySignature,
    isBelowMinVersion,
    planSignature,
    isSafeItemName,
    buildAsarSwapBatch,
    describeUpdateFailure,
    findOtherInstances,
    buildRuntimeSwapBatch
};
