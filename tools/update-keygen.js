/**
 * Erzeugt EINMALIG das Schluesselpaar fuer signierte GitHub-Updates (Ed25519).
 *
 *   node tools/update-keygen.js
 *
 *  - Privater Schluessel: %USERPROFILE%\.workflow-manager\update-signing-key.pem
 *    (oder Pfad aus WFM_UPDATE_SIGNING_KEY). Bleibt NUR auf diesem Rechner,
 *    gehoert nie ins Repo. Unbedingt sichern (Backup)! Geht er verloren, koennen
 *    keine gueltigen GitHub-Updates mehr veroeffentlicht werden.
 *  - Oeffentlicher Schluessel: update-public-key.js im Projektordner. Wird in die
 *    App eingebaut und prueft dort die Signatur (manifest.sig).
 *
 * Bestehende Schluessel werden NIE ueberschrieben.
 */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { defaultPrivateKeyPath } = require('./update-signing-paths');

const privatePath = defaultPrivateKeyPath();
const publicModulePath = path.join(__dirname, '..', 'update-public-key.js');

if (fs.existsSync(privatePath)) {
    console.error('Es gibt bereits einen privaten Schlüssel: ' + privatePath + '\nAbbruch, um ihn nicht zu überschreiben.');
    process.exit(1);
}
if (fs.existsSync(publicModulePath)) {
    console.error('update-public-key.js existiert bereits. Abbruch, um den eingebauten Schlüssel nicht zu überschreiben.');
    process.exit(1);
}

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const privatePem = privateKey.export({ type: 'pkcs8', format: 'pem' });
const publicPem = publicKey.export({ type: 'spki', format: 'pem' });

fs.mkdirSync(path.dirname(privatePath), { recursive: true });
fs.writeFileSync(privatePath, privatePem, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
fs.writeFileSync(publicModulePath,
    '// Oeffentlicher Schluessel zur Pruefung signierter GitHub-Updates (siehe tools/update-keygen.js).\n'
    + '// Der zugehoerige private Schluessel liegt NICHT im Repo.\n'
    + 'module.exports = ' + JSON.stringify(publicPem) + ';\n', { encoding: 'utf-8', flag: 'wx' });

console.log('Privater Schlüssel: ' + privatePath + '   <- SICHERN, nie weitergeben!');
console.log('Öffentlicher Schlüssel: ' + publicModulePath + '   <- ins Repo, wird in die App eingebaut.');
