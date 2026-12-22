// Vorschau-Attrappe, aber der Chat laeuft ueber die echten Handler aus main.js.
const { ipcRenderer } = require('electron');
require('../tools/preview/stub-preload.js');

const stub = window.electronAPI;
const call = (channel) => (payload) => ipcRenderer.invoke(channel, payload);
const chat = Object.fromEntries(['list', 'send', 'users', 'markRead', 'deleteDirect', 'clear'].map(n => [n, call(`chat:${n}`)]));
chat.viewing = async () => {};
chat.onNoticeOpen = () => {};
chat.getNotice = async () => ({ success: true, data: true });
window.electronAPI = new Proxy(stub, { get: (target, prop) => prop === 'chat' ? chat : target[prop] });
window.createAccountForTest = call('accounts:create');
