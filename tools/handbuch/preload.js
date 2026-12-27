const fs = require('fs'), path = require('path');
const ROOT = process.argv.find(a => a.startsWith('--wmroot=')).slice(9), dir = path.join(ROOT, 'tools', 'preview');
const src = fs.readFileSync(path.join(dir, 'stub-preload.js'), 'utf8')
  .replaceAll('Vorschau – keine echten Daten', 'Musterabteilung').replaceAll("'vorschau'", "'m.mustermann'").replace('pageNumbers: true, creator: true }', "pageNumbers: true, creator: true, nameField: true, nameFieldLabel: 'Geprüft von', centralEnabled: true, centralButton: 'Prüfprotokoll', centralTitle: 'Prüfprotokoll', centralNameLabel: 'Geprüft von' }").replaceAll('TEST1', '100234').replaceAll('TEST4', '100241').replaceAll('TEST7', '100247').replaceAll('BC-${1000 + i}', '${100300 + i}')
  .replace(/title: \['Vorbereitung'[\s\S]*?\]\[i\]/, "title: ['Montage Baugruppe 1','Gehäuse vorbereiten','Reklamation: Dichtung','Dichtung einsetzen','Druckprüfung','Typenschild anbringen','Funktionstest','Verpacken','Prüfprotokoll ablegen','Freigabe','Hinweis Versand'][i]")
  .replace("old_value: 'Offen', new_value: 'Erledigt', initials: i === 1 ? '' : (i % 3 ? 'AB' : 'CD')", "old_value: i % 2 ? 'Offen' : 'Muster AG', new_value: i % 2 ? 'Erledigt' : 'Beispiel GmbH', initials: i === 1 ? '' : (i % 3 ? 'a.beispiel' : 'm.mustermann')")
  .replaceAll("kuerzel: 'AB'", "kuerzel: 'a.beispiel'").replaceAll("kuerzel: 'CD'", "kuerzel: 'm.mustermann'")
  .replaceAll("title: 'Hauptschritt'", "title: 'Montage Baugruppe 1'").replaceAll('November 2026', 'Dezember 2026').replaceAll('Oktober 2026', 'November 2026');
const extra = `
;['Montage Baugruppe 1','Gehäuse vorbereiten','Reklamation: Dichtung','Dichtung einsetzen','Druckprüfung','Typenschild anbringen','Funktionstest','Verpacken','Prüfprotokoll ablegen','Freigabe','Hinweis Versand'].forEach((t,i)=>{entries[i].title=t;});
['Umfasst alle Schritte bis zur Druckprüfung.','Gehäuse reinigen und auf Beschädigungen prüfen.','Lieferant anrufen, Termin eintragen.','Dichtfläche fetten, Dichtung ohne Verdrehen einlegen.','Prüfdruck langsam aufbauen und 5 Minuten halten.'].forEach((t,i)=>{entries[i].text=t;});
entries.pop(); entries[4].extra_text='Prüfgerät 3 verwenden.'; entries[4].attachment_count=2;
entries[4].measurements=JSON.stringify([{name:'Prüfdruck',unit:'bar',min:'5,5',max:'6,5',value:'6,1'},{name:'Temperatur Gehäuse',unit:'°C',min:'',max:'60',value:'64'},{name:'Drehmoment',unit:'Nm',min:'40',max:'50',value:''}]);
const TPL='//MARK\\n';
Object.assign(overrides, {
 'templates.list': () => ({success:true,data:[{id:1,name:'Vorlage A'},{id:2,name:'Vorlage B'},{id:3,name:'Wartung klein'}]}),
 'attachments.list': id => ({success:true,data:Number(id)===104?[{id:1,original_name:'Pruefprotokoll.pdf',size:182000,mime_type:'application/pdf',created_at:daysAgo(1)},{id:2,original_name:'Manometer.jpg',size:912000,mime_type:'image/jpeg',created_at:daysAgo(0.5)}]:[]}),
 'db.getStatusHistory': () => ({success:true,data:[{id:2,field_name:'Status',old_value:'In Arbeit',new_value:'Prüfung',status:'Prüfung',changed_at:daysAgo(0.1),initials:'m.mustermann'},{id:1,field_name:'Status',old_value:'Offen',new_value:'In Arbeit',status:'In Arbeit',changed_at:daysAgo(1),initials:'a.beispiel'}]}),
 'trash.count': () => ({success:true,data:2}),
 'trash.list': () => ({success:true,data:[{id:1,kind:'dataset',barcode:'100198',entry_count:9,dataset:{feld1:'A-4698',feld4:'Muster AG',feld3:'Typ 98'},deleted_at:daysAgo(3),deleted_by:'m.mustermann',days_left:27,parent_id:null},{id:2,kind:'entry',barcode:'100234',title:'Zweite Sichtprüfung',deleted_at:daysAgo(5),deleted_by:'a.beispiel',days_left:25,parent_id:null}]})
});
window.startupAPI.onStatus = cb => setTimeout(()=>cb({message:'WorkFlow Manager wird vorbereitet …',detail:''}),50);
window.startupAPI.onPrompt = cb => setTimeout(()=>cb({id:1,type:'info',title:'Anmelden',message:'Bitte mit deinem Konto anmelden.',detail:'',inputs:[{name:'username',label:'Nutzername',value:'m.mustermann'},{name:'password',label:'Passwort',type:'password',autofocus:true},{name:'rememberUsername',label:'Nutzernamen auf diesem PC merken',type:'checkbox',checked:true},{name:'rememberPassword',label:'Nutzernamen & Passwort speichern',type:'checkbox',forceChecked:'rememberUsername'},{name:'autoLogin',label:'Automatisch anmelden',type:'checkbox',forceChecked:'rememberPassword'}],buttons:['Anmelden','Beenden'],defaultId:0,cancelId:1}),100);
`;
new Function('require', '__dirname', 'process', src + extra)(id => require(id.startsWith('.') ? path.join(dir, id) : id), dir, process);
