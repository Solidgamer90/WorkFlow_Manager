// Rueckfrage beim Schliessen des Programms (X, Alt+F4, Taskleiste): Das Fenster
// fragt erst die Oberflaeche, ob etwas Ungespeichertes offen ist. Update,
// Abmelden und Herunterfahren von Windows werden nie aufgehalten.
function attachCloseGuard(win, { ipcMain, app, dialog, timeoutMs = 5000 }) {
    let allowed = false;
    let ready = false; // Oberflaeche geladen und kann antworten
    let timer = null;

    const allow = () => { allowed = true; };
    const fromWindow = (event) => !win.isDestroyed() && event.sender === win.webContents;
    const stopTimer = () => { clearTimeout(timer); timer = null; };
    const closeNow = () => {
        stopTimer();
        allow();
        if (!win.isDestroyed()) win.close();
    };

    const onReady = (event) => { if (fromWindow(event)) ready = true; };
    // Antwort der Oberflaeche: true = nichts offen bzw. geklaert, false = Rueckfrage ist sichtbar.
    const onAnswer = (event, proceed) => {
        if (!fromWindow(event)) return;
        stopTimer();
        if (proceed === true) return closeNow();
        if (win.isMinimized()) win.restore();
        win.show();
        win.focus();
    };
    ipcMain.on('app:closeGuardReady', onReady);
    ipcMain.on('app:closeAnswer', onAnswer);

    // app.quit() schliesst zuerst die Datenbanken - danach waere Speichern nicht mehr moeglich.
    app.on('before-quit', allow);
    win.on('session-end', allow);
    win.webContents.on('render-process-gone', () => { ready = false; });

    win.on('close', (event) => {
        if (allowed || !ready) return;
        event.preventDefault();
        if (timer) return;
        win.webContents.send('app:closeRequested');
        timer = setTimeout(async () => {
            const { response } = await dialog.showMessageBox(win, {
                type: 'warning', title: 'Workflow Manager', message: 'Das Programm reagiert nicht.',
                detail: 'Beim Schließen gehen ungespeicherte Änderungen verloren.',
                buttons: ['Warten', 'Trotzdem schließen'], defaultId: 0, cancelId: 0
            });
            if (timer === null) return; // Antwort kam inzwischen doch noch
            timer = null;
            if (response === 1) closeNow();
        }, timeoutMs);
    });

    win.on('closed', () => {
        stopTimer();
        ipcMain.removeListener('app:closeGuardReady', onReady);
        ipcMain.removeListener('app:closeAnswer', onAnswer);
        app.removeListener('before-quit', allow);
    });
}

module.exports = { attachCloseGuard };
