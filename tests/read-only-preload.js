// Preload fuer tests/read-only.js: Vorschau-Beispieldaten, angemeldet mit reinen Leserechten.
require('../tools/preview/stub-preload.js');
const stub = window.electronAPI;
window.electronAPI = new Proxy({}, { get: (t, p) => {
    if (p === 'getSession') return async () => ({ success: true, data: { username: 'vorschau', canWrite: false, isAdmin: false, isLead: false, rightsConfirmed: true } });
    return stub[p];
} });
