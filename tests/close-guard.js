// Rueckfrage beim Schliessen des Programms: echtes closeGuard.js und echte Oberflaeche.
const { app, BrowserWindow, ipcMain } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { attachCloseGuard } = require('../closeGuard');

const ROOT = path.join(__dirname, '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wm-close-guard-test-'));
app.setPath('userData', path.join(dir, 'userData'));
app.on('window-all-closed', () => { /* der Test beendet sich selbst */ });

const wait = (ms) => new Promise(r => setTimeout(r, ms));
let passed = 0;
const test = async (name, fn) => { await fn(); passed++; console.log(`PASS: ${name}`); };

app.whenReady().then(async () => {
    let exitCode = 0, win, dialogs = 0, dialogAnswer = 0;
    const dialog = { showMessageBox: async () => { dialogs++; return { response: dialogAnswer }; } };
    const page = (code) => win.webContents.executeJavaScript(`(async () => { const $ = id => document.getElementById(id); ${code} })()`);
    const open = async () => {
        win = new BrowserWindow({ width: 1400, height: 900, show: false,
            webPreferences: { preload: path.join(__dirname, 'close-guard-preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false } });
        win.show = () => {}; win.focus = () => {}; // im Test kein Fenster aufblitzen lassen
        attachCloseGuard(win, { ipcMain, app, dialog, timeoutMs: 400 });
        await win.loadFile(path.join(ROOT, 'workflow-manager.html'));
        await wait(1000);
        await page(`hasWriteAccess = true; isAdminLevelActive = true;
            await performLoadDataset((await window.electronAPI.db.getAllBarcodes()).data[0]);`);
    };
    const closed = async () => { for (let i = 0; i < 20 && !win.isDestroyed(); i++) await wait(50); return win.isDestroyed(); };
    const clickX = async () => { win.close(); await wait(250); };
    const asked = () => page(`return $('unsavedEntryChangesModal').classList.contains('hidden') ? '' : $('unsavedEntryChangesText').textContent.split(' noch nicht')[0];`);
    // Schliesst der Klick das Fenster, kommt von der Seite evtl. keine Antwort mehr.
    const button = (text, modal = 'unsavedEntryChangesModal') => Promise.race([page(`[...$('${modal}').querySelectorAll('button')].find(b => b.textContent.startsWith('${text}')).click();`).catch(() => {}), wait(1000)]);

    setTimeout(() => { console.error('FEHLER: Zeitgrenze von 60 Sekunden erreicht'); app.exit(1); }, 60000);

    try {
        await test('Nichts offen: schliesst sofort', async () => {
            await open(); win.close(); assert.equal(await closed(), true);
        });
        await test('Stammdaten offen: Abbrechen bleibt, Verwerfen schliesst', async () => {
            await open(); await page(`$('field_feld2').value = 'Neu';`);
            await clickX(); assert.equal(await asked(), 'Die Stammdaten wurden');
            await wait(500); assert.equal(dialogs, 0, 'offene Rueckfrage gilt nicht als "reagiert nicht"');
            await button('Abbrechen'); await wait(100);
            assert.deepEqual([win.isDestroyed(), await asked(), await page(`return $('field_feld2').value;`)], [false, '', 'Neu']);
            await clickX(); await button('Verwerfen'); assert.equal(await closed(), true);
        });
        await test('Speichern: leeres Pflichtfeld haelt das Programm offen, sonst schliesst es', async () => {
            await open();
            let saved = 0; ipcMain.on('test:saved', () => saved++);
            await page(`const real = executeStammdatenSave; executeStammdatenSave = async (...a) => { window.notifySavedForTest(); return real(...a); };
                window.oldValue = $('field_feld1').value; $('field_feld1').value = '';`);
            await clickX(); await button('Speichern'); await wait(200);
            assert.deepEqual([win.isDestroyed(), saved], [false, 0]);
            await page(`$('field_feld1').value = window.oldValue + 'x';`);
            await clickX(); await button('Speichern');
            assert.deepEqual([await closed(), saved], [true, 1]);
        });
        await test('Einstellungen und Arbeitsschritt werden nacheinander abgefragt', async () => {
            await open();
            await page(`await selectEntry(currentDataset.eintraege[0].id); $('edit_title').value += 'x'; switchView('admin');
                await new Promise(r => setTimeout(r, 200)); $('admin_header_info').value = 'Neu';`);
            await clickX();
            assert.equal(await page(`return $('settingsUnsavedModal').classList.contains('hidden');`), false);
            await button('Verwerfen', 'settingsUnsavedModal'); await wait(100);
            assert.equal(await asked(), 'Dieser Arbeitsschritt wurde');
            await button('Verwerfen'); assert.equal(await closed(), true);
        });
        await test('Geaenderte Zeitbuchung: Rueckfrage liegt ueber dem Zeitfenster', async () => {
            await open();
            await page(`await openTimeEntryModal(currentDataset.eintraege[0].id); await new Promise(r => setTimeout(r, 200));
                const el = document.querySelector('.booking-minutes'); el.value = '99'; el.dispatchEvent(new Event('input', { bubbles: true }));`);
            await clickX(); assert.equal(await asked(), 'Die Zeitbuchungen wurden');
            assert.equal(await page(`return !!document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('#unsavedEntryChangesModal');`), true);
            await button('Verwerfen'); assert.equal(await closed(), true);
        });
        await test('Update/Beenden der App wird nicht aufgehalten', async () => {
            await open(); await page(`$('field_feld2').value = 'Neu';`);
            app.emit('before-quit'); win.close(); assert.equal(await closed(), true);
        });
        await test('Oberflaeche antwortet nicht: Warten oder trotzdem schliessen', async () => {
            await open(); await page('window.frozenForTest = true;');
            win.close(); await wait(700); assert.deepEqual([dialogs, win.isDestroyed()], [1, false]);
            dialogAnswer = 1; win.close(); assert.equal(await closed(), true); assert.equal(dialogs, 2);
        });
        console.log(`${passed} Tests bestanden`);
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    } finally {
        if (win && !win.isDestroyed()) win.destroy();
        try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* Windows haelt userData noch fest */ }
        app.exit(exitCode);
    }
});
