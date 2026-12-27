// WorkFlow Manager – Copyright © 2026 Solidgamer90. MIT-Lizenz, siehe LICENSE.
/**
 * GitHub als Update-Quelle (Release-Assets, ohne API und ohne Token).
 *
 * Bewusst OHNE Electron-Abhaengigkeit: Die HTTP-Funktion wird uebergeben
 * (in der App Electrons net.fetch, das den System-Proxy nutzt; in Tests ein
 * lokaler Server), damit das Modul aus einem normalen Node-Prozess testbar ist.
 *
 * Ablauf:
 *   1. manifest.json + manifest.sig vom neuesten Release laden
 *      (<Repo>/releases/latest/download/...).
 *   2. Ed25519-Signatur mit dem in die App eingebauten oeffentlichen
 *      Schluessel pruefen - ohne gueltige Signatur wird NICHTS beachtet.
 *   3. Erst beim Installieren die Datei laden (<Repo>/releases/download/<tag>/<datei>)
 *      und gegen Groesse + SHA-256 aus dem signierten Manifest pruefen.
 */
const crypto = require('crypto');
const shared = require('./update-shared');

const DEFAULT_REPOSITORY_URL = 'https://github.com/Solidgamer90/WorkFlow_Manager';
const MAX_MANIFEST_BYTES = 256 * 1024;
const MAX_SIGNATURE_BYTES = 1024;
const REQUEST_TIMEOUT_MS = 20 * 1000;
const DOWNLOAD_IDLE_TIMEOUT_MS = 60 * 1000;

function createGithubSource({ fetchFn, publicKey, fsImpl, repositoryUrl }) {
    if (typeof fetchFn !== 'function') throw new Error('fetchFn fehlt.');
    const base = String(repositoryUrl || DEFAULT_REPOSITORY_URL).replace(/\/+$/, '');

    // Einmaliger Abruf einer kleinen Datei mit Zeitlimit und Groessenobergrenze.
    async function getSmallFile(url, maxBytes) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
        try {
            const response = await fetchFn(url, { signal: controller.signal, redirect: 'follow', cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status} bei ${url}`);
            const bytes = Buffer.from(await response.arrayBuffer());
            if (bytes.length === 0 || bytes.length > maxBytes) throw new Error('Unerwartete Dateigröße bei ' + url);
            return bytes;
        } finally {
            clearTimeout(timer);
        }
    }

    // Liefern { manifest, manifestBytes } oder werfen einen Error mit lesbarer Meldung.
    const fetchLatestManifest = () => fetchManifest(`${base}/releases/latest/download`);

    // Manifest einer bestimmten Version (fuer Programme unter der Mindestversion,
    // solange die neueste Version noch auf die Admin-Freigabe wartet).
    async function fetchManifestOf(version) {
        const tag = shared.releaseTagFor(version);
        if (!shared.isSafeReleaseTag(tag)) throw new Error('Ungültiger Release-Tag: ' + tag);
        const result = await fetchManifest(`${base}/releases/download/${tag}`);
        if (result.manifest.version !== version) throw new Error(`Das Release ${tag} enthält die Version ${result.manifest.version}.`);
        return result;
    }

    async function fetchManifest(folderUrl) {
        let manifestBytes;
        let signature;
        try {
            [manifestBytes, signature] = await Promise.all([
                getSmallFile(`${folderUrl}/manifest.json`, MAX_MANIFEST_BYTES),
                getSmallFile(`${folderUrl}/manifest.sig`, MAX_SIGNATURE_BYTES)
            ]);
        } catch (err) {
            throw new Error('GitHub ist nicht erreichbar oder hat kein Update bereitgestellt: ' + (err && err.message ? err.message : err));
        }
        if (!shared.verifySignature(manifestBytes, signature.toString('utf-8'), publicKey)) {
            throw new Error('Die Signatur des Updates ist ungültig. Das Update wird nicht verwendet.');
        }
        let manifest;
        try {
            manifest = JSON.parse(manifestBytes.toString('utf-8'));
        } catch (err) {
            throw new Error('manifest.json ist nicht lesbar: ' + err.message);
        }
        return { manifest, manifestBytes };
    }

    // Laedt ein Release-Asset nach destPath und prueft Groesse + SHA-256 (aus dem
    // signierten Manifest). Bei jedem Fehler wird die Zieldatei wieder entfernt.
    async function downloadAsset({ tag, file, size, sha256, destPath }) {
        if (!shared.isSafeReleaseTag(tag)) throw new Error('Ungültiger Release-Tag: ' + tag);
        if (!shared.isSafeUpdateFileName(file)) throw new Error('Ungültiger Dateiname: ' + file);
        if (!Number.isSafeInteger(size) || size <= 0) throw new Error('Ungültige Dateigröße im Manifest.');
        const url = `${base}/releases/download/${tag}/${file}`;
        const hash = crypto.createHash('sha256');
        let received = 0;
        let out = null;
        let timer = null;
        const controller = new AbortController();
        const resetTimer = () => {
            clearTimeout(timer);
            timer = setTimeout(() => controller.abort(), DOWNLOAD_IDLE_TIMEOUT_MS);
        };
        try {
            resetTimer();
            const response = await fetchFn(url, { signal: controller.signal, redirect: 'follow', cache: 'no-store' });
            if (!response.ok) throw new Error(`HTTP ${response.status} bei ${url}`);
            if (!response.body) throw new Error('Leere Antwort von GitHub.');
            out = fsImpl.openSync(destPath, 'w');
            const reader = response.body.getReader();
            while (true) {
                const { done, value } = await reader.read();
                if (done) break;
                resetTimer();
                received += value.length;
                if (received > size) throw new Error('Die Datei ist größer als im Manifest angegeben.');
                hash.update(value);
                fsImpl.writeSync(out, value);
            }
            fsImpl.closeSync(out);
            out = null;
            if (received !== size) throw new Error(`Die Datei hat ${received} statt ${size} Bytes.`);
            if (hash.digest('hex') !== sha256) throw new Error('Die Prüfsumme der heruntergeladenen Datei stimmt nicht.');
        } catch (err) {
            try { if (out !== null) fsImpl.closeSync(out); } catch (e) { /* ignorieren */ }
            try { fsImpl.rmSync(destPath, { force: true }); } catch (e) { /* ignorieren */ }
            throw new Error('Download fehlgeschlagen: ' + (err && err.message ? err.message : err));
        } finally {
            clearTimeout(timer);
        }
    }

    return { fetchLatestManifest, fetchManifestOf, downloadAsset, repositoryUrl: base };
}

module.exports = { createGithubSource, DEFAULT_REPOSITORY_URL };
