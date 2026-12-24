/**
 * Vorschau fuer das optische Feintuning (nur Entwicklung, NICHT im Build).
 *
 *   npm run preview                         Startseite mit Beispiel-Datensatz
 *   npm run preview -- --view=admin         Admin Bereich
 *   npm run preview -- --view=kanban        Kanban-Ansicht
 *   npm run preview -- --view=empty         Startseite ohne geladenen Datensatz
 *   npm run preview -- --modal=aboutModal   ein Fenster direkt oeffnen
 *   npm run preview -- --dark | --light     Dunkel-/Hellmodus erzwingen
 *   npm run preview -- --startup            Anmeldefenster (startup.html)
 *   npm run preview -- --width=1280 --height=720 --no-devtools
 *
 * Optionen lassen sich kombinieren, z.B. --view=admin --dark.
 *
 * - Laeuft komplett ohne Datenbank/Anmeldung (Beispieldaten: stub-preload.js).
 * - Speichern von workflow-manager.html, startup.html, tailwind-local.css oder
 *   icons.js laedt die Seite automatisch neu und stellt Ansicht/Fenster wieder her.
 * - In der Konsole der Entwicklertools gibt es Helfer:
 *     preview.view('admin' | 'main' | 'kanban')
 *     preview.modal('allDatasetsModal')  /  preview.modals()  (Liste aller Fenster)
 *     preview.closeModals()
 */
const { app, BrowserWindow } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT = path.join(__dirname, '..', '..');
const args = process.argv.slice(2);
const opt = (name, fallback) => {
    const hit = args.find(a => a === `--${name}` || a.startsWith(`--${name}=`));
    if (!hit) return fallback;
    return hit.includes('=') ? hit.slice(hit.indexOf('=') + 1) : true;
};

const startupMode = !!opt('startup', false);
const view = String(opt('view', 'main'));
const modal = opt('modal', '');
const theme = opt('dark', false) ? 'dark' : (opt('light', false) ? 'light' : '');
const width = Number(opt('width', startupMode ? 620 : 1400)) || 1400;
const height = Number(opt('height', startupMode ? 470 : 900)) || 900;
// --selftest=<datei.png>: unsichtbar starten, Zustand pruefen, Screenshot
// speichern, Neuladen testen und beenden (fuer automatische Pruefungen).
const selftest = opt('selftest', '');
const devtools = !opt('no-devtools', false) && !selftest;

// Eigener Profilordner, damit die Vorschau nichts mit einer evtl. parallel
// laufenden echten App teilt.
app.setName('Workflow Manager Vorschau');
app.setPath('userData', path.join(app.getPath('temp'), 'workflow-manager-preview'));

// Wird nach jedem (Neu-)Laden im Fenster ausgefuehrt: Helfer anlegen und die
// gewuenschte Ansicht bzw. das Fenster herstellen.
function pageSetupScript() {
    return `(async () => {
        const sleep = ms => new Promise(r => setTimeout(r, ms));
        const SETUP = {
            allDatasetsModal: () => openAllDatasetsModal(),
            globalActivityModal: () => openGlobalActivityModal(),
            aboutModal: () => openAboutModal(),
            licenseModal: async () => { openAboutModal(); await openLicenseModal(); },
            masterStatusModal: async () => { isAdminLevelActive = true; updateAdminLevelUI(); await openMasterStatusModal(); },
            kanbanOrderModal: async () => { await preview.view('kanban'); openKanbanOrderModal(); }
        };
        window.preview = {
            async view(name) {
                document.querySelectorAll('div[id$="Modal"].fixed').forEach(m => m.classList.add('hidden'));
                if (name === 'admin') {
                    isAdminLoggedIn = true; isAdminLevelActive = true; updateAdminLevelUI();
                    switchView('admin');
                    return;
                }
                switchView('main');
                if (name === 'empty') return;
                if (!currentDataset) {
                    document.getElementById('barcodeInput').value = 'TEST1';
                    await performLoadDataset('TEST1');
                    await sleep(300);
                }
                setEntriesViewMode(name === 'kanban' ? 'kanban' : 'list');
            },
            modals() { return [...document.querySelectorAll('div[id$="Modal"].fixed')].map(m => m.id); },
            async modal(id) {
                this.closeModals();
                if (SETUP[id]) { await SETUP[id](); return; }
                const el = document.getElementById(id);
                if (!el) { console.warn('Unbekanntes Fenster:', id, '- verfuegbar:', this.modals()); return; }
                el.classList.remove('hidden');
                if (window.lucide) lucide.createIcons();
            },
            closeModals() { document.querySelectorAll('div[id$="Modal"].fixed').forEach(m => m.classList.add('hidden')); }
        };
        // auf das Ende von window.onload der Seite warten
        for (let i = 0; i < 50 && typeof switchView !== 'function'; i++) await sleep(100);
        await sleep(600);
        await preview.view(${JSON.stringify(view)});
        ${modal ? `await preview.modal(${JSON.stringify(String(modal))});` : ''}
        console.log('%cVorschau bereit', 'font-weight:bold', '- Helfer: preview.view(name), preview.modal(id), preview.modals(), preview.closeModals()');
    })();`;
}

function createWindow() {
    const win = new BrowserWindow({
        width, height,
        show: !selftest,
        title: 'Workflow Manager – Vorschau',
        autoHideMenuBar: true,
        backgroundColor: theme === 'dark' ? '#0f172a' : '#f3f4f6',
        webPreferences: {
            preload: path.join(__dirname, 'stub-preload.js'),
            contextIsolation: false,
            nodeIntegration: false,
            sandbox: false,
            additionalArguments: theme ? [`--preview-${theme}`] : []
        }
    });

    const page = startupMode ? 'startup.html' : 'workflow-manager.html';
    const load = () => win.loadFile(path.join(ROOT, page), { query: { version: require('../../package.json').version, ...(theme === 'dark' ? { theme: 'dark' } : {}) } });

    if (!startupMode) {
        win.webContents.on('did-finish-load', () => {
            win.webContents.executeJavaScript(pageSetupScript()).catch(err => console.error('Vorschau-Setup:', err.message));
        });
    }
    // F5 / Strg+R: neu laden, F12 / Strg+Umschalt+I: Entwicklertools
    win.webContents.on('before-input-event', (event, input) => {
        if (input.type !== 'keyDown') return;
        const key = input.key.toLowerCase();
        if (key === 'f5' || (input.control && key === 'r')) { event.preventDefault(); win.webContents.reloadIgnoringCache(); }
        if (key === 'f12' || (input.control && input.shift && key === 'i')) { event.preventDefault(); win.webContents.toggleDevTools(); }
    });

    load();
    if (devtools) win.webContents.openDevTools({ mode: 'right' });

    // Automatisch neu laden, sobald eine Oberflaechen-Datei gespeichert wird.
    const WATCHED = new Set(['workflow-manager.html', 'startup.html', 'tailwind-local.css', 'icons.js', 'update-notes.txt']);
    let timer = null;
    const watcher = fs.watch(ROOT, (_event, file) => {
        if (!file || !WATCHED.has(path.basename(file))) return;
        clearTimeout(timer);
        timer = setTimeout(() => {
            if (win.isDestroyed()) return;
            console.log(`[Vorschau] ${file} geaendert - lade neu`);
            win.webContents.reloadIgnoringCache();
        }, 150);
    });
    win.on('closed', () => watcher.close());

    if (selftest) runSelftest(win, String(selftest)).catch(err => { console.error('[Selbsttest] Fehler:', err); app.exit(1); });
}

async function runSelftest(win, outFile) {
    const wait = ms => new Promise(r => setTimeout(r, ms));
    const errors = [];
    win.webContents.on('console-message', (e) => { if (e.level === 'error' && !/Security Warning/.test(e.message)) errors.push(e.message); });
    const state = () => win.webContents.executeJavaScript(startupMode
        ? `({ dark: document.documentElement.classList.contains('dark'), dialog: getComputedStyle(document.getElementById('modalBackdrop')).display, title: document.getElementById('modalTitle').textContent, felder: document.querySelectorAll('#modalInputs input').length })`
        : `({ helfer: typeof preview, dark: document.body.classList.contains('dark'),
             admin: !document.getElementById('view-admin').classList.contains('hidden'),
             kanban: !document.getElementById('kanbanBoardView').classList.contains('hidden'),
             datensatz: typeof currentDataset !== 'undefined' && currentDataset ? currentDataset.barcode : null,
             offeneFenster: [...document.querySelectorAll('div[id$="Modal"].fixed')].filter(m => !m.classList.contains('hidden')).map(m => m.id) })`);
    await wait(4000);
    const vorher = await state();
    win.setPosition(-4000, 0); win.showInactive(); win.webContents.invalidate(); await wait(500);
    fs.writeFileSync(outFile, (await win.webContents.capturePage()).toPNG());
    // Neuladen pruefen: beobachtete Datei "anfassen" (Inhalt unveraendert)
    let reloaded = false;
    win.webContents.once('did-start-loading', () => { reloaded = true; });
    const touched = path.join(ROOT, startupMode ? 'startup.html' : 'tailwind-local.css');
    const t = new Date(); fs.utimesSync(touched, t, t);
    await wait(4500);
    const nachher = await state();
    console.log('[Selbsttest]', JSON.stringify({ vorher, neuGeladen: reloaded, nachher, konsolenfehler: errors }));
    app.exit(0);
}

app.whenReady().then(() => {
    console.log('[Vorschau] Beispieldaten, keine echte Datenbank. Speichern einer Oberflaechen-Datei laedt automatisch neu.');
    console.log(`[Vorschau] Seite: ${startupMode ? 'startup.html' : 'workflow-manager.html'}  Ansicht: ${view}${modal ? `  Fenster: ${modal}` : ''}${theme ? `  Modus: ${theme}` : ''}`);
    createWindow();
});
app.on('window-all-closed', () => app.quit());
