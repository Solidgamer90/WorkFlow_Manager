// Preload fuer tests/time-bookings-e2e.js: alles ausser der Zeiterfassung kommt
// aus den Beispieldaten des Vorschau-Werkzeugs, die Zeiterfassung laeuft ueber
// ipcRenderer gegen die ECHTEN main.js-Handler und eine echte Datenbank.
require('../tools/preview/stub-preload.js');
const { ipcRenderer } = require('electron');

const invoke = (channel, payload) => ipcRenderer.invoke(channel, payload);
const realTime = {
    getOwnEntries: (periodId) => invoke('time:getOwnEntries', periodId),
    updateOwnEntry: (id, minutes) => invoke('time:updateOwnEntry', { id, minutes }),
    listPeriods: () => invoke('time:listPeriods'),
    getTotalForEntries: (entryIds) => invoke('time:getTotalForEntries', entryIds),
    getEntryBookings: (entryId, onlyCurrentPeriod) => invoke('time:getEntryBookings', { entryId, onlyCurrentPeriod }),
    getOwnBookingsForEntry: (entryId) => invoke('time:getOwnBookingsForEntry', entryId),
    addOwnBooking: (entryId, minutes, workAt) => invoke('time:addOwnBooking', { entryId, minutes, workAt }),
    updateOwnBooking: (id, minutes, workAt) => invoke('time:updateOwnBooking', { id, minutes, workAt }),
    deleteOwnBooking: (id) => invoke('time:deleteOwnBooking', id),
    getOwnBookingsInRange: (fromIso, toIso) => invoke('time:getOwnBookingsInRange', { fromIso, toIso }),
    getOwnBookingsForPeriod: (periodId) => invoke('time:getOwnBookingsForPeriod', periodId),
    getUserBookingsForPeriod: (username, periodId) => invoke('time:getUserBookingsForPeriod', { username, periodId }),
    exportCsv: (periodId, mode) => invoke('time:exportCsv', { periodId, mode }),
    listUsers: () => invoke('time:listUsers'),
    getUserEntries: (username, periodId) => invoke('time:getUserEntries', { username, periodId }),
    getUserBookingsInRange: (username, fromIso, toIso) => invoke('time:getUserBookingsInRange', { username, fromIso, toIso })
};

const stub = window.electronAPI;
window.electronAPI = new Proxy(stub, {
    get(target, prop) {
        if (prop === 'time') {
            return new Proxy(target.time, { get: (t, p) => (p in realTime ? realTime[p] : t[p]) });
        }
        if (prop === 'setTimeTrackingManualTimestamp') {
            return (enabled) => invoke('config:setTimeTrackingManualTimestamp', enabled);
        }
        return target[prop];
    }
});
