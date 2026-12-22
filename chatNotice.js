// Workflow Manager – Copyright © 2026 Kevin Lutter. MIT-Lizenz, siehe LICENSE.
// Eigenes Meldungsfenster unten rechts fuer neue Chatnachrichten (wie in
// UnitHub). Braucht weder Windows-Benachrichtigungen noch eine Startmenue-
// Verknuepfung. Geprueft wird im Hauptprozess: Timer im Renderer werden bei
// minimiertem oder verdecktem Fenster stark gebremst.

const path = require('path');

const NOTICE_INTERVAL_MS = 5000;
const NOTICE_WIDTH = 360;
const NOTICE_MARGIN = 12;
const NOTICE_MAX_ROWS = 3;

// Merkt, was schon gemeldet wurde und was gerade im Fenster steht. Schluessel:
// '' = Team-Chat, sonst der Kontoname des Direktchats.
function createNoticeState() {
    const visible = new Map();
    const announced = new Map(); // Schluessel -> hoechste schon gemeldete Nachricht
    let teamSeen = null;         // bis hierhin gilt der Team-Chat als bekannt
    let teamLast = 0;
    return {
        // team: alle Nachrichten; direct: je Partner nur Ungelesenes
        update({ me = '', team = [], direct = [] }) {
            let added = false;
            const put = (key, entry) => {
                if (entry.lastId > (announced.get(key) || 0)) {
                    announced.set(key, entry.lastId);
                    visible.set(key, entry);
                    added = true;
                } else if (visible.has(key)) {
                    visible.set(key, entry);
                }
            };
            teamLast = team.length ? team[team.length - 1].id : 0;
            // Beim Start Vorhandenes im Team-Chat nicht melden.
            if (teamSeen === null) teamSeen = teamLast;
            const fresh = team.filter(m => m.id > teamSeen && m.kuerzel !== me);
            if (fresh.length) {
                const latest = fresh[fresh.length - 1];
                put('', { key: '', label: 'Team-Chat', from: latest.kuerzel, message: latest.message, count: fresh.length, lastId: latest.id });
            } else {
                visible.delete('');
            }
            const partners = new Set(direct.map(row => row.partner));
            [...visible.keys()].forEach(key => { if (key && !partners.has(key)) visible.delete(key); });
            direct.forEach(row => put(row.partner, {
                key: row.partner, label: row.partner, from: '', message: row.message, count: row.unread, lastId: row.lastId
            }));
            return { added };
        },
        // Chat wird gerade angesehen oder wurde aus der Meldung geoeffnet.
        viewed(key) {
            visible.delete(key);
            if (key === '' && teamSeen !== null) teamSeen = teamLast;
        },
        // Die Oberflaeche kennt den Lesestand des Team-Chats genauer (auch wenn
        // das Fenster schon wieder zu ist).
        seenTeam(id) {
            if (teamSeen === null || !(id > teamSeen)) return;
            teamSeen = id;
            if (visible.has('') && visible.get('').lastId <= id) visible.delete('');
        },
        dismiss() {
            visible.clear();
            if (teamSeen !== null) teamSeen = teamLast;
        },
        list: () => [...visible.values()].sort((a, b) => b.lastId - a.lastId)
    };
}

// load() liefert { me, team, direct }, { off: true } (Chat abgeschaltet) oder
// null (gerade nicht lesbar).
function createChatNotice({ electron, BrowserWindow, ipcMain, appDir, load, isEnabled, isDark, preventShortcuts }) {
    const state = createNoticeState();
    let mainWindow = null;
    let noticeWindow = null;
    let timer = null;
    let checking = false;
    let lastSent = '';
    let view = { open: false, tab: '' };

    const alive = win => !!win && !win.isDestroyed();
    const payload = () => {
        const all = state.list();
        return { items: all.slice(0, NOTICE_MAX_ROWS), more: Math.max(0, all.length - NOTICE_MAX_ROWS), total: all.length };
    };

    function closeWindow() {
        if (alive(noticeWindow)) noticeWindow.destroy();
        noticeWindow = null;
        lastSent = '';
    }

    function place(height) {
        const area = electron.screen.getPrimaryDisplay().workArea;
        const h = Math.min(Math.max(Math.ceil(height) || 120, 80), area.height - 2 * NOTICE_MARGIN);
        noticeWindow.setBounds({
            x: area.x + area.width - NOTICE_WIDTH - NOTICE_MARGIN,
            y: area.y + area.height - h - NOTICE_MARGIN,
            width: NOTICE_WIDTH,
            height: h
        });
    }

    // Wer den Chat gerade vor sich hat, braucht keine Meldung dazu.
    function dropViewed() {
        if (alive(mainWindow) && view.open && mainWindow.isFocused()) state.viewed(view.tab);
    }

    function render() {
        const data = payload();
        if (!isEnabled() || data.total === 0) return closeWindow();
        const signature = JSON.stringify(data);
        if (alive(noticeWindow)) {
            if (signature !== lastSent) noticeWindow.webContents.send('chatNotice:items', data);
            lastSent = signature;
            return;
        }
        // focusable: false - wer gerade woanders tippt, tippt weiter.
        noticeWindow = new BrowserWindow({
            width: NOTICE_WIDTH,
            height: 140,
            show: false,
            frame: false,
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            skipTaskbar: true,
            alwaysOnTop: true,
            focusable: false,
            title: 'Workflow Manager - Meldung',
            webPreferences: {
                preload: path.join(appDir, 'notice-preload.js'),
                contextIsolation: true,
                nodeIntegration: false,
                devTools: false
            }
        });
        if (preventShortcuts) preventShortcuts(noticeWindow);
        noticeWindow.on('closed', () => { noticeWindow = null; lastSent = ''; });
        noticeWindow.loadFile(path.join(appDir, 'notice.html'), isDark() ? { query: { theme: 'dark' } } : undefined);
    }

    async function check() {
        if (checking || !alive(mainWindow)) return;
        checking = true;
        try {
            const data = await load();
            if (!data || !alive(mainWindow)) return;
            if (data.off) return closeWindow();
            // Auch abgeschaltet mitzaehlen, sonst kaeme beim Einschalten Altes hoch.
            const { added } = state.update(data);
            if (!isEnabled()) {
                state.dismiss();
                return closeWindow();
            }
            dropViewed();
            render();
            if (added && state.list().length && !mainWindow.isFocused()) mainWindow.flashFrame(true);
        } catch (err) {
            console.error('[Chat-Meldung]', err);
        } finally {
            checking = false;
        }
    }

    function showMainWindow() {
        if (!alive(mainWindow)) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.moveTop();
        mainWindow.focus();
    }

    const fromNotice = event => alive(noticeWindow) && event.sender === noticeWindow.webContents;

    // Die Seite meldet sich fertig bzw. nach jedem Zeichnen mit ihrer Hoehe.
    ipcMain.handle('chatNotice:ready', event => {
        if (!fromNotice(event)) return null;
        const data = payload();
        lastSent = JSON.stringify(data);
        return data;
    });
    ipcMain.handle('chatNotice:resize', (event, height) => {
        if (!fromNotice(event)) return;
        place(height);
        if (!noticeWindow.isVisible()) noticeWindow.showInactive();
    });
    ipcMain.handle('chatNotice:dismiss', event => {
        if (!fromNotice(event)) return;
        state.dismiss();
        closeWindow();
    });
    ipcMain.handle('chatNotice:open', (event, key) => {
        if (!fromNotice(event)) return;
        const item = state.list().find(entry => entry.key === key);
        if (!item) return;
        state.viewed(item.key);
        showMainWindow();
        if (alive(mainWindow)) mainWindow.webContents.send('chatNotice:openChat', item.key);
        render();
    });

    return {
        check,
        // Die Oberflaeche meldet, welchen Chat sie gerade zeigt.
        setView(next) {
            view = { open: !!(next && next.open), tab: String((next && next.tab) || '') };
            state.seenTeam(Number(next && next.teamSeen) || 0);
            if (!alive(mainWindow)) return;
            dropViewed();
            if (alive(noticeWindow)) render();
        },
        // Mit dem Hauptfenster starten und enden - ein offenes Meldungsfenster
        // wuerde das Programm sonst nach dem Schliessen weiterlaufen lassen.
        start(win) {
            clearInterval(timer);
            mainWindow = win;
            win.on('focus', () => {
                win.flashFrame(false);
                dropViewed();
                if (alive(noticeWindow)) render();
            });
            win.on('closed', () => {
                clearInterval(timer);
                timer = null;
                mainWindow = null;
                closeWindow();
            });
            win.webContents.once('did-finish-load', () => {
                setTimeout(check, 1500);
                timer = setInterval(check, NOTICE_INTERVAL_MS);
            });
        }
    };
}

module.exports = { createChatNotice, createNoticeState };
