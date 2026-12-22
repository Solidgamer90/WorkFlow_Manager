// Workflow Manager – Copyright © 2026 Kevin Lutter. MIT-Lizenz, siehe LICENSE.
// Preload nur fuer das Meldungsfenster (notice.html, siehe chatNotice.js).
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('noticeAPI', {
    ready: () => ipcRenderer.invoke('chatNotice:ready'),
    onItems: callback => ipcRenderer.on('chatNotice:items', (event, data) => callback(data)),
    resize: height => ipcRenderer.invoke('chatNotice:resize', height),
    open: key => ipcRenderer.invoke('chatNotice:open', key),
    dismiss: () => ipcRenderer.invoke('chatNotice:dismiss')
});
