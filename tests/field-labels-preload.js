// Preload fuer tests/field-labels.js: alles kommt aus den Beispieldaten des
// Vorschau-Werkzeugs, ausser den Stammdaten (Feld-Einstellungen, Datensatz,
// Liste, Verlauf) - die laufen ueber ipcRenderer gegen eine ECHTE Datenbank.
require('../tools/preview/stub-preload.js');
const { ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);
const real = {
    getStammdatenFieldSettings: () => invoke('test:getStammdatenFieldSettings'),
    updateStammdatenFieldSettings: (settings) => invoke('test:updateStammdatenFieldSettings', settings),
    getAllDatasets: () => invoke('test:getAllDatasets'),
    getDataset: (barcode) => invoke('test:getDataset', barcode),
    saveStammdaten: (payload) => invoke('test:saveStammdaten', payload),
    addStammdatenHistory: (payload) => invoke('test:addStammdatenHistory', payload),
    getStammdatenHistory: (barcode) => invoke('test:getStammdatenHistory', barcode)
};

const stub = window.electronAPI;
window.electronAPI = new Proxy(stub, {
    get(target, prop) {
        if (prop === 'db') {
            return new Proxy(target.db, { get: (t, p) => (p in real ? real[p] : t[p]) });
        }
        return target[prop];
    }
});
