// WorkFlow Manager – Copyright © 2026 Solidgamer90. MIT-Lizenz, siehe LICENSE.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
    getConfig: () => ipcRenderer.invoke('config:get'),
    getUsername: () => ipcRenderer.invoke('system:getUsername'),
    checkTermsAccepted: () => ipcRenderer.invoke('terms:check'),
    acceptTerms: () => ipcRenderer.invoke('terms:accept'),
    setReportSettings: (settings) => ipcRenderer.invoke('config:setReportSettings', settings),
    setHeaderInfo: (text) => ipcRenderer.invoke('config:setHeaderInfo', text),
    setChatEnabled: (enabled) => ipcRenderer.invoke('config:setChatEnabled', enabled),
    setUpdateSource: (source) => ipcRenderer.invoke('config:setUpdateSource', source),
    setMultiCopyRequiresAdmin: (requiresAdmin) => ipcRenderer.invoke('config:setMultiCopyRequiresAdmin', requiresAdmin),
    getMultiCopyRequiresAdmin: () => ipcRenderer.invoke('config:getMultiCopyRequiresAdmin'),
    setMasterStatusRequiresAdmin: (requiresAdmin) => ipcRenderer.invoke('config:setMasterStatusRequiresAdmin', requiresAdmin),
    getMasterStatusRequiresAdmin: () => ipcRenderer.invoke('config:getMasterStatusRequiresAdmin'),
    setHideMasterEntries: (hide) => ipcRenderer.invoke('config:setHideMasterEntries', hide),
    getHideMasterEntries: () => ipcRenderer.invoke('config:getHideMasterEntries'),
    setHideMasterHistory: (hide) => ipcRenderer.invoke('config:setHideMasterHistory', hide),
    getHideMasterHistory: () => ipcRenderer.invoke('config:getHideMasterHistory'),
    setMasterStatusWindowEnabled: (enabled) => ipcRenderer.invoke('config:setMasterStatusWindowEnabled', enabled),
    getMasterStatusWindowEnabled: () => ipcRenderer.invoke('config:getMasterStatusWindowEnabled'),
    setBackupEnabled: (enabled) => ipcRenderer.invoke('config:setBackupEnabled', enabled),
    setBackupIntervalDays: (days) => ipcRenderer.invoke('config:setBackupIntervalDays', days),
    setBackupRetentionDays: (days) => ipcRenderer.invoke('config:setBackupRetentionDays', days),
    adminLogin: (password) => ipcRenderer.invoke('admin:login', password),
    adminLock: () => ipcRenderer.invoke('admin:lock'),
    adminAutoUnlock: () => ipcRenderer.invoke('admin:autoUnlock'),
    leadSetActive: (active) => ipcRenderer.invoke('lead:setActive', active),
    setTimeTrackingMode: (mode) => ipcRenderer.invoke('config:setTimeTrackingMode', mode),
    setTimeTrackingManualTimestamp: (enabled) => ipcRenderer.invoke('config:setTimeTrackingManualTimestamp', enabled),
    setTimeTrackingManualOnly: (enabled) => ipcRenderer.invoke('config:setTimeTrackingManualOnly', enabled),
    time: {
        // Eigene Zeiten - fuer jeden Nutzer verfuegbar
        getOwnForEntry: (entryId) => ipcRenderer.invoke('time:getOwnForEntry', entryId),
        setOwnForEntry: (entryId, minutes) => ipcRenderer.invoke('time:setOwnForEntry', { entryId, minutes }),
        getOwnEntries: (periodId) => ipcRenderer.invoke('time:getOwnEntries', periodId),
        getOwnEntriesInRange: (fromIso, toIso) => ipcRenderer.invoke('time:getOwnEntriesInRange', { fromIso, toIso }),
        updateOwnEntry: (id, minutes) => ipcRenderer.invoke('time:updateOwnEntry', { id, minutes }),
        // Einzelbuchungen je Arbeitsschritt (seit 3.44.0, Testphase)
        getOwnBookingsForEntry: (entryId) => ipcRenderer.invoke('time:getOwnBookingsForEntry', entryId),
        addOwnBooking: (entryId, minutes, workAt) => ipcRenderer.invoke('time:addOwnBooking', { entryId, minutes, workAt }),
        updateOwnBooking: (id, minutes, workAt) => ipcRenderer.invoke('time:updateOwnBooking', { id, minutes, workAt }),
        deleteOwnBooking: (id) => ipcRenderer.invoke('time:deleteOwnBooking', id),
        getOwnBookingsInRange: (fromIso, toIso) => ipcRenderer.invoke('time:getOwnBookingsInRange', { fromIso, toIso }),
        getOwnBookingsForPeriod: (periodId) => ipcRenderer.invoke('time:getOwnBookingsForPeriod', periodId),
        // Zeiten anderer Nutzer im Fenster "Zeiten" (nur Admin Level, nur lesend)
        listUsers: () => ipcRenderer.invoke('time:listUsers'),
        getUserEntries: (username, periodId) => ipcRenderer.invoke('time:getUserEntries', { username, periodId }),
        getUserBookingsInRange: (username, fromIso, toIso) => ipcRenderer.invoke('time:getUserBookingsInRange', { username, fromIso, toIso }),
        getUserBookingsForPeriod: (username, periodId) => ipcRenderer.invoke('time:getUserBookingsForPeriod', { username, periodId }),
        listPeriods: () => ipcRenderer.invoke('time:listPeriods'),
        // Admin-Sichten - main.js prueft zusaetzlich serverseitig auf aktives
        // Admin Level (siehe adminSessionUnlocked dort)
        getSummary: (periodId) => ipcRenderer.invoke('time:getSummary', periodId),
        getAllEntries: (periodId, username) => ipcRenderer.invoke('time:getAllEntries', { periodId, username }),
        adminUpdateEntry: (id, minutes) => ipcRenderer.invoke('time:adminUpdateEntry', { id, minutes }),
        adminDeleteEntry: (id) => ipcRenderer.invoke('time:adminDeleteEntry', id),
        getTotalForEntries: (entryIds) => ipcRenderer.invoke('time:getTotalForEntries', entryIds),
        getEntryBookings: (entryId, onlyCurrentPeriod) => ipcRenderer.invoke('time:getEntryBookings', { entryId, onlyCurrentPeriod }),
        closePeriod: (newName) => ipcRenderer.invoke('time:closePeriod', newName),
        deletePeriod: (periodId) => ipcRenderer.invoke('time:deletePeriod', periodId),
        exportCsv: (periodId, mode) => ipcRenderer.invoke('time:exportCsv', { periodId, mode })
    },
    adminChangePassword: (newPassword) => ipcRenderer.invoke('admin:changePassword', newPassword),
    changeDataDir: () => ipcRenderer.invoke('settings:changeDataDir'),
    setBarcodeMirrorField: (field) => ipcRenderer.invoke('config:setBarcodeMirrorField', field),
    templates: {
        list: () => ipcRenderer.invoke('templates:list'),
        read: (id) => ipcRenderer.invoke('templates:read', id),
        save: (payload) => ipcRenderer.invoke('templates:save', payload),
        delete: (id) => ipcRenderer.invoke('templates:delete', id),
        pickFiles: () => ipcRenderer.invoke('templates:pickFiles'),
        export: (payload) => ipcRenderer.invoke('templates:export', payload)
    },
    getUiPrefs: () => ipcRenderer.invoke('settings:getUiPrefs'),
    setUiPref: (key, value) => ipcRenderer.invoke('settings:setUiPref', { key, value }),
    getReleaseInfo: () => ipcRenderer.invoke('app:getReleaseInfo'),
    getThirdPartyNotices: () => ipcRenderer.invoke('app:getThirdPartyNotices'),
    openSourceRepository: () => ipcRenderer.invoke('app:openSourceRepository'),
    openManual: () => ipcRenderer.invoke('app:openManual'),
    checkUpdateStatus:() => ipcRenderer.invoke('update:checkStatus'),
    installUpdate: () => ipcRenderer.invoke('update:install'),
    getLastUpdateFailure: () => ipcRenderer.invoke('update:getLastFailure'),
    exportDatabaseCsv: (includeAttachments) => ipcRenderer.invoke('db:exportAllCsv', { includeAttachments: !!includeAttachments }),
    exportPdf: (barcode, appVersion, appAuthor, options) => ipcRenderer.invoke('export:pdf', { barcode, appVersion, appAuthor, options }),
    previewReport: (barcode, appVersion, appAuthor, options) => ipcRenderer.invoke('export:preview', { barcode, appVersion, appAuthor, options }),
    printDataset: (barcode, appVersion, appAuthor, options) => ipcRenderer.invoke('export:print', { barcode, appVersion, appAuthor, options }),

    // Statischer Wert (kein IPC-Aufruf noetig) fuer das "Über"-Modal - preload.js
    // laeuft selbst in einem Node-Kontext, "process" steht hier direkt zur
    // Verfuegung und aendert sich waehrend der Laufzeit nicht.
    versions: {
        node: process.versions.node,
        electron: process.versions.electron,
        chrome: process.versions.chrome,
        platform: process.platform,
        arch: process.arch
    },

    // Alle db.*-Aufrufe geben { success, data } bzw. { success: false, error } zurück
    // (siehe safeDbCall in main.js) - der Renderer muss also result.success prüfen.
    db: {
        getDataset: (barcode) => ipcRenderer.invoke('db:getDataset', barcode),
        ping: () => ipcRenderer.invoke('db:ping'),
        getEntryById: (id) => ipcRenderer.invoke('db:getEntryById', id),
        getAllDatasets: () => ipcRenderer.invoke('db:getAllDatasets'),
        getMeasurementTemplates: () => ipcRenderer.invoke('db:getMeasurementTemplates'),
        getMeasurementReport: (filter) => ipcRenderer.invoke('db:getMeasurementReport', filter),
        exportMeasurementsCsv: (filter) => ipcRenderer.invoke('db:exportMeasurementsCsv', filter),
        getAllBarcodes: (options) => ipcRenderer.invoke('db:getAllBarcodes', options),
        setDatasetsArchived: (barcodes, archived) => ipcRenderer.invoke('db:setDatasetsArchived', { barcodes, archived }),
        followRename: (barcode, marker) => ipcRenderer.invoke('db:followRename', { barcode, marker }),
        saveStammdaten: (payload) => ipcRenderer.invoke('db:saveStammdaten', payload),
        deleteDataset: (barcode) => ipcRenderer.invoke('db:deleteDataset', barcode),
        renameBarcode: (oldBarcode, newBarcode) => ipcRenderer.invoke('db:renameBarcode', { oldBarcode, newBarcode }),
        deleteAllEntriesForBarcode: (barcode) => ipcRenderer.invoke('db:deleteAllEntriesForBarcode', barcode),
        addEntry: (payload) => ipcRenderer.invoke('db:addEntry', payload),
        updateEntry: (payload) => ipcRenderer.invoke('db:updateEntry', payload),
        getStatusHistory: (entryId) => ipcRenderer.invoke('db:getStatusHistory', entryId),
        addStatusHistory: (payload) => ipcRenderer.invoke('db:addStatusHistory', payload),
        updateEntryTargetMinutes: (payload) => ipcRenderer.invoke('db:updateEntryTargetMinutes', payload),
        getStammdatenHistory: (barcode) => ipcRenderer.invoke('db:getStammdatenHistory', barcode),
        getLatestActivityForBarcode: (barcode) => ipcRenderer.invoke('db:getLatestActivityForBarcode', barcode),
        addStammdatenHistory: (payload) => ipcRenderer.invoke('db:addStammdatenHistory', payload),
        deleteEntry: (id) => ipcRenderer.invoke('db:deleteEntry', id),
        discardNewEntry: (id) => ipcRenderer.invoke('db:discardNewEntry', id),
        reorderEntries: (orderedIds) => ipcRenderer.invoke('db:reorderEntries', orderedIds),
        importEntries: (payload) => ipcRenderer.invoke('db:importEntries', payload),
        replaceEntriesWithImport: (payload) => ipcRenderer.invoke('db:replaceEntriesWithImport', payload),
        getStatusOptions: () => ipcRenderer.invoke('db:getStatusOptions'),
        addStatusOption: (payload) => ipcRenderer.invoke('db:addStatusOption', payload),
        renameStatus: (id, newName) => ipcRenderer.invoke('db:renameStatus', { id, newName }),
        deleteStatusOption: (id) => ipcRenderer.invoke('db:deleteStatusOption', id),
        getGlobalActivity: () => ipcRenderer.invoke('db:getGlobalActivity'),
        updateStatusAppearance: (payload) => ipcRenderer.invoke('db:updateStatusAppearance', payload),
        updateStatusFlags: (payload) => ipcRenderer.invoke('db:updateStatusFlags', payload),
        setMasterDoneStatus: (id, enabled) => ipcRenderer.invoke('db:setMasterDoneStatus', { id, enabled }),
        setStatusShowInMasterHistory: (id, enabled) => ipcRenderer.invoke('db:setStatusShowInMasterHistory', { id, enabled }),
        setStatusVisibility: (payload) => ipcRenderer.invoke('db:setStatusVisibility', payload),
        getMasterStatusEntries: () => ipcRenderer.invoke('db:getMasterStatusEntries'),
        getStammdatenFieldSettings: () => ipcRenderer.invoke('db:getStammdatenFieldSettings'),
        updateStammdatenFieldSettings: (settings) => ipcRenderer.invoke('db:updateStammdatenFieldSettings', settings),
        getTitleMarker: () => ipcRenderer.invoke('db:getTitleMarker'),
        setTitleMarker: (marker) => ipcRenderer.invoke('db:setTitleMarker', marker),
        getDetailFields: () => ipcRenderer.invoke('db:getDetailFields'),
        updateDetailFields: (fields) => ipcRenderer.invoke('db:updateDetailFields', fields)
    },

    trash: {
        list: () => ipcRenderer.invoke('trash:list'),
        count: () => ipcRenderer.invoke('trash:count'),
        findByBarcode: (barcode) => ipcRenderer.invoke('trash:findByBarcode', barcode),
        restore: (id) => ipcRenderer.invoke('trash:restore', id),
        purge: (id) => ipcRenderer.invoke('trash:purge', id)
    },

    attachments: {
        list: (entryId) => ipcRenderer.invoke('attachments:list', entryId),
        add: (payload) => ipcRenderer.invoke('attachments:add', payload),
        delete: (id) => ipcRenderer.invoke('attachments:delete', id),
        findOrphaned: () => ipcRenderer.invoke('attachments:findOrphaned'),
        deleteOrphaned: (fileNames) => ipcRenderer.invoke('attachments:deleteOrphaned', fileNames),
        findMissing: () => ipcRenderer.invoke('attachments:findMissing'),
        open: (id) => ipcRenderer.invoke('attachments:open', id),
        getData: (id) => ipcRenderer.invoke('attachments:getData', id)
    },

    // Team-Chat (BETA)
    chat: {
        list: (payload) => ipcRenderer.invoke('chat:list', payload),
        users: () => ipcRenderer.invoke('chat:users'),
        markRead: (payload) => ipcRenderer.invoke('chat:markRead', payload),
        deleteDirect: (payload) => ipcRenderer.invoke('chat:deleteDirect', payload),
        getNotice: () => ipcRenderer.invoke('chat:getNotice'),
        setNotice: (enabled) => ipcRenderer.invoke('chat:setNotice', enabled),
        viewing: (view) => ipcRenderer.invoke('chat:viewing', view),
        onNoticeOpen: (callback) => ipcRenderer.on('chatNotice:openChat', (event, key) => callback(key)),
        send: (payload) => ipcRenderer.invoke('chat:send', payload),
        clear: () => ipcRenderer.invoke('chat:clear')
    },

    // Sitzung des eingeloggten Kontos (seit 3.29.0)
    getSession: () => ipcRenderer.invoke('session:getInfo'),
    logout: () => ipcRenderer.invoke('session:logout'),

    // Rueckfrage beim Schliessen des Programms (siehe closeGuard.js)
    closeGuard: {
        onRequest: (callback) => {
            ipcRenderer.on('app:closeRequested', () => callback());
            ipcRenderer.send('app:closeGuardReady');
        },
        answer: (proceed) => ipcRenderer.send('app:closeAnswer', proceed === true)
    },

    // Nutzerkonten (seit 3.29.0, ersetzt die alte Schreibrechte-Liste)
    accounts: {
        list: () => ipcRenderer.invoke('accounts:list'),
        create: (username, password) => ipcRenderer.invoke('accounts:create', { username, password }),
        resetPassword: (username, password) => ipcRenderer.invoke('accounts:resetPassword', { username, password }),
        setCanWrite: (username, canWrite) => ipcRenderer.invoke('accounts:setCanWrite', { username, canWrite }),
        setIsAdmin: (username, isAdmin) => ipcRenderer.invoke('accounts:setIsAdmin', { username, isAdmin }),
        setIsLead: (username, isLead) => ipcRenderer.invoke('accounts:setIsLead', { username, isLead }),
        delete: (username) => ipcRenderer.invoke('accounts:delete', username)
    },
    changeOwnPassword: (oldPassword, newPassword) => ipcRenderer.invoke('account:changeOwnPassword', { oldPassword, newPassword }),

    // Anmeldeliste / Online-Status (Admin Bereich, USERS.sqlite)
    users: {
        list: () => ipcRenderer.invoke('users:list')
    },

    // Automatisches Backup (Admin Bereich)
    backup: {
        list: () => ipcRenderer.invoke('backup:list'),
        runNow: () => ipcRenderer.invoke('backup:runNow'),
        redundantStatus: () => ipcRenderer.invoke('backup:redundantStatus'),
        setRedundantEnabled: (enabled) => ipcRenderer.invoke('backup:setRedundantEnabled', enabled),
        chooseRedundantPath: () => ipcRenderer.invoke('backup:chooseRedundantPath')
    }
});
