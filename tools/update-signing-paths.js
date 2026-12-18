// Ablageort des privaten Signaturschluessels (nie im Repo).
const os = require('os');
const path = require('path');

function defaultPrivateKeyPath() {
    return process.env.WFM_UPDATE_SIGNING_KEY
        || path.join(os.homedir(), '.workflow-manager', 'update-signing-key.pem');
}

module.exports = { defaultPrivateKeyPath };
