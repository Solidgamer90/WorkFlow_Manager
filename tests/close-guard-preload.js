// Vorschau-Attrappe mit echter Verbindung fuer die Rueckfrage beim Schliessen.
const { ipcRenderer } = require('electron');
require('../tools/preview/stub-preload.js');

const stub = window.electronAPI;
const closeGuard = {
    onRequest: (callback) => {
        ipcRenderer.on('app:closeRequested', () => { if (!window.frozenForTest) callback(); });
        ipcRenderer.send('app:closeGuardReady');
    },
    answer: (proceed) => ipcRenderer.send('app:closeAnswer', proceed === true)
};
window.electronAPI = new Proxy(stub, { get: (target, prop) => prop === 'closeGuard' ? closeGuard : target[prop] });
window.notifySavedForTest = () => ipcRenderer.send('test:saved');
