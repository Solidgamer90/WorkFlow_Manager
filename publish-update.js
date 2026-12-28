/**
 * Erzeugt ein WorkFlow-Manager-Update-Paket in einem LOKALEN Ordner.
 * Der Inhalt von "<Zielordner>/update/" wird anschliessend von Hand in den
 * "update"-Ordner im gemeinsamen Datenordner kopiert (manifest.json ZULETZT).
 *
 * Voraussetzung: vorher einmal "npm run build" ausfuehren.
 *
 * Verwendung:
 *   node publish-update.js [Zielordner] [--runtime] [--legacy] [--github [--gesperrt]]
 *
 *   Zielordner  optional, Standard: "update-package" im Projektordner
 *   --runtime   GROSSES Update: zusaetzlich den kompletten Programmordner
 *               (Electron/Chromium, native Module) als Zip verpacken.
 *               Noetig, sobald sich Electron, das SQLCipher-Modul oder
 *               "runtimeRevision" in package.json aendert.
 *   Die ART des Updates (normal oder Pflicht) steht in update-kinds.json und wird
 *   VOR dem Build mit "node tools/set-update-kind.js" festgelegt.
 *   --github    Zusaetzlich fuer die Update-Quelle GitHub: manifest.json signieren
 *               (manifest.sig) und als GitHub-Release v<version> veroeffentlichen
 *               (benoetigt die GitHub-CLI "gh", angemeldet, und den privaten
 *               Schluessel aus "node tools/update-keygen.js"). Ohne diese Option
 *               wird nichts hochgeladen.
 *   --gesperrt  Nur mit --github: Das Release bleibt eine Vorabversion (Pre-release),
 *               die App zeigt es nicht als Update an. Den Befehl zum Freigeben
 *               gibt das Skript am Ende aus.
 *   --legacy    Startet/aktiviert die Dateien fuer AELTERE Clients (bis 3.31.x):
 *               version.txt + app.asar + changelog.txt. Nur einmalig fuer die
 *               Uebergangsversion (3.32.x) angeben; solange sich die Programmbasis
 *               nicht aendert, werden diese Dateien danach automatisch mitgepflegt
 *               und mit dem ersten Runtime-Wechsel automatisch EINGEFROREN.
 *
 * Ergebnis im Zielordner unter "update/":
 *   manifest.json            Version, Runtime-Schluessel, Dateien mit Groesse + SHA-256
 *   app-<version>.asar       kleines Update
 *   runtime-<version>.zip    grosses Update (nur mit --runtime, sonst der letzte Stand)
 *   version.txt, app.asar, changelog.txt   nur fuer aeltere Clients (siehe --legacy)
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { execFileSync } = require('child_process');
const shared = require('./update-shared');
const { findLostMandatory } = require('./tools/set-update-kind');

// ---------- Argumente ----------
const args = process.argv.slice(2);
const KNOWN_FLAGS = ['--runtime', '--legacy', '--github', '--gesperrt'];
const flagName = a => a.split('=')[0];
const unknownFlags = args.filter(a => a.startsWith('--') && !KNOWN_FLAGS.includes(flagName(a)));
if (unknownFlags.length > 0) {
    fail('Unbekannte Option: ' + unknownFlags.join(', ') + '\nErlaubt: ' + KNOWN_FLAGS.join(', '));
}
const wantRuntime = args.includes('--runtime');
const wantLegacyFlag = args.includes('--legacy');
const wantGithub = args.includes('--github');
const wantLocked = args.includes('--gesperrt');
if (wantLocked && !wantGithub) fail('--gesperrt geht nur zusammen mit --github.');
const positional = args.filter(a => !a.startsWith('--'));
const targetDir = path.resolve(positional[0] || path.join(__dirname, 'update-package'));

function fail(message) {
    console.error(message);
    process.exit(1);
}

function sha256FileSync(filePath) {
    const hash = crypto.createHash('sha256');
    const fd = fs.openSync(filePath, 'r');
    const buffer = Buffer.allocUnsafe(1024 * 1024);
    try {
        while (true) {
            const bytesRead = fs.readSync(fd, buffer, 0, buffer.length, null);
            if (bytesRead === 0) break;
            hash.update(buffer.subarray(0, bytesRead));
        }
        return hash.digest('hex');
    } finally {
        fs.closeSync(fd);
    }
}

function formatSize(bytes) {
    return bytes >= 1024 * 1024 ? (bytes / 1024 / 1024).toFixed(1) + ' MB' : Math.ceil(bytes / 1024) + ' KB';
}

// Datei zuerst unter temporaerem Namen schreiben und erst dann umbenennen -
// eine abgebrochene Ausfuehrung hinterlaesst so nie eine halbe Zieldatei.
function writeFileAtomic(target, contentOrSourcePath, isCopy) {
    const temp = `${target}.tmp-${process.pid}`;
    try {
        if (isCopy) fs.copyFileSync(contentOrSourcePath, temp);
        else fs.writeFileSync(temp, contentOrSourcePath, 'utf-8');
        fs.renameSync(temp, target);
    } finally {
        try { if (fs.existsSync(temp)) fs.unlinkSync(temp); } catch (err) { /* best effort */ }
    }
}

// ---------- GitHub-CLI ----------
const repo = 'Solidgamer90/WorkFlow_Manager';
const gh = (ghArgs, options = {}) => execFileSync('gh', ghArgs, { encoding: 'utf-8', stdio: ['ignore', 'pipe', 'inherit'], ...options });

function requireGh() {
    try { gh(['--version']); } catch (err) { fail('Die GitHub-CLI "gh" wurde nicht gefunden. Installation: https://cli.github.com'); }
    try { gh(['auth', 'status'], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) {
        fail('Die GitHub-CLI ist nicht angemeldet. Bitte einmal "gh auth login" ausführen (Konto Solidgamer90) und danach erneut veröffentlichen.');
    }
}

// Manifest des neuesten GitHub-Releases (Signatur geprueft). Jeder Fehler bricht ab,
// sonst entfiele die Pruefung unbemerkt.
function readLatestGithubManifest() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wfm-publish-'));
    let problem = '';
    try {
        gh(['release', 'download', '--repo', repo, '--pattern', 'manifest.json', '--pattern', 'manifest.sig', '--dir', dir], { stdio: ['ignore', 'pipe', 'pipe'] });
        const bytes = fs.readFileSync(path.join(dir, 'manifest.json'));
        if (shared.verifySignature(bytes, fs.readFileSync(path.join(dir, 'manifest.sig'), 'utf-8'), require('./update-public-key'))) {
            return JSON.parse(bytes.toString('utf-8'));
        }
        problem = 'Die Signatur ist ungültig.';
    } catch (err) {
        problem = String(err.stderr || err.message).trim();
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
    fail('Das Manifest des neuesten GitHub-Releases konnte nicht geprüft werden:\n' + problem);
}

// ---------- Eingaben pruefen ----------
const packageJson = JSON.parse(fs.readFileSync(path.join(__dirname, 'package.json'), 'utf-8'));
const version = String(packageJson.version || '').trim();
if (!shared.parseVersion(version)) fail('Ungültige oder fehlende Versionsnummer in package.json: ' + version);
// Art des Updates: wird vor dem Build festgelegt und mit committet, deshalb
// kommt sie aus der Datei und nicht aus einer Option.
const kinds = shared.readKinds(JSON.parse(fs.readFileSync(path.join(__dirname, 'update-kinds.json'), 'utf-8')));
const isMandatory = kinds.pflicht.includes(version);
if (wantRuntime && wantLegacyFlag) {
    fail('--runtime und --legacy schliessen sich aus: Die Dateien für ältere Clients (version.txt/app.asar) dürfen nie zu einer neuen Programmbasis gehören, sonst starten diese Clients nicht mehr.');
}

const buildDir = path.join(__dirname, 'dist', 'win-unpacked');
const sourceAsar = path.join(buildDir, 'resources', 'app.asar');
if (!fs.existsSync(sourceAsar)) {
    fail('Datei nicht gefunden: ' + sourceAsar + '\nBitte vorher einmal "npm run build" ausführen.');
}
const sourceStat = fs.statSync(sourceAsar);
if (sourceStat.size <= 0) fail('Die gebaute app.asar ist leer - Veröffentlichung abgebrochen.');

// Schutz gegen einen haeufigen Bedienfehler: package.json/Quellcode wurde
// NACH dem letzten Build geaendert, danach aber direkt publish-update gestartet.
// Dann gehoerte die Versionsnummer zur neuen Quelle, die app.asar aber noch zum
// alten Build (Endlos-Update). MUSS mit "build.files" in der package.json
// uebereinstimmen - jede Datei, die in die app.asar gebaut wird, gehoert hier hinein.
const buildInputs = [
    'package.json', 'main.js', 'preload.js', 'startup-preload.js', 'db.js', 'userRights.js', 'trash.js', 'measurementExport.js', 'chatNotice.js', 'closeGuard.js', 'notice-preload.js', 'notice.html', 'update-shared.js', 'update-github.js', 'update-unzip.js', 'update-public-key.js', 'update-kinds.json', 'build-info.json',
    'startup.html', 'icons.js', 'tailwind-local.css', 'workflow-manager.html', 'logo.png', 'logo-header.png', 'icon.ico',
    'LICENSE', 'THIRD-PARTY-NOTICES.txt'
];
const newerInputs = buildInputs.filter(name => {
    const inputPath = path.join(__dirname, name);
    // 2 Sekunden Toleranz fuer Dateisysteme mit grober Zeitstempel-Aufloesung.
    return fs.existsSync(inputPath) && fs.statSync(inputPath).mtimeMs > sourceStat.mtimeMs + 2000;
});
if (newerInputs.length > 0) {
    fail('Der vorhandene app.asar-Build ist älter als folgende Quelldateien:\n'
        + newerInputs.map(name => '  - ' + name).join('\n')
        + '\nBitte zuerst erneut "npm run build" ausführen.');
}

// ---------- Runtime-Schluessel des BUILDS ermitteln ----------
// Aus dem, was tatsaechlich gebaut wurde - nicht aus node_modules, das sich
// nach dem Build geaendert haben koennte.
function readBuiltElectronVersion() {
    const configPath = path.join(__dirname, 'dist', 'builder-effective-config.yaml');
    if (fs.existsSync(configPath)) {
        const match = /^electronVersion:\s*['"]?([0-9][^\s'"]*)/m.exec(fs.readFileSync(configPath, 'utf-8'));
        if (match) return match[1];
    }
    return JSON.parse(fs.readFileSync(path.join(__dirname, 'node_modules', 'electron', 'package.json'), 'utf-8')).version;
}

function readBuiltSqliteVersion() {
    const modulePackage = path.join(buildDir, 'resources', 'app.asar.unpacked', 'node_modules',
        'better-sqlite3-multiple-ciphers', 'package.json');
    if (!fs.existsSync(modulePackage)) fail('SQLCipher-Modul im Build nicht gefunden: ' + modulePackage);
    return JSON.parse(fs.readFileSync(modulePackage, 'utf-8')).version;
}

const electronVersion = readBuiltElectronVersion();
const runtimeKey = shared.makeRuntimeKey({
    electron: electronVersion,
    sqlite: readBuiltSqliteVersion(),
    revision: packageJson.runtimeRevision
});

// ---------- Ausgabeordner und bisheriger Stand ----------
const updateDir = path.join(targetDir, 'update');
fs.mkdirSync(updateDir, { recursive: true });
const manifestPath = path.join(updateDir, 'manifest.json');

let previous = null;
if (fs.existsSync(manifestPath)) {
    try {
        previous = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
    } catch (err) {
        fail('Das vorhandene manifest.json im Ausgabeordner ist nicht lesbar: ' + err.message
            + '\n(' + manifestPath + ')\nBitte prüfen oder löschen - es enthält den Stand der zuletzt gebauten Pakete.');
    }
}
if (wantGithub) {
    requireGh();
    // Neuer oder geleerter Zielordner: mit dem veroeffentlichten Stand vergleichen,
    // sonst wuerde z.B. eine fehlende Pflichtversion nicht auffallen.
    if (!previous) {
        previous = readLatestGithubManifest();
        console.log('Kein früheres manifest.json im Zielordner - verglichen wird mit GitHub-Version ' + previous.version + '.');
    }
}

if (previous) {
    // Versionsnummern muessen monoton steigen: dieselbe Version waere fuer bereits
    // installierte Clients unsichtbar, eine aeltere wuerde ein neueres Paket ersetzen.
    const comparison = shared.compareVersions(version, previous.version);
    if (comparison === null) fail('Das vorhandene manifest.json enthält eine ungültige Version: ' + previous.version);
    // Dieselbe Version nochmal ist nur erlaubt, um einen abgebrochenen GitHub-Upload zu wiederholen.
    if (comparison < 0 || (comparison === 0 && !wantGithub)) {
        fail(`Nicht gebaut: Version ${version} ist nicht neuer als die zuletzt gebaute Version ${previous.version}.\n`
            + 'Erhöhe zuerst die Version in package.json und baue die App erneut.');
    }
    // Fehlt die letzte Pflichtversion (z.B. update-kinds.json nicht committet), wuerde
    // ein Programm unter dieser Version das Update nur noch als normales sehen.
    const lost = findLostMandatory(previous.kinds, kinds, version);
    if (lost) {
        fail('In update-kinds.json fehlt die zuletzt veröffentlichte Pflichtversion ' + lost + '.\nBitte wieder eintragen und neu bauen.');
    }
    // Ein geaenderter Schluessel ohne --runtime wuerde ein Update erzeugen, das kein
    // Client installieren kann (Electron/SQLCipher passt nicht zur neuen app.asar).
    if (previous.runtimeKey !== runtimeKey && !wantRuntime) {
        fail('Die Programmbasis hat sich geändert:\n'
            + `  bisher: ${previous.runtimeKey}\n  jetzt:  ${runtimeKey}\n`
            + 'Ein Update ohne Runtime-Paket würde bei den Clients nicht starten. Bitte mit --runtime veröffentlichen.');
    }
}

// ---------- Legacy-Dateien (fuer Clients bis 3.31.x) ----------
// Nur solange die Programmbasis dieselbe ist wie beim Start der Legacy-Dateien
// ist ein neues app.asar fuer diese Clients ungefaehrlich. Danach: eingefroren.
const previousLegacy = previous && previous.legacy ? previous.legacy : null;
if (wantLegacyFlag && previousLegacy && previousLegacy.runtimeKey !== runtimeKey) {
    fail('--legacy nicht möglich: Die Dateien für ältere Clients sind seit Version ' + previousLegacy.version
        + ' eingefroren, weil sich die Programmbasis geändert hat.\n'
        + `  Basis der älteren Clients: ${previousLegacy.runtimeKey}\n  aktuelle Basis:           ${runtimeKey}`);
}
const writeLegacy = wantLegacyFlag || (!!previousLegacy && previousLegacy.runtimeKey === runtimeKey);
const legacy = writeLegacy ? { version, runtimeKey } : previousLegacy;

// ---------- Paket bauen ----------
const notesSource = path.join(__dirname, 'update-notes.txt');
let notes = fs.existsSync(notesSource) ? fs.readFileSync(notesSource, 'utf-8').trim() : '';
if (notes.length > shared.CHANGELOG_MAX_CHARS) {
    console.warn(`Hinweis: update-notes.txt ist länger als ${shared.CHANGELOG_MAX_CHARS} Zeichen - die ältesten Versionen werden im Update weggelassen.`);
    notes = shared.truncateChangelog(notes);
}

const copyList = [];   // was neu ist und kopiert werden muss (ohne manifest.json)
const keepList = [];   // was im Update-Ordner des Laufwerks liegen bleiben MUSS

// app.asar -> app-<version>.asar
const asarName = `app-${version}.asar`;
const asarHash = sha256FileSync(sourceAsar);
writeFileAtomic(path.join(updateDir, asarName), sourceAsar, true);
if (sha256FileSync(path.join(updateDir, asarName)) !== asarHash) {
    fail('Die kopierte app.asar konnte nicht verifiziert werden - Abbruch.');
}
const asarEntry = { file: asarName, size: sourceStat.size, sha256: asarHash };
copyList.push({ name: asarName, size: sourceStat.size });

// Runtime-Zip (nur mit --runtime) oder Uebernahme des letzten passenden Zips
let runtimeEntry = null;
if (wantRuntime) {
    const productName = (packageJson.build && packageJson.build.productName) || 'Workflow Manager';
    const items = fs.readdirSync(buildDir);
    const unsafe = items.filter(name => !shared.isSafeItemName(name));
    if (unsafe.length > 0) fail('Unzulässige Dateinamen im Build (nur ASCII-Zeichen, Leerzeichen und . _ - ( ) + erlaubt): ' + unsafe.join(', '));
    const reserved = items.filter(name => shared.PRESERVED_INSTALL_ITEMS.includes(name));
    if (reserved.length > 0) fail('Der Build enthält lokale Nutzerdateien, die nie verteilt werden dürfen: ' + reserved.join(', '));
    if (!items.includes(productName + '.exe')) fail(`Im Build fehlt ${productName}.exe.`);

    const zipName = `runtime-${version}.zip`;
    const zipPath = path.join(updateDir, zipName);
    const tempZip = path.join(updateDir, `.tmp-${process.pid}-${zipName}`);
    // Windows-eigene tar.exe (bsdtar) - kann Zip schreiben; ein tar aus dem PATH (z.B. Git) nicht.
    const tarPath = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
    if (!fs.existsSync(tarPath)) fail('tar.exe nicht gefunden: ' + tarPath + ' (benötigt Windows 10 ab Version 1803).');

    console.log('Erzeuge Runtime-Paket (kann eine Minute dauern) ...');
    try {
        execFileSync(tarPath, ['-a', '-c', '-f', tempZip, '-C', buildDir, ...items], { stdio: ['ignore', 'inherit', 'inherit'] });
        const listing = execFileSync(tarPath, ['-tf', tempZip], { maxBuffer: 64 * 1024 * 1024 }).toString('utf-8').split(/\r?\n/);
        const normalized = listing.map(line => line.replace(/^\.\//, '').replace(/\\/g, '/'));
        for (const required of [productName + '.exe', 'resources/app.asar']) {
            if (!normalized.includes(required)) throw new Error(`Im erzeugten Zip fehlt ${required}.`);
        }
        fs.renameSync(tempZip, zipPath);
    } finally {
        try { if (fs.existsSync(tempZip)) fs.unlinkSync(tempZip); } catch (err) { /* best effort */ }
    }
    const zipStat = fs.statSync(zipPath);
    runtimeEntry = { version, runtimeKey, releaseTag: shared.releaseTagFor(version), file: zipName, size: zipStat.size, sha256: sha256FileSync(zipPath) };
    copyList.push({ name: zipName, size: zipStat.size });
} else if (previous && previous.runtime && previous.runtime.runtimeKey === runtimeKey) {
    if (fs.existsSync(path.join(updateDir, previous.runtime.file))) {
        runtimeEntry = previous.runtime;
        keepList.push(previous.runtime.file);
    } else {
        console.warn(`Hinweis: ${previous.runtime.file} liegt nicht mehr im Ausgabeordner und wird nicht ins Manifest übernommen.`);
    }
}

// Dateien fuer aeltere Clients
if (writeLegacy) {
    writeFileAtomic(path.join(updateDir, 'app.asar'), sourceAsar, true);
    writeFileAtomic(path.join(updateDir, 'changelog.txt'), notes);
    writeFileAtomic(path.join(updateDir, 'version.txt'), version);
    copyList.push({ name: 'app.asar', size: sourceStat.size });
    copyList.push({ name: 'changelog.txt', size: Buffer.byteLength(notes) });
    copyList.push({ name: 'version.txt', size: Buffer.byteLength(version) });
}

// manifest.json ZULETZT schreiben - es ist das "Fertig-Signal" fuer die Clients.
const manifest = {
    schema: shared.MANIFEST_SCHEMA,
    version,
    runtimeKey,
    electron: electronVersion,
    changelog: notes,
    asar: asarEntry
};
if (runtimeEntry) manifest.runtime = runtimeEntry;
if (legacy) manifest.legacy = legacy;
manifest.kinds = kinds;
// graceDays bleibt fuer Programme bis 4.5.0 im Manifest (0 = sofort)
if (isMandatory) manifest.mandatory = { graceDays: 0 };
manifest.publishedAt = new Date().toISOString();
writeFileAtomic(manifestPath, JSON.stringify(manifest, null, 2));

// ---------- GitHub: signieren und als Release veroeffentlichen ----------
let githubReleaseUrl = '';
let githubUnlockCommand = '';
if (wantGithub) {
    const { defaultPrivateKeyPath } = require('./tools/update-signing-paths');
    const keyPath = defaultPrivateKeyPath();
    if (!fs.existsSync(keyPath)) {
        fail('Privater Signaturschlüssel nicht gefunden: ' + keyPath + '\nEinmalig erzeugen mit: node tools/update-keygen.js');
    }
    const manifestBytes = fs.readFileSync(manifestPath);
    const signature = shared.signBytes(manifestBytes, fs.readFileSync(keyPath, 'utf-8'));
    // Gegenprobe mit dem in die App eingebauten oeffentlichen Schluessel: passt
    // er nicht zum privaten, wuerden alle Clients das Update ablehnen.
    if (!shared.verifySignature(manifestBytes, signature, require('./update-public-key'))) {
        fail('Die Signatur passt nicht zum in die App eingebauten öffentlichen Schlüssel (update-public-key.js). Abbruch.');
    }
    writeFileAtomic(path.join(updateDir, 'manifest.sig'), signature);

    if (runtimeEntry && !shared.isSafeReleaseTag(runtimeEntry.releaseTag)) {
        console.warn('Hinweis: Das übernommene Runtime-Paket hat keinen Release-Tag im Manifest - GitHub-Clients mit alter Programmbasis finden es nicht. Dafür einmal mit --runtime veröffentlichen.');
    }

    const tag = shared.releaseTagFor(version);
    // Nur ein "release not found" gilt als "existiert nicht"; jeder andere Fehler (z.B. Netzwerk) bricht ab.
    let exists = true;
    try { gh(['release', 'view', tag, '--repo', repo], { stdio: ['ignore', 'pipe', 'pipe'] }); } catch (err) {
        if (/not found/i.test(String(err.stderr || ''))) exists = false;
        else fail('Das GitHub-Release konnte nicht abgefragt werden:\n' + String(err.stderr || err.message).trim());
    }
    if (exists) fail(`Das GitHub-Release ${tag} existiert bereits. Bitte Version erhöhen oder das Release zuerst auf GitHub löschen.`);

    const assets = [asarName, 'manifest.sig', 'manifest.json'];
    if (wantRuntime) assets.unshift(runtimeEntry.file);
    const notesFile = path.join(updateDir, '.release-notes.txt');
    fs.writeFileSync(notesFile, notes || `WorkFlow Manager ${version}`, 'utf-8');
    console.log(`Lade GitHub-Release ${tag} hoch (als Entwurf, wird erst nach vollständigem Upload veröffentlicht) ...`);
    try {
        // Entwurf anlegen, alle Dateien hochladen, ERST DANN veroeffentlichen: Clients sehen
        // ein Release nur, wenn es vollstaendig ist (releases/latest ignoriert Entwuerfe).
        gh(['release', 'create', tag, ...assets.map(name => path.join(updateDir, name)),
            '--repo', repo, '--title', `WorkFlow Manager ${version}`, '--notes-file', notesFile, '--draft', ...(wantLocked ? ['--prerelease'] : [])], { stdio: ['ignore', 'inherit', 'inherit'] });
        // Gesperrt: releases/latest ignoriert auch Vorabversionen, die Clients sehen nichts.
        gh(['release', 'edit', tag, '--repo', repo, '--draft=false', wantLocked ? '--prerelease' : '--latest']);
        if (wantLocked) githubUnlockCommand = `gh release edit ${tag} --repo ${repo} --prerelease=false --latest`;
        githubReleaseUrl = `https://github.com/${repo}/releases/tag/${tag}`;
    } finally {
        try { fs.unlinkSync(notesFile); } catch (err) { /* best effort */ }
    }
}

// Ueberholte Paketdateien im Ausgabeordner entfernen (das Manifest verweist nur noch auf die aktuellen).
const referenced = new Set([asarName, runtimeEntry && runtimeEntry.file, 'manifest.json', 'manifest.sig', 'app.asar', 'version.txt', 'changelog.txt']);
const removedObsolete = [];
for (const name of fs.readdirSync(updateDir)) {
    if ((/^app-\d+\.\d+\.\d+\.asar$/.test(name) || /^runtime-\d+\.\d+\.\d+\.zip$/.test(name)) && !referenced.has(name)) {
        fs.unlinkSync(path.join(updateDir, name));
        removedObsolete.push(name);
    }
}

// ---------- Zusammenfassung ----------
console.log('');
console.log(`Update-Paket für Version ${version} erstellt (${wantRuntime ? 'GROSSES Update mit Runtime-Paket' : 'kleines Update (nur app.asar)'}).`);
console.log('Art: ' + (isMandatory ? 'PFLICHTUPDATE' : 'normales Update'));
console.log('Ordner: ' + updateDir);
console.log('Programmbasis: ' + runtimeKey);
console.log(notes ? 'Änderungstext aus "update-notes.txt" ist enthalten.' : 'Kein Änderungstext (keine "update-notes.txt" gefunden).');
console.log('');
if (githubReleaseUrl) {
    console.log(`GitHub-Release ${wantLocked ? 'GESPERRT hochgeladen (kein Update für die Nutzer)' : 'veröffentlicht'}: ` + githubReleaseUrl);
    if (githubUnlockCommand) console.log('Freigeben mit: ' + githubUnlockCommand);
    console.log('');
}
console.log('FÜR DIE QUELLE „NETZLAUFWERK“: BITTE SO IN DEN UPDATE-ORDNER AUF DEM LAUFWERK KOPIEREN (Reihenfolge einhalten):');
copyList.forEach((file, i) => console.log(`  ${i + 1}. ${file.name}  (${formatSize(file.size)})`));
console.log(`  ${copyList.length + 1}. manifest.json   <- IMMER ZULETZT`);
if (keepList.length > 0) {
    console.log('');
    console.log('Im Update-Ordner auf dem Laufwerk MUSS weiterhin liegen bleiben: ' + keepList.join(', '));
}
if (previousLegacy && !writeLegacy) {
    console.log('');
    console.log(`version.txt/app.asar (für Clients bis 3.31.x) bleiben auf Version ${previousLegacy.version} EINGEFROREN - nicht überschreiben.`);
} else if (!writeLegacy) {
    console.log('');
    console.log('Hinweis: Ohne --legacy sehen Clients bis 3.31.x dieses Update nicht (version.txt/app.asar werden nicht erzeugt).');
}
if (removedObsolete.length > 0) {
    console.log('');
    console.log('Aus dem Ausgabeordner entfernt (überholt); auf dem Laufwerk kann man sie löschen: ' + removedObsolete.join(', '));
}
