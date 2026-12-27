// Vorlagen-Fenster: Schritte anlegen, speichern, laden, kopieren, loeschen, einlesen.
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
            let saved, exported, picked; const stub = window.electronAPI;
            // Ersatz fuer die Datenbank
            const store = []; let nextId = 1;
            const fake = {
                list: async () => ({ success: true, data: store.map(({ id, name }) => ({ id, name })) }),
                read: async id => ({ success: true, data: { ...store.find(t => t.id === id) } }),
                save: async v => {
                    saved = v;
                    const old = store.find(t => t.name.toLowerCase() === v.name.toLowerCase());
                    if (old && !v.overwrite) return { success: true, data: { exists: true, id: old.id, name: old.name } };
                    if (old) { old.content = v.content; return { success: true, data: { id: old.id } }; }
                    store.push({ id: nextId, name: v.name, content: v.content }); return { success: true, data: { id: nextId++ } };
                },
                delete: async id => { store.splice(store.findIndex(t => t.id === id), 1); return { success: true, data: { deleted: true } }; },
                pickFiles: async () => ({ success: true, data: picked }),
                export: async v => { exported = v; return { success: true, data: {} }; }
            };
            const templates = new Proxy({}, { get: (t, p) => fake[p] });
            const answer = async yes => { await wait(); const text = $('templateConfirmText').textContent; const open = !$('templateConfirmModal').classList.contains('hidden'); $(yes ? 'templateConfirmOk' : 'templateConfirmCancel').click(); await wait(); return open ? text : null; };
            const save = async yes => { const p = saveTemplate(); const text = await answer(yes); await p; return text; };
            const orange = () => ['tpl_name', 'tpl_title', 'tpl_save_btn'].map(id => $(id).className.includes(id === 'tpl_save_btn' ? 'dirty-save-btn' : 'field-changed'));
            const listed = () => [...$('tpl_saved_list').children].map(li => li.textContent);
            window.electronAPI = new Proxy({}, { get: (t, p) => p === 'templates' ? templates : stub[p] });
            onAdminLevelActivated(); openImportModal(); $('openTemplateEditorBtn').click(); await wait();
            o.offen = $('templateEditorModal').offsetHeight > 0;
            const add = (title, text, minutes, role) => { $('tpl_title').value = title; $('tpl_text').value = text; $('tpl_minutes').value = minutes; $('tpl_role').value = role; fillTemplateStatusSelect(); $('tpl_add_btn').click(); };
            await saveTemplate(); o.ohneName = toasts.at(-1);
            $('tpl_name').value = 'Vorlage X';
            await saveTemplate(); o.ohneSchritt = toasts.at(-1);
            add('#nein', '', '', ''); o.raute = templateSteps.length;
            add('Zwei', 'b; mit Semikolon\\nzweite Zeile\\n\\nC:\\\\neu', 30, 'slave');
            add('Eins; vorne', '', '', 'master');
            add('<b>Drei</b>', 'Ende', '', '');
            add('Weg', '', '', '');
            moveTemplateStep(1, -1); removeTemplateStep(3);
            editTemplateStep(2); $('tpl_minutes').value = 5; $('tpl_add_btn').click();
            o.html = $('tpl_list').querySelectorAll('b').length;
            $('tpl_title').value = 'halb'; await saveTemplate(); o.halb = [toasts.at(-1), !saved]; $('tpl_title').value = '';
            closeTemplateEditor(); openTemplateEditor(); o.entwurfBleibt = templateSteps.length;
            o.vorher = [orange(), $('tpl_list').querySelectorAll('li.field-changed').length];
            o.danach = await save(false);
            o.datei = saved;
            o.nachSpeichern = [templateSteps.length, $('tpl_name').value, listed(), $('tpl_delete_btn').disabled, hasUnsavedTemplate()];
            await exportTemplate(); o.export = exported.content === saved.content && exported.name;
            // Kopie: unter neuem Namen speichern, gleicher Name fragt nach
            $('tpl_name').value = 'Vorlage Y'; await save(false);
            o.kopie = listed();
            $('tpl_name').value = 'vorlage x';
            let pending = saveTemplate(); o.frage = await answer(false); await pending; o.nichtUeberschrieben = [saved.overwrite, hasUnsavedTemplate()];
            pending = saveTemplate(); await answer(true); await answer(false); await pending; o.ueberschrieben = [saved.overwrite, hasUnsavedTemplate(), listed().length];
            // Wieder einlesen wie beim Import
            $('admin_barcode').value = 'NEU-1';
            getMissingRequiredFieldLabels = () => [];
            startImportFromText(saved.content, 'Typ 1.5');
            o.feld6 = $('admin_feld6').value;
            o.gelesen = pendingImport.parsedEntries;
            // Eigene Dateien ohne Kennzeichnung bleiben, wie sie sind
            startImportFromText('A;C:\\\\neu;Offen;;', 'alt.txt');
            o.alt = pendingImport.parsedEntries[0].text;
            o.feld = $('tpl_text').tagName;
            openTemplateEditor(); emptyTemplateEditor(); add('Neu', '', '', ''); add('Neu 2', '', '', ''); add('Neu 3', '', '', ''); clearTemplateEditor(); o.ersterKlick = templateSteps.length; clearTemplateEditor(); o.geleert = [templateSteps.length, $('tpl_name').value];
            // Vorlage laden, aendern, speichern
            emptyTemplateEditor(); const datei = store[0].content;
            $('tpl_saved_list').children[0].click(); await wait();
            o.geladen = [$('tpl_name').value, templateSteps.map(s => [s.title, s.text, s.role, s.minutes])];
            o.sauber = [orange(), $('tpl_list').querySelectorAll('li.field-changed').length];
            editTemplateStep(0); $('tpl_title').value = 'Geändert'; $('tpl_title').dispatchEvent(new Event('input', { bubbles: true })); o.geaendert = orange();
            await saveTemplate(); o.offenerSchritt = toasts.at(-1);
            $('tpl_add_btn').click();
            store.push({ id: 99, name: 'Andere', content: 'Nur einer' }); await loadImportTemplates();
            pending = loadTemplateIntoEditor(99); await answer(false); await pending; o.behalten = templateSteps.length;
            pending = loadTemplateIntoEditor(99); await answer(true); await pending; o.ersetzt = [templateSteps.length, $('tpl_name').value];
            // Viele Vorlagen: die Liste scrollt, das Fenster bleibt gleich hoch
            const box = $('templateEditorModal').firstElementChild, before = box.offsetHeight, few = store.length;
            for (let i = 0; i < 60; i++) store.push({ id: 200 + i, name: 'Viele ' + i, content: 'a' });
            await loadImportTemplates(); o.vieleVorlagen = [box.offsetHeight - before, $('tpl_saved_list').scrollHeight > $('tpl_saved_list').clientHeight + 500];
            store.length = few; await loadImportTemplates();
            // Viele Schritte: stehen rechts neben dem Formular und scrollen dort
            const keep = templateSteps; templateSteps = Array.from({ length: 60 }, (_, i) => ({ ...keep[0], title: 'S' + i })); renderTemplateSteps();
            o.vieleSchritte = [box.offsetHeight - before, $('tpl_list').getBoundingClientRect().left >= $('tpl_form').getBoundingClientRect().right];
            templateSteps = keep; renderTemplateSteps();
            // Geoeffneter Schritt ohne Aenderung, auch nach dem Zuruecksetzen: Export und Speichern ohne Rueckfrage
            const keepSteps = templateSteps, keepStatus = statusOptions;
            statusOptions = [...statusOptions, { name: 'Nur Slave', visible_for_all: 0, visible_for_master: 0, visible_for_slave: 1, visible_for_normal: 0 }];
            const change = (id, value) => { $(id).value = value; $(id).dispatchEvent(new Event('input', { bubbles: true })); $(id).dispatchEvent(new Event('change', { bubbles: true })); };
            templateSteps = [{ title: 'Offen', text: 'a\\nb', extra: '', status: 'Nur Slave', minutes: 0, role: 'slave', measures: measureString([{ name: 'Druck', unit: 'bar', min: '1,5', max: '2' }]), protocol: false }]; markTemplateSaved();
            const tryExport = async () => { exported = null; await exportTemplate(); return [!!exported, hasUnsavedTemplate(), $('templateEditorModal').querySelectorAll('.field-changed').length]; };
            editTemplateStep(0); o.nurGeoeffnet = await tryExport();
            o.zurueck = [];
            for (const [id, value] of [['tpl_title', 'Anders'], ['tpl_text', 'x'], ['tpl_minutes', '5'], ['tpl_role', 'master'], ['tpl_role', ''], ['tpl_status', 'Offen']]) {
                const old = $(id).value; change(id, value); const during = await tryExport(); change(id, old);
                o.zurueck.push([id, during[0], during[1], ...await tryExport()]);
            }
            change('tpl_minutes', '0'); change('tpl_title', 'Offen '); o.gleichwertig = await tryExport();
            addTemplateMeasureRow({ name: 'Neu' }); const mehr = await tryExport(); $('tpl_measure_list').lastChild.querySelector('button').click(); o.messwertZurueck = [mehr[0], ...await tryExport()];
            editTemplateStep(0); $('tpl_add_btn').click(); o.uebernommenGleich = await tryExport();
            // Ziehen mit der Maus: dazwischen, ans Ende (auch unterhalb der Liste), auf sich selbst
            templateSteps = []; resetTemplateForm(); ['A', 'B', 'C', 'D'].forEach(t => add(t, '', '', '')); editTemplateStep(1); $('tpl_text').value = 'halb';
            {
            const list = $('tpl_list'), row = i => list.children[i].getBoundingClientRect();
            const drag = (from, y) => {
                const dataTransfer = new DataTransfer(), fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, clientY: y, dataTransfer }));
                fire(list.children[from], 'dragstart'); fire(list, 'dragover'); const mark = [...list.children].filter(li => li.style.boxShadow).length; fire(list, 'drop');
                return [templateSteps.map(s => s.title).join(''), templateEditIndex, $('tpl_text').value, mark];
            };
            o.gezogen = [drag(0, row(2).bottom - 2), drag(3, row(0).top + 2), drag(1, row(3).bottom + 50), drag(2, row(2).top + 2), drag(2, row(3).top + 2)];
            }
            statusOptions = keepStatus; templateSteps = keepSteps; resetTemplateForm(); markTemplateSaved();
            const place = box.getBoundingClientRect(), area = $('templateEditorModal'); o.mittig = [Math.abs(place.top - (area.clientHeight - place.bottom)) <= 1, Math.abs(place.left - (area.clientWidth - place.right)) <= 1];
            // Loeschen fragt nach
            pending = deleteCurrentTemplate(); await answer(false); await pending; o.nichtGeloescht = listed().includes('Andere');
            pending = deleteCurrentTemplate(); await answer(true); await pending; o.geloescht = [listed().includes('Andere'), templateSteps.length, $('tpl_name').value, $('tpl_delete_btn').disabled];
            // Dateien einlesen: neue direkt, vorhandene nur nach Rueckfrage
            picked = { files: [{ name: 'Neu', content: 'a;b' }, { name: 'Vorlage Y', content: 'ersetzt' }, { name: 'Leer', content: '# nur Kommentar' }], failed: [] };
            pending = importTemplateFiles(); await answer(false); await pending;
            o.eingelesen = [listed(), store.find(t => t.name === 'Vorlage Y').content === datei, toasts.at(-1)];
            pending = importTemplateFiles(); await answer(true); await pending;
            o.ersetztBeimEinlesen = store.find(t => t.name === 'Vorlage Y').content;
            // Eingaben im Formular ueberstehen Umsortieren, Entfernen und "Datei oeffnen"
            const form = () => [$('tpl_title').value, $('tpl_text').value, $('tpl_add_btn').textContent], row = (i, title) => $('tpl_list').children[i].querySelector('[title="' + title + '"]').click();
            emptyTemplateEditor(); add('A', '', '', ''); add('B', '', '', ''); add('C', '', '', '');
            $('tpl_title').value = 'halb'; $('tpl_text').value = 'viel Text';
            row(0, 'Nach unten'); row(2, 'Schritt entfernen'); o.neuerSchritt = [form(), templateSteps.map(s => s.title)];
            markTemplateSaved(); pending = loadTemplateIntoEditor(store[0].id); o.neuGefragt = [form()[0], !!await answer(false)]; await pending;
            emptyTemplateEditor(); add('A', '', '', ''); add('B', '', '', ''); add('C', '', '', '');
            editTemplateStep(1); $('tpl_text').value = 'neu';
            row(1, 'Nach unten'); o.wandertMit = form(); row(0, 'Schritt entfernen'); o.nachEntfernen = form(); row(0, 'Nach unten'); o.verdraengt = form();
            $('tpl_add_btn').click(); o.uebernommen = templateSteps.map(s => [s.title, s.text]);
            editTemplateStep(0); row(0, 'Schritt entfernen'); o.selbstEntfernt = form();
            emptyTemplateEditor(); $('tpl_name').value = 'N'; add('A', '', '', ''); $('tpl_text').value = 'nur Text'; saved = null; await saveTemplate(); o.nurText = [toasts.at(-1), saved];
            emptyTemplateEditor(); add('A', '', '', ''); markTemplateSaved(); editTemplateStep(0); await loadTemplateIntoEditor(store[0].id); o.unveraendert = $('tpl_name').value === store[0].name;
            // X: fragt bei Ungespeichertem, Verwerfen leert, Speichern schliesst
            const offen = () => $('templateEditorModal').offsetHeight > 0, x = async button => { $('tpl_close_btn').click(); await wait(); if (button) { $(button).click(); await wait(); } };
            emptyTemplateEditor(); await x(); o.ohneFrage = [offen(), !$('templateConfirmModal').classList.contains('hidden')];
            openTemplateEditor(); $('tpl_name').value = 'Zu'; add('A', '', '', '');
            await x('templateConfirmCancel'); o.xAbbrechen = [offen(), templateSteps.length];
            await x('templateConfirmDiscard'); o.xVerwerfen = [offen(), templateSteps.length, listed().includes('Zu')];
            openTemplateEditor(); $('tpl_name').value = 'Zu'; add('A', '', '', '');
            await x('templateConfirmOk'); o.xSpeichern = [offen(), listed().includes('Zu'), !$('templateConfirmModal').classList.contains('hidden')];
            // Felder leeren nach dem Speichern
            openTemplateEditor(); $('tpl_name').value = 'Leeren'; add('A', '', '', ''); await save(true); o.geleertNachSpeichern = [templateSteps.length, $('tpl_name').value];
            // Zusatzfeld: Editor, Datei und Import; alte Dateien bleiben unveraendert lesbar
            emptyTemplateEditor(); detailFields.extra.enabled = true; applyDetailFields();
            openTemplateEditor(); $('tpl_name').value = 'Z'; o.extraSichtbar = $('tpl_extra').offsetHeight > 0;
            $('tpl_extra').value = 'a; b\\\\c\\nzweite'; add('Mit', 'Text; mit Semikolon', 15, '');
            $('tpl_extra').value = ''; add('Ohne', 'x', '', '');
            await save(false);
            o.extraDatei = parseTemplateText(saved.content);
            emptyTemplateEditor(); await loadTemplateIntoEditor(store.find(t => t.name === 'Z').id);
            o.extraGeladen = [templateSteps.map(s => s.extra), hasUnsavedTemplate()];
            const mark = '# Mehrzeilig: \\\\n im Detailtext ist ein Zeilenumbruch\\n';
            o.fremderStatus = [mark + 'A;x;y;Gibt es nicht;5;slave', 'A;x;y;Gibt es nicht;5;slave'].map(c => { const e = parseTemplateText(c)[0]; return [e.text, e.status, e.target_minutes, e.role]; });
            o.altFormate = ['A', 'A;Text', 'A;Text;Offen;5', 'A;x;y;z;w;v;Offen;5;master'].map(c => parseTemplateText(c)[0]);
            // Abgeschaltet: unsichtbar, Inhalt geht beim Speichern nicht verloren
            detailFields.extra.enabled = false; applyDetailFields(); editTemplateStep(0); $('tpl_add_btn').click(); await save(false);
            o.extraBleibt = [$('tpl_extra').offsetHeight, parseTemplateText(saved.content)[0].extra_text];
            emptyTemplateEditor(); $('tpl_name').value = 'OhneExtra'; add('A', 'b', '', ''); await save(true); o.ohneSpalte = saved.content.includes('Zusatzfeld');
            // Protokoll: Haken im Editor, Zeile "#@P" in der Datei, unabhaengig von Master/Slave
            openImportModal(); openTemplateEditor(); emptyTemplateEditor(); $('tpl_name').value = 'P';
            $('tpl_protocol').checked = true; add('Mit', 'x', '', 'master'); add('Ohne', 'y', '', ''); await save(true);
            const zeilen = saved.content.split('\\n'), gelesen = parseTemplateText(saved.content);
            await loadTemplateIntoEditor(store.find(t => t.name === 'P').id);
            editTemplateStep(0); const geoeffnet = [$('tpl_protocol').checked, hasUnsavedTemplate()];
            $('tpl_protocol').click(); const geaendert = hasUnsavedTemplate(); $('tpl_protocol').click();
            o.protokoll = [zeilen.filter(z => z.trim() === '#@P').length, gelesen.map(e => [e.title, e.role, !!e.protocol]), templateSteps.map(s => !!s.protocol), geoeffnet, geaendert];
            // Funktion abgeschaltet: Haken und "P" weg, in den Vorlagen bleibt der Haken
            const sichtbar = () => [document.querySelector('.protocol-ui input#edit_protocol').parentElement, $('tpl_protocol').parentElement].map(e => getComputedStyle(e).display !== 'none');
            applyReportSettings({ protocolEnabled: false }); const aus = sichtbar();
            applyReportSettings({ protocolEnabled: true }); o.schalter = [aus, sichtbar()];
            emptyTemplateEditor();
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
        assert.equal(r.datei.name, 'Vorlage X');
        assert.deepEqual(r.nachSpeichern, [3, 'Vorlage X', ['Vorlage X'], false, false]);
        assert.equal(r.export, 'Vorlage X');
        assert.deepEqual(r.vorher, [[true, false, true], 3]);
        assert.match(r.danach, /Felder leeren oder/);
        assert.deepEqual(r.sauber, [[false, false, false], 0]);
        assert.deepEqual(r.geaendert, [false, true, true]);
        assert.deepEqual(r.ohneFrage, [false, false]);
        assert.deepEqual(r.xAbbrechen, [true, 1]);
        assert.deepEqual(r.xVerwerfen, [false, 0, false]);
        assert.deepEqual(r.xSpeichern, [false, true, false]);
        assert.deepEqual(r.geleertNachSpeichern, [0, '']);
        const extra = 'a; b\\c\nzweite';
        assert.equal(r.extraSichtbar, true);
        assert.deepEqual(r.extraDatei, [{ ...step('Mit', 'Text; mit Semikolon', 15, null), extra_text: extra }, step('Ohne', 'x', 0, null)]);
        assert.deepEqual(r.extraGeladen, [[extra, ''], false]);
        // Aus dem Programm: unbekannter Status wird "Offen"; ohne Kennzeichnung bleibt er wie bisher im Text
        assert.deepEqual(r.fremderStatus, [['x;y', 'Offen', 5, 'slave'], ['x;y;Gibt es nicht', 'Offen', 5, 'slave']]);
        assert.deepEqual(r.altFormate, [step('A', '', 0, null), step('A', 'Text', 0, null), step('A', 'Text', 5, null), step('A', 'x;y;z;w;v', 5, 'master')]);
        assert.deepEqual(r.extraBleibt, [0, extra]);
        assert.equal(r.ohneSpalte, false);
        assert.deepEqual(r.kopie, ['Vorlage X', 'Vorlage Y']);
        assert.match(r.frage, /Vorlage X.*Überschreiben/);
        assert.deepEqual(r.nichtUeberschrieben, [false, true]);
        assert.deepEqual(r.ueberschrieben, [true, false, 2]);
        assert.equal(r.feld6, 'Typ 1.5');
        assert.ok(r.datei.content.startsWith('\uFEFF# Mehrzeilig:') || r.datei.content.startsWith('﻿# Mehrzeilig:'));
        assert.deepEqual(r.gelesen, [step('Eins, vorne', '', 0, 'master'), step('Zwei', 'b; mit Semikolon\nzweite Zeile\n\nC:\\neu', 30, 'slave'), step('<b>Drei</b>', 'Ende', 5, null)]);
        assert.equal(r.alt, 'C:\\neu');
        assert.equal(r.feld, 'TEXTAREA');
        assert.equal(r.ersterKlick, 3);
        assert.deepEqual(r.geleert, [0, '']);
        assert.deepEqual(r.geladen, ['Vorlage X', [['Eins, vorne', '', 'master', 0], ['Zwei', 'b; mit Semikolon\nzweite Zeile\n\nC:\\neu', 'slave', 30], ['<b>Drei</b>', 'Ende', '', 5]]]);
        assert.match(r.offenerSchritt, /zuerst übernehmen/);
        assert.equal(r.behalten, 3);
        assert.deepEqual(r.ersetzt, [1, 'Andere']);
        assert.equal(r.nichtGeloescht, true);
        assert.deepEqual(r.geloescht, [false, 0, '', true]);
        assert.deepEqual(r.eingelesen[0], ['Vorlage X', 'Vorlage Y', 'Neu']);
        assert.equal(r.eingelesen[1], true);
        assert.match(r.eingelesen[2], /^1 Vorlage eingelesen\. 1 übersprungen.*Leer/);
        assert.equal(r.ersetztBeimEinlesen, 'ersetzt');
        assert.deepEqual(r.neuerSchritt, [['halb', 'viel Text', 'Schritt hinzufügen'], ['B', 'A']]);
        assert.deepEqual(r.neuGefragt, ['halb', true]);
        assert.deepEqual(r.wandertMit, ['B', 'neu', 'Schritt 3 übernehmen']);
        assert.deepEqual(r.nachEntfernen, ['B', 'neu', 'Schritt 2 übernehmen']);
        assert.deepEqual(r.verdraengt, ['B', 'neu', 'Schritt 1 übernehmen']);
        assert.deepEqual(r.uebernommen, [['B', 'neu'], ['C', '']]);
        assert.deepEqual(r.selbstEntfernt, ['', '', 'Schritt hinzufügen']);
        assert.match(r.nurText[0], /noch nicht hinzugefügt/);
        assert.equal(r.nurText[1], null);
        assert.equal(r.unveraendert, true);
        assert.deepEqual(r.protokoll, [1, [['Mit', 'master', true], ['Ohne', null, false]], [true, false], [true, false], true]);
        assert.deepEqual(r.schalter, [[false, true], [true, true]]);
        assert.equal(r.beideZu, true);
        assert.deepEqual(r.vieleVorlagen, [0, true]);
        assert.deepEqual(r.vieleSchritte, [0, true]);
        assert.deepEqual(r.mittig, [true, true]);
        assert.deepEqual(r.nurGeoeffnet, [true, false, 0]);
        assert.deepEqual(r.zurueck, ['title', 'text', 'minutes', 'role', 'role', 'status'].map(key => ['tpl_' + key, false, true, true, false, 0]));
        assert.deepEqual(r.gleichwertig, [true, false, 0]);
        assert.deepEqual(r.messwertZurueck, [false, true, false, 0]);
        assert.deepEqual(r.uebernommenGleich, [true, false, 0]);
        // Reihenfolge, bearbeiteter Schritt wandert mit, Eingabe bleibt, Markierung nur bei echter Verschiebung
        assert.deepEqual(r.gezogen, [['BCAD', 0, 'halb', 1], ['DBCA', 1, 'halb', 1], ['DCAB', 3, 'halb', 1], ['DCAB', 3, 'halb', 0], ['DCAB', 3, 'halb', 0]]);
        assert.deepEqual(errors, []);
        console.log('PASS: Vorlage anlegen, speichern, kopieren, loeschen und einlesen');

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
            answer = { success: true, data: { id: 1 } };
            button('Speichern'); await wait(); o.gespeichert = [done, templateSteps.length, getUnsavedBeforeUpdate()];
            openTemplateEditor(); $('tpl_title').value = 'halb';
            guardUnsavedBeforeClose(() => done++); button('Verwerfen'); await wait(); o.verworfen = [asked(), done];
            return o;
        })()`);
        assert.deepEqual(g, {
            leer: [], ohneEntwurf: [false, 1], update: ['Vorlagen-Entwurf'],
            gefragt: [true, 1, true, 'Der Vorlagen-Entwurf wurde noch nicht gespeichert'],
            abgebrochen: [1, true, 1], abmelden: [true, 1], gespeichert: [2, 1, []], verworfen: [false, 3]
        });
        console.log('PASS: Ungespeicherter Vorlagen-Entwurf wird beim Schliessen, Abmelden und Update beachtet');
    } catch (err) {
        console.error('FAIL:', err && err.stack || err);
        exitCode = 1;
    }
    app.exit(exitCode);
});
