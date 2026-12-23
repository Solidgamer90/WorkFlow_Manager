// Anhangliste: Das Auge (Vorschau) gibt es nur bei Dateien, die das Programm selbst
// anzeigen kann. Echte Typpruefung aus main.js, echte Oberflaeche.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const ROOT = path.join(__dirname, '..');
app.setPath('userData', path.join(os.tmpdir(), 'wm-attachment-preview-test-userdata'));

app.whenReady().then(async () => {
    let exitCode = 0, win;
    setTimeout(() => { console.error('FEHLER: Zeitgrenze von 60 Sekunden erreicht'); app.exit(1); }, 60000);
    try {
        const row = (id, name, mime, stored = `s${id}${path.extname(name).toLowerCase()}`) =>
            ({ id, entry_id: 100, original_name: name, stored_name: stored, mime_type: mime, size: 1000, uploaded_at: '2026-12-01T08:00:00.000Z' });
        const rows = [
            row(1, 'Bild.PNG', 'image/png'), row(2, 'Plan.pdf', 'application/pdf'), row(3, 'alt.jpg', null), row(4, 'foto.bmp', 'image/bmp'),
            row(5, 'Text.docx', ''), row(6, 'Liste.xlsx', null), row(7, 'alt.doc', 'application/msword'), row(8, 'falsch.png', 'image/png', 's8.exe')
        ];
        const source = fs.readFileSync(path.join(ROOT, 'main.js'), 'utf8').replace(/\r\n/g, '\n');
        const part = (start, end) => {
            const from = source.indexOf(start), to = source.indexOf(end, from);
            assert.ok(from >= 0 && to > from, `${start} nicht gefunden`);
            return source.slice(from, to + end.length);
        };
        const handlers = {};
        const context = vm.createContext({ path, db: {}, dbFunctions: { getAttachments: async () => rows }, getAttachmentStoredPath: (name) => name,
            ipcMain: { handle: (channel, fn) => { handlers[channel] = fn; } }, safeDbCall: async (fn) => ({ success: true, data: await fn() }) });
        const typeTable = source.match(/const \w+ = new Map\(\[\n\s+\['\.pdf'[\s\S]*?\n\]\);/);
        assert.ok(typeTable, 'Typtabelle nicht gefunden');
        for (const code of [typeTable[0], part('function getSafeAttachmentType', '\n}\n'), part('function getValidatedAttachment', '\n}\n'),
            part('const PREVIEWABLE_ATTACHMENT_MIMES', ']);'), part('function isPreviewableMime', '\n}\n'), part('function canPreviewAttachment', '\n}\n'),
            part("ipcMain.handle('attachments:list'", '\n});')]) vm.runInContext(code, context);
        const listed = JSON.parse(JSON.stringify(await handlers['attachments:list']({}, 100)));
        assert.deepEqual(listed.data.filter(a => a.previewable).map(a => a.id), [1, 2, 3, 4]);
        console.log('PASS: Vorschau nur fuer Bilder und PDFs, auch bei alten Anhaengen ohne Dateityp');

        win = new BrowserWindow({ width: 1400, height: 900, show: false,
            webPreferences: { preload: path.join(ROOT, 'tools', 'preview', 'stub-preload.js'), contextIsolation: false, sandbox: false } });
        await win.loadFile(path.join(ROOT, 'workflow-manager.html'));
        await new Promise(r => setTimeout(r, 1500));
        const shown = await win.webContents.executeJavaScript(`(async () => {
            hasWriteAccess = true;
            const real = window.electronAPI, attachments = new Proxy(real.attachments, { get: (api, key) => key === 'list' ? async () => (${JSON.stringify(listed)}) : api[key] });
            window.electronAPI = new Proxy(real, { get: (api, key) => key === 'attachments' ? attachments : api[key] });
            await performLoadDataset((await real.db.getAllBarcodes()).data[0]);
            await selectEntry(currentDataset.eintraege[0].id); await new Promise(r => setTimeout(r, 300));
            return [...document.querySelectorAll('#attachmentsList li')].map(li => [...li.querySelectorAll('button')].map(b => b.title).join(' '));
        })()`);
        const full = 'Vorschau Extern öffnen Löschen', without = 'Extern öffnen Löschen';
        assert.deepEqual(shown, [full, full, full, full, without, without, without, without]);
        console.log('PASS: Auge fehlt bei Word, Excel und ungueltigen Anhaengen, Oeffnen und Loeschen bleiben');
    } catch (err) {
        console.error('FEHLER:', err && err.stack || err);
        exitCode = 1;
    } finally {
        if (win) win.destroy();
        app.exit(exitCode);
    }
});
