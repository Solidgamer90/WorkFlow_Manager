// Reine Leserechte: alles lesbar, nichts tippen, Status nicht oeffnen, Kanban-Karten nicht ziehen.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const path = require('node:path');

app.whenReady().then(async () => {
    let code = 0;
    try {
        const win = new BrowserWindow({ width: 1400, height: 900, show: false, webPreferences: { preload: path.join(__dirname, 'read-only-preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false } });
        await win.loadFile(path.join(__dirname, '..', 'workflow-manager.html'));
        const state = await win.webContents.executeJavaScript(`(async () => {
            const $ = id => document.getElementById(id), sleep = ms => new Promise(r => setTimeout(r, ms));
            await sleep(1200);
            $('termsModal').classList.add('hidden');
            await performLoadDataset((await window.electronAPI.db.getAllBarcodes()).data[0]);
            // Alle Felder "frei" - auch dann darf nichts beschreibbar werden
            Object.values(stammdatenFieldSettings).forEach(s => s.requiresAdmin = false);
            updateAdminLevelUI();
            selectEntry(currentDataset.eintraege[0].id); await sleep(300);
            const open = [...STAMMDATEN_FIELD_MAP.map(f => f.id), 'edit_title', 'edit_text', 'edit_status', 'edit_role_master', 'edit_role_slave'].filter(id => $(id) && !$(id).disabled && !$(id).readOnly);
            // Lesen, markieren, kopieren: Textfelder duerfen nicht "disabled" sein
            const unselectable = [...STAMMDATEN_FIELD_MAP.map(f => f.id), 'edit_title', 'edit_text'].filter(id => {
                const el = $(id);
                if (!el || !el.offsetParent) return false;
                el.value = 'Testtext'; el.focus(); el.select();
                return el.disabled || el.selectionEnd - el.selectionStart !== 8;
            });
            const pills = [...document.querySelectorAll('select[data-quick-status-id]')];
            const listPills = [pills.length > 0, pills.every(s => s.disabled)];
            // Hell und dunkel: gesperrte Felder passen zum Design
            const colors = () => [...new Set(['field_feld1', 'edit_title', 'edit_text'].map(id => getComputedStyle($(id)).backgroundColor))];
            const wasDark = document.body.classList.contains('dark');
            document.body.classList.remove('dark'); const light = colors();
            document.body.classList.add('dark'); await sleep(400); const dark = colors();
            document.body.classList.toggle('dark', wasDark);
            const saveIds = ['saveStammdatenBtn', 'saveEntryBtn', 'attachFileBtn', 'attachDropHint'];
            const isVisible = id => !!$(id).offsetParent;
            const saveShown = saveIds.filter(isVisible);
            // Mit Admin-Kennwort sind sie da, danach wieder weg
            onAdminLevelActivated(); const saveAdmin = saveIds.filter(isVisible).length;
            onAdminLevelDeactivated(); const saveAfter = saveIds.filter(isVisible);
            timeTrackingEnabled = true; applyTimeTrackingUI();
            const timesButton = !$('myTimesBtn').classList.contains('hidden');
            const historyButton = !$('globalActivityBtn').classList.contains('hidden');
            // Kein Verlauf, auch nicht in der Reiter-Ansicht; Anhaenge bleiben
            setEntriesViewMode('list');
            const history = ['latestActivityBar', 'sideHistorySection', 'stammdatenHistoryBtn', 'exportHistoryRow'];
            const visibleHistory = () => history.filter(id => getComputedStyle($(id)).display !== 'none');
            applyDetailSideLayout('tabs'); setDetailSideTab('history');
            const historyShown = [...visibleHistory(), ...(isVisible('attachmentsDropZone') ? [] : ['Anhaenge fehlen']), ...(document.querySelector('#detailSidePanel .side-header').offsetParent ? ['Reiter'] : [])];
            applyDetailSideLayout('stacked');
            setEntriesViewMode('kanban'); await sleep(300);
            const cards = [...document.querySelectorAll('[data-kanban-dropzone] > div')];
            // Drucken: erst mit der Einstellung gesperrt, je Knopf einzeln; mit Admin-Kennwort wieder da
            setEntriesViewMode('list'); await sleep(200);
            const printIds = ['exportBtn', 'centralPrintBtn'], print = [], toasts = []; showToast = t => toasts.push(t);
            const stub = window.electronAPI, rights = { ...roleRights }; let report = {};
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'getConfig' ? async () => ({ ...(await stub.getConfig()), roleRights: { ...rights, ...report }, reportSettings: { centralEnabled: true } }) : stub[p] });
            for (report of [{}, { print: 'write' }, { centralPrint: 'write' }, { print: 'write', centralPrint: 'write' }]) { await refreshReportSettings(); print.push(printIds.filter(isVisible)); }
            await openExportOptions(); await openExportOptions(true); print.push([!$('exportOptionsModal').classList.contains('hidden'), [...toasts]]);
            onAdminLevelActivated(); print.push(printIds.filter(isVisible)); onAdminLevelDeactivated(); print.push(printIds.filter(isVisible));
            return { print, saveShown, saveAdmin, saveAfter, timesButton, historyButton, historyShown, light, dark, open, unselectable, listPills, kanban: [cards.length > 0, cards.every(c => !c.draggable)] };
        })()`);
        assert.deepEqual(state, { print: [['exportBtn', 'centralPrintBtn'], ['centralPrintBtn'], ['exportBtn'], [], [false, Array(2).fill('Dafür sind mindestens Schreibrechte nötig.')], ['exportBtn', 'centralPrintBtn'], []], saveShown: [], saveAdmin: 4, saveAfter: [], timesButton: false, historyButton: false, historyShown: [], light: ['rgb(243, 244, 246)'], dark: ['rgb(42, 56, 76)'], open: [], unselectable: [], listPills: [true, true], kanban: [true, true] });
        console.log('PASS: Nur Leserechte - Felder, Status und Kanban gesperrt');
    } catch (err) { console.error(err); code = 1; }
    app.exit(code);
});
