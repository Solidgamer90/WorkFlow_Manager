# WorkFlow Manager

Desktop-App zum Abarbeiten und Dokumentieren von Arbeitsschritten pro Datensatz,
gedacht für kleine Teams, die sich einen gemeinsamen Datenordner (z. B. ein
Netzlaufwerk) teilen. Gebaut mit Electron und einer mit SQLCipher
verschlüsselten SQLite-Datenbank. Die Oberfläche ist deutschsprachig.

## Funktionen

- Datensatz per Kennung öffnen oder anlegen, mit zehn frei benennbaren Stammdaten-Feldern
- Arbeitsschritte mit Status als Liste oder Kanban-Board
- Master/Slave-Schritte: Ein Master wird automatisch erledigt, wenn alle Slaves fertig sind
- Anhänge am Arbeitsschritt, auch per Drag & Drop (Anhänge sind unverschlüsselt abgelegt)
- Lückenloser Änderungsverlauf (wer hat wann was geändert)
- Papierkorb für Datensätze und Arbeitsschritte: 30 Tage lang wiederherstellbar (mit Adminlevel)
- Kennung eines Datensatzes nachträglich ändern (mit Adminlevel)
- Übersicht aller Datensätze mit Fortschritt und Suche über alle Felder
- Archiv: Datensätze gesammelt archivieren und zurückholen (mit Adminlevel oder Teamleitung)
- Arbeitsplan-Vorlagen in der Datenbank erstellen, ändern, kopieren und löschen; TXT/CSV-Dateien einlesen und als TXT exportieren
- Messwerte in den Arbeitsschritten protokollieren inkl. einstellbarer 
Einheit
- Messwerte einer Vorlage über viele Anlagen auswerten (Mittelwert, Streuung, Überschreitungen) und als CSV exportieren (mit Adminlevel oder Teamleitung)
- Optionale Zeiterfassung mit Ist/Soll-Vergleich und CSV-Export
- Chat (abschaltbar, nicht für reine Leserechte): Team-Chat und Direktchats zwischen zwei Nutzern, Datensätze teilen, Meldung bei neuen Nachrichten
- PDF-Export und Druck mit Vorschau, dazu auf Wunsch ein zentral festgelegter Ausdruck mit eigenem Knopf
- Nutzerkonten mit Passwort, Datenbank AES-256-verschlüsselt (SQLCipher)
- Rollen je Konto: Schreibrechte, Teamleitung (Admin-Funktionen der Startseite) oder Adminlevel
- Automatische, verschlüsselte Backups
- Updates ohne Installer, im Normalfall über GitHub

## Voraussetzungen

- Windows 10 (1803) oder neuer
- Der Programmordner liegt auf jedem PC **lokal**, nicht auf dem Netzlaufwerk
- Schreibrechte auf den Programmordner, weil dort `local-settings.json` liegt und
  Updates die `resources/app.asar` tauschen

## Neu installieren

Die `runtime-<Version>.zip` im GitHub-Release ist das komplette Programm für neue
Installationen: in einen lokalen Ordner mit Schreibrechten entpacken und
`Workflow Manager.exe` starten. Die `app-<Version>.asar` allein reicht dafür nicht, sie
aktualisiert nur eine bestehende Installation. Kommt der PC zu einem Datenordner dazu, in
dem die neueste Version noch nicht freigegeben ist (siehe „Updates“), nimm die Version,
die dort verwendet wird.

## Erster Start

1. Die App fragt nach einem Datenordner, z. B. einem Ordner auf dem
   Netzlaufwerk. Der Pfad wird lokal in `local-settings.json` neben dem
   Programm gespeichert.
2. Ist der Ordner leer, erzeugt die App einen zufälligen Datenbankschlüssel und
   legt das erste Nutzerkonto an. Liegt dort schon eine Datenbank, erscheint
   der normale Login.
3. Das erste Konto bekommt Adminlevel. Danach legst du ein Admin-Kennwort fest,
   mit dem sich die Einstellungen auch von anderen Konten aus öffnen lassen.
   Dort legst du auch weitere Nutzerkonten an und benennst die Stammdaten-Felder.

## Updates

Updates kommen im Normalfall über GitHub. Alternativ kann ein Admin in den Einstellungen
(Karte „Update-Quelle“) auf das Netzlaufwerk umstellen. Die Einstellung gilt für alle Nutzer.

**Update über das Netzlaufwerk bereitstellen:** Die Update-Dateien werden aus dem
GitHub-Release der gewünschten Version heruntergeladen und in den Ordner `update`
im gemeinsamen Datenordner kopiert. Benötigt werden:

- `app-<Version>.asar` (das normale Update)
- `manifest.json`
- `runtime-<Version>.zip`, wenn das Release eine enthält (nötig für Programme, bei denen sich
  Electron oder das SQLCipher-Modul geändert hat)

`manifest.sig` wird für das Netzlaufwerk nicht gebraucht. Die `manifest.json` immer
**zuletzt** kopieren, weil die App sie als Startsignal für das Update liest. Alte Dateien
im Ordner dürfen liegen bleiben.

**Normales Update (GitHub oder Netzlaufwerk):** Die App meldet „Update verfügbar“ mit dem
Änderungstext. Der Nutzer kann mit **Jetzt installieren** sofort aktualisieren oder mit
**Später** weiterarbeiten. Bei der Installation beendet sich die App, tauscht die
`resources/app.asar` aus und startet neu. Nur bei Änderungen an Electron oder am
SQLCipher-Modul wird der ganze Programmordner ausgetauscht. Schlägt der Austausch fehl,
wird die alte Version wiederhergestellt.

**Pflichtupdate über das Netzlaufwerk:** Das Programm prüft jede Minute den Ordner `update`.
Bei einem Pflichtupdate muss sofort installiert werden, weiterarbeiten ist nicht möglich.

**Pflichtupdate über GitHub:** Die App sucht beim Start und danach alle 60 Minuten nach
Updates. Bei einem Pflichtupdate wird das Update angezeigt und die App gesperrt, bis der
Nutzer auf Installieren klickt. Läuft eine App auf der neuen Version, trägt sie diese als
Mindestversion in die Datenbank ein. Alle anderen Instanzen mit demselben
Konfigurationsordner sperren sich dann und müssen ebenfalls aktualisieren.

**Update mit Admin-Freigabe (GitHub):** Große Updates können so veröffentlicht werden, dass
nur Admins den Knopf „Update“ in der Kopfzeile sehen. Im Fenster entscheiden sie:

- **Freigeben und installieren:** Zuerst wird der PC des Admins aktualisiert. Startet die neue
  Version dort, ist sie für alle anderen Pflicht.
- **Später:** Der Knopf bleibt stehen.
- **Überspringen:** Das gilt für alle Admins. Bis zum nächsten großen Update oder Pflichtupdate
  kommen auch keine kleineren Updates. In der Karte „Update-Quelle“ lässt es sich weiterhin
  freigeben.

Wird eine nicht freigegebene Version von Hand installiert, startet sie erst, wenn ein Admin
zustimmt. Beim Netzlaufwerk gibt es diese Entscheidung nicht: Dort ist ein solches Update
Pflicht, sobald die Dateien im Ordner `update` liegen.

Welche Versionen Pflicht waren oder eine Freigabe brauchen, steht in `update-kinds.json`
(gesetzt mit `node tools/set-update-kind.js normal|pflicht|freigabe` vor dem Build).

Hat jemand ungespeicherte Änderungen, bietet das Update-Fenster „Erst speichern“ an.
Die Daten (Datenbanken, `config.json`, `local-settings.json`) liegen außerhalb des
Programmordners und werden nie angetastet.

## Mehrbenutzerbetrieb auf einem Netzlaufwerk

Jeder Nutzer startet die App lokal, alle öffnen dieselbe Datenbankdatei. Dafür
nutzt die App das klassische Rollback-Journal statt WAL, wartet bei Sperren
(`busy_timeout` plus eigene Wiederholungen) und schreibt Importe in einer
Transaktion.

**Wichtig:** SQLite auf einem Netzlaufwerk mit mehreren schreibenden Prozessen
wird von den SQLite-Entwicklern nicht empfohlen, weil das Sperren vom
Netzwerk-Dateisystem abhängt. Für wenige Nutzer mit kurzen Schreibzugriffen
funktioniert es in der Praxis, ein Restrisiko bleibt. Regelmäßige Backups sind
deshalb Pflicht.

## Verschlüsselung und Konten

- `Workflow Manager.sqlite`, `Chat.sqlite` und `USERS.sqlite` sind mit
  SQLCipher verschlüsselt und teilen einen zufälligen 256-Bit-Schlüssel.
- Der Schlüssel liegt nie im Klartext vor. Er steckt pro Konto in
  `accounts.sqlite`, verpackt mit AES-256-GCM und einem per scrypt aus dem
  Passwort abgeleiteten Schlüssel.
- **Geht `accounts.sqlite` verloren oder kennt niemand mehr ein Passwort, sind
  die Daten nicht wiederherstellbar.** `accounts.sqlite` deshalb mitsichern.
- Adminlevel und Schreibrecht der Konten sowie das Admin-Kennwort (als Hash)
  liegen verschlüsselt in `Workflow Manager.sqlite`. Änderungen an
  `accounts.sqlite` oder `config.json` geben niemandem Rechte. Wer ein Konto
  **und** Programmierkenntnisse hat, lässt sich damit nicht aufhalten, weil
  jeder angemeldete PC den Datenbankschlüssel kennt.
- In `config.json` und `accounts.sqlite` stehen nur noch Platzhalter bzw. Kopien
  für Versionen vor 3.49.0.

### Admin-Kennwort vergessen

- **Es gibt ein Konto mit Adminlevel:** damit anmelden und in den Einstellungen ein
  neues Admin-Kennwort setzen. Das alte wird nicht abgefragt.
- **Es gibt keines:** Wiederherstellung mit der `Key.txt`, die bei der Einrichtung
  gespeichert wurde. **Alle Konten müssen danach neu angelegt werden**, die
  Daten bleiben erhalten.
  1. Die App auf allen Rechnern schließen.
  2. `accounts.sqlite` aus dem Datenordner an einen anderen Ort verschieben.
  3. Die App starten, die `Key.txt` auswählen und ein Konto anlegen. Es bekommt
     Adminlevel.
  4. Ein neues Admin-Kennwort festlegen und die übrigen Konten neu anlegen.
  5. Die dabei neben dem Programm gespeicherte `Key.txt` wieder löschen.

Ohne `Key.txt` und ohne Konto mit Adminlevel gibt es keinen Weg zurück. Verwahre
die `Key.txt` sicher und nicht im Datenordner.

## Wo liegt was?

| Datei | Ort | Inhalt |
| --- | --- | --- |
| `Workflow Manager.sqlite` | Datenordner | Datensätze, Arbeitsschritte, Verlauf, Einstellungen, Rechte der Konten, Admin-Kennwort (gehasht) |
| `Chat.sqlite`, `USERS.sqlite` | Datenordner | Team-Chat und Direktchats, Anmeldeliste und Online-Status |
| `accounts.sqlite` | Datenordner | Konten mit verpacktem Datenbankschlüssel |
| `config.json` | Datenordner | gemeinsame Einstellungen |
| `attachments/`, `backups/` | Datenordner | Anhänge, Backups |
| `local-settings.json` | Programmordner | Pfad zum Datenordner |

## Tests

```
npm run test:account-rights
npm run test:update
npm run test:update-approval
npm run test:master-slave
npm run test:time-bookings
npm run test:field-labels
npm run test:trash
```

Weitere Tests stehen in `package.json` unter `scripts`. Die meisten laufen in
Electron mit einer temporären Datenbank.

## Datenschutz und Verantwortung

Der WorkFlow Manager speichert personenbezogene Daten: Kontonamen, Änderungsverlauf,
Zeitpunkt der letzten Aktivität, Chatnachrichten und, falls eingeschaltet, Arbeitszeiten.
Alle Daten liegen im Datenordner des Betreibers, der Entwickler hat keinen Zugriff darauf.

Wer das Programm einsetzt, besonders gewerblich, ist selbst dafür verantwortlich, die
geltenden Vorschriften einzuhalten, z. B. Datenschutz und Mitbestimmung. Die
Nutzungsvereinbarung im Programm ist eine Vorlage und keine Rechtsberatung.
Zeiterfassung und Chat lassen sich abschalten.

Das Programm ist ein privates Projekt. Es gibt keinen Anspruch auf Support,
Fehlerbehebung oder Weiterentwicklung.

## Lizenz

MIT, siehe [LICENSE](LICENSE). Hinweise zu Komponenten Dritter (Electron,
SQLite3MultipleCiphers, Lucide-Icons) stehen in
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
