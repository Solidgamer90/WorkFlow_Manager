// Preload fuer tests/lead-role.js: Vorschau-Beispieldaten, angemeldet als Teamleitung.
require('../tools/preview/stub-preload.js');
const stub = window.electronAPI;
window.leadCalls = [];
window.electronAPI = new Proxy({}, { get: (t, p) => {
    if (p === 'getSession') return async () => ({ success: true, data: { username: 'vorschau', canWrite: true, isAdmin: false, isLead: true, leadActive: true, rightsConfirmed: true } });
    if (p === 'leadSetActive') return async (active) => { window.leadCalls.push(active); return { success: true }; };
    return stub[p];
} });
