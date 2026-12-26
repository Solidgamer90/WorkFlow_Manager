const { app, BrowserWindow } = require('electron'); const path = require('path'), fs = require('fs'), os = require('os');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'wm-pdf-')));
app.whenReady().then(async () => { try { const w = new BrowserWindow({ show: false });
  await w.loadFile(path.join(__dirname, 'Benutzerhandbuch.html'));
  const d = await w.webContents.printToPDF({ pageSize: 'A4', preferCSSPageSize: true, printBackground: true, generateTaggedPDF: true, generateDocumentOutline: true, displayHeaderFooter: true, headerTemplate: '<span></span>', footerTemplate: '<div style="width:100%;font:8px Segoe UI;color:#64748b;padding:0 18mm;display:flex;justify-content:space-between"><span>WorkFlow Manager – Benutzerhandbuch</span><span class="pageNumber"></span></div>' });
  fs.writeFileSync(path.join(__dirname, 'Benutzerhandbuch.pdf'), d); app.exit(0); } catch (e) { console.error(e); app.exit(1); } });
