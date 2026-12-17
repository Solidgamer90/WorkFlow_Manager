// Workflow Manager – Copyright © 2026 Kevin Lutter. MIT-Lizenz, siehe LICENSE.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('startupAPI', {
    onPrompt: (callback) => ipcRenderer.on('startup:prompt', (_event, payload) => callback(payload)),
    onStatus: (callback) => ipcRenderer.on('startup:status', (_event, payload) => callback(payload)),
    respond: (id, response, values) => ipcRenderer.send('startup:promptResponse', { id, response, values }),
    notifyReady: () => ipcRenderer.send('startup:rendererReady')
});
