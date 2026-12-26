// Vorlagen-Editor: Schritte anlegen, speichern und die Datei wieder einlesen.
const { app, BrowserWindow } = require('electron');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'wm-tpl-editor-')));

app.whenReady().then(async () => {
    let exitCode = 0;
    try {
        const win = new BrowserWindow({
            width: 1200, height: 900, show: false,
            webPreferences: { preload: path.join(__dirname, '..', 'tools', 'preview', 'stub-preload.js'), contextIsolation: false, sandbox: false, backgroundThrottling: false }
        });
        const errors = [];
        win.webContents.on('console-message', e => { if (e.level === 'error') errors.push(e.message); });
        await win.loadFile(path.join(__dirname, '..', 'workflow-manager.html'));
        await new Promise(r => setTimeout(r, 1500));
        const r = await win.webContents.executeJavaScript(`(async () => {
            const $ = id => document.getElementById(id), wait = () => new Promise(r => setTimeout(r, 150)), o = {};
            const toasts = []; showToast = t => toasts.push(t);
            let saved; const stub = window.electronAPI;
            let file;
            const templates = new Proxy({}, { get: (t, p) => p === 'open' ? async () => ({ success: true, data: file }) : p === 'save' ? async v => { saved = v; return { success: true, data: {} }; } : stub.templates[p] });
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'templates' ? templates : stub[p] });
            onAdminLevelActivated(); openImportModal(); $('openTemplateEditorBtn').click(); await wait();
            o.offen = $('templateEditorModal').offsetHeight > 0;
            const add = (title, text, minutes, role) => { $('tpl_title').value = title; $('tpl_text').value = text; $('tpl_minutes').value = minutes; $('tpl_role').value = role; fillTemplateStatusSelect(); $('tpl_add_btn').click(); };
            await exportTemplate(); o.ohneName = toasts.at(-1);
            $('tpl_name').value = 'Vorlage X';
            await exportTemplate(); o.ohneSchritt = toasts.at(-1);
            add('#nein', '', '', ''); o.raute = templateSteps.length;
            add('Zwei', 'b; mit Semikolon\\nzweite Zeile\\n\\nC:\\\\neu', 30, 'slave');
            add('Eins; vorne', '', '', 'master');
            add('<b>Drei</b>', 'Ende', '', '');
            add('Weg', '', '', '');
            moveTemplateStep(1, -1); removeTemplateStep(3);
            editTemplateStep(2); $('tpl_minutes').value = 5; $('tpl_add_btn').click();
            o.html = $('tpl_list').querySelectorAll('b').length;
            $('tpl_title').value = 'halb'; await exportTemplate(); o.halb = [toasts.at(-1), !saved]; $('tpl_title').value = '';
            closeTemplateEditor(); openTemplateEditor(); o.entwurfBleibt = templateSteps.length;
            await exportTemplate(); o.zu = $('templateEditorModal').offsetHeight === 0;
            o.datei = saved;
            o.nachSpeichern = [templateSteps.length, $('tpl_name').value];
            // Wieder einlesen wie eine Vorlage aus dem Ordner
            $('admin_barcode').value = 'NEU-1';
            getMissingRequiredFieldLabels = () => [];
            startImportFromText(saved.content, saved.name + '.txt');
            o.gelesen = pendingImport.parsedEntries;
            // Eigene Dateien ohne Kennzeichnung bleiben, wie sie sind
            startImportFromText('A;C:\\\\neu;Offen;;', 'alt.txt');
            o.alt = pendingImport.parsedEntries[0].text;
            o.feld = $('tpl_text').tagName;
            openTemplateEditor(); add('Neu', '', '', ''); add('Neu 2', '', '', ''); add('Neu 3', '', '', ''); clearTemplateEditor(); o.ersterKlick = templateSteps.length; clearTemplateEditor(); o.geleert = [templateSteps.length, $('tpl_name').value];
            // Datei oeffnen, aendern, speichern
            file = { name: 'Alt.csv', content: saved.content };
            await openTemplateFile();
            o.geoeffnet = [$('tpl_name').value, templateSteps.map(s => [s.title, s.text, s.role, s.minutes])];
            editTemplateStep(0); $('tpl_title').value = 'Geändert'; await exportTemplate(); o.offenerSchritt = toasts.at(-1);
            $('tpl_add_btn').click();
            file = { name: 'Andere.txt', content: 'Nur einer' };
            await openTemplateFile(); o.gefragt = [templateSteps.length, $('tpl_open_btn').textContent.trim()];
            await openTemplateFile(); o.ersetzt = [templateSteps.length, $('tpl_name').value];
            // Eingaben im Formular ueberstehen Umsortieren, Entfernen und "Datei oeffnen"
            const form = () => [$('tpl_title').value, $('tpl_text').value, $('tpl_add_btn').textContent], row = (i, title) => $('tpl_list').children[i].querySelector('[title="' + title + '"]').click();
            emptyTemplateEditor(); add('A', '', '', ''); add('B', '', '', ''); add('C', '', '', '');
            $('tpl_title').value = 'halb'; $('tpl_text').value = 'viel Text';
            row(0, 'Nach unten'); row(2, 'Schritt entfernen'); o.neuerSchritt = [form(), templateSteps.map(s => s.title)];
            templateDirty = false; await openTemplateFile(); o.neuGefragt = [form()[0], $('tpl_open_btn').textContent.trim()]; await openTemplateFile();
            emptyTemplateEditor(); add('A', '', '', ''); add('B', '', '', ''); add('C', '', '', '');
            editTemplateStep(1); $('tpl_text').value = 'neu';
            row(1, 'Nach unten'); o.wandertMit = form(); row(0, 'Schritt entfernen'); o.nachEntfernen = form(); row(0, 'Nach unten'); o.verdraengt = form();
            $('tpl_add_btn').click(); o.uebernommen = templateSteps.map(s => [s.title, s.text]);
            editTemplateStep(0); row(0, 'Schritt entfernen'); o.selbstEntfernt = form();
            emptyTemplateEditor(); $('tpl_name').value = 'N'; add('A', '', '', ''); $('tpl_text').value = 'nur Text'; saved = null; await exportTemplate(); o.nurText = [toasts.at(-1), saved];
            emptyTemplateEditor(); add('A', '', '', ''); templateDirty = false; editTemplateStep(0); await openTemplateFile(); o.unveraendert = $('tpl_name').value;
            closeImportModal(); o.beideZu = $('templateEditorModal').offsetHeight === 0;
            return o;
        })()`);
        const step = (title, text, target_minutes, role) => ({ title, text, status: 'Offen', target_minutes, role });
        assert.equal(r.offen, true);
        assert.match(r.ohneName, /Namen/);
        assert.match(r.ohneSchritt, /mindestens einen/);
        assert.equal(r.raute, 0);
        assert.equal(r.html, 0);
        assert.match(r.halb[0], /noch nicht hinzugefügt/);
        assert.equal(r.halb[1], true);
        assert.equal(r.entwurfBleibt, 3);
        assert.equal(r.zu, true);
        assert.equal(r.datei.name, 'Vorlage X');
        assert.deepEqual(r.nachSpeichern, [0, '']);
        assert.ok(r.datei.content.startsWith('﻿# Mehrzeilig:'));
        assert.deepEqual(r.gelesen, [step('Eins, vorne', '', 0, 'master'), step('Zwei', 'b; mit Semikolon\nzweite Zeile\n\nC:\\neu', 30, 'slave'), step('<b>Drei</b>', 'Ende', 5, null)]);
        assert.equal(r.alt, 'C:\\neu');
        assert.equal(r.feld, 'TEXTAREA');
        assert.equal(r.ersterKlick, 3);
        assert.deepEqual(r.geleert, [0, '']);
        assert.deepEqual(r.geoeffnet, ['Alt', [['Eins, vorne', '', 'master', 0], ['Zwei', 'b; mit Semikolon\nzweite Zeile\n\nC:\\neu', 'slave', 30], ['<b>Drei</b>', 'Ende', '', 5]]]);
        assert.match(r.offenerSchritt, /zuerst übernehmen/);
        assert.deepEqual(r.gefragt, [3, 'Entwurf verwerfen?']);
        assert.deepEqual(r.ersetzt, [1, 'Andere']);
        assert.deepEqual(r.neuerSchritt, [['halb', 'viel Text', 'Schritt hinzufügen'], ['B', 'A']]);
        assert.deepEqual(r.neuGefragt, ['halb', 'Entwurf verwerfen?']);
        assert.deepEqual(r.wandertMit, ['B', 'neu', 'Schritt 3 übernehmen']);
        assert.deepEqual(r.nachEntfernen, ['B', 'neu', 'Schritt 2 übernehmen']);
        assert.deepEqual(r.verdraengt, ['B', 'neu', 'Schritt 1 übernehmen']);
        assert.deepEqual(r.uebernommen, [['B', 'neu'], ['C', '']]);
        assert.deepEqual(r.selbstEntfernt, ['', '', 'Schritt hinzufügen']);
        assert.match(r.nurText[0], /noch nicht hinzugefügt/);
        assert.equal(r.nurText[1], null);
        assert.equal(r.unveraendert, 'Andere');
        assert.equal(r.beideZu, true);
        assert.deepEqual(errors, []);
        console.log('PASS: Vorlage anlegen, speichern und wieder einlesen');

        // Ungespeicherter Entwurf: Schliessen, Abmelden und Update fragen nach
        const g = await win.webContents.executeJavaScript(`(async () => {
            const $ = id => document.getElementById(id), wait = () => new Promise(r => setTimeout(r, 200)), o = {};
            const asked = () => !$('unsavedEntryChangesModal').classList.contains('hidden');
            const button = text => [...$('unsavedEntryChangesModal').querySelectorAll('button')].find(b => b.textContent.trim().startsWith(text)).click();
            let answer = { canceled: true }, done = 0;
            const stub = window.electronAPI, templates = new Proxy({}, { get: (t, p) => p === 'save' ? async () => answer : stub.templates[p] });
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'templates' ? templates : stub[p] });
            hasWriteAccess = true; isAdminLevelActive = true;
            emptyTemplateEditor(); o.leer = getUnsavedBeforeUpdate();
            guardUnsavedBeforeClose(() => done++); o.ohneEntwurf = [asked(), done];
            openTemplateEditor(); $('tpl_name').value = 'V'; $('tpl_title').value = 'Schritt'; $('tpl_add_btn').click();
            o.update = getUnsavedBeforeUpdate();
            guardUnsavedBeforeClose(() => done++);
            o.gefragt = [asked(), done, $('templateEditorModal').offsetHeight === 0, $('unsavedEntryChangesText').textContent.split('.')[0]];
            button('Speichern'); await wait(); o.abgebrochen = [done, $('templateEditorModal').offsetHeight > 0, templateSteps.length];
            guardUnsavedBeforeRestart(() => done++); o.abmelden = [asked(), done];
            answer = { success: true, data: {} };
            button('Speichern'); await wait(); o.gespeichert = [done, templateSteps.length, getUnsavedBeforeUpdate()];
            openTemplateEditor(); $('tpl_title').value = 'halb';
            guardUnsavedBeforeClose(() => done++); button('Verwerfen'); await wait(); o.verworfen = [asked(), done];
            return o;
        })()`);
        assert.deepEqual(g, {
            leer: [], ohneEntwurf: [false, 1], update: ['Vorlagen-Entwurf'],
            gefragt: [true, 1, true, 'Der Vorlagen-Entwurf wurde noch nicht gespeichert'],
            abgebrochen: [1, true, 1], abmelden: [true, 1], gespeichert: [2, 0, []], verworfen: [false, 3]
        });
        console.log('PASS: Ungespeicherter Vorlagen-Entwurf wird beim Schliessen, Abmelden und Update beachtet');
    } catch (err) {
        console.error('FAIL:', err && err.stack || err);
        exitCode = 1;
    }
    app.exit(exitCode);
});
