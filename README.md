# Workflow Manager

Desktop-App zum Abarbeiten und Dokumentieren von Arbeitsschritten pro Datensatz,
gedacht für kleine Teams, die sich einen gemeinsamen Datenordner (z. B. ein
Netzlaufwerk) teilen. Gebaut mit Electron und einer mit SQLCipher
verschlüsselten SQLite-Datenbank. Die Oberfläche ist deutschsprachig.

## Funktionen

- Datensatz per Barcode öffnen oder anlegen, mit zehn frei benennbaren Stammdaten-Feldern
- Arbeitsschritte mit Status als Liste oder Kanban-Board
- Master/Slave-Schritte: Ein Master wird automatisch erledigt, wenn alle Slaves fertig sind
- Anhänge am Arbeitsschritt, auch per Drag & Drop
- Lückenloser Änderungsverlauf (wer hat wann was geändert)
- Übersicht aller Datensätze mit Fortschritt und Suche über alle Felder
- Arbeitspläne per TXT/CSV oder aus einem Vorlagen-Ordner importieren
- Optionale Zeiterfassung mit Ist/Soll-Vergleich und CSV-Export
- PDF-Export, Druck und Team-Chat
- Nutzerkonten mit Passwort, Datenbank AES-256-verschlüsselt (SQLCipher)
- Automatische, verschlüsselte Backups
- Updates ohne Installer über einen Ordner im gemeinsamen Datenverzeichnis

## Voraussetzungen

- Windows 10 (1803) oder neuer
- Node.js (LTS) und npm zum Bauen

## Entwickeln und starten

```
npm install
npm start
```

`npm install` baut das native Modul `better-sqlite3-multiple-ciphers` per
`electron-rebuild` passend zur Electron-Version.

## Erster Start

1. Die App fragt nach einem Datenordner, z. B. einem Ordner auf dem
   Netzlaufwerk. Der Pfad wird lokal in `local-settings.json` neben dem
   Programm gespeichert.
2. Ist der Ordner leer, erzeugt die App einen zufälligen Datenbankschlüssel und
   legt das erste Nutzerkonto an. Liegt dort schon eine Datenbank, erscheint
   der normale Login.
3. Das erste Konto bekommt Adminlevel. Danach legst du ein Admin-Kennwort fest,
   mit dem sich der Admin Bereich auch von anderen Konten aus öffnen lässt.
   Dort legst du auch weitere Nutzerkonten an und benennst die Stammdaten-Felder.

## Bauen

```
npm run build
```

Ergebnis ist der Ordner `dist/win-unpacked/`. Er wird auf jedem PC **lokal**
abgelegt, nicht auf dem Netzlaufwerk. Der Nutzer braucht Schreibrechte auf
diesen Ordner, weil dort `local-settings.json` liegt und Updates die
`resources/app.asar` tauschen.

## Updates verteilen

```
npm run build
npm run publish-update                 # kleines Update (nur app.asar)
npm run publish-update -- --runtime    # großes Update (kompletter Programmordner)
```

Das Skript schreibt das Paket nach `update-package/update/` und gibt die
Kopier-Reihenfolge aus. Den Inhalt in den Ordner `update` im gemeinsamen
Datenordner kopieren, **`manifest.json` immer zuletzt**. Die Clients prüfen
Größe und SHA-256 jeder Datei, bevor sie ein Update installieren. Ein großes
Update ist nötig, wenn sich Electron oder das SQLCipher-Modul ändert. Das
Skript erkennt das selbst und bricht sonst ab.

Den Änderungstext für das Update pflegt man in `update-notes.txt`, neueste
Version oben.

### Ablauf für den Verteiler

1. Versionsnummer in `package.json` und `APP_VERSION` in `workflow-manager.html`
   erhöhen, Änderungen in `update-notes.txt` eintragen.
2. `npm run build`, danach `npm run publish-update`.
3. Den Inhalt von `update-package/update/` in den Ordner `update` im gemeinsamen
   Datenordner kopieren, `manifest.json` zuletzt. Dateien, die noch kopiert
   werden oder deren Größe/Prüfsumme nicht passt, installiert kein Client.

Die neue Version muss höher sein als die installierte, sonst wird sie ignoriert.

### Pflichtupdate

Mit `--mandatory` wird das Update zur Pflicht. Ohne Zahl gilt es sofort,
mit `--mandatory=<Tage>` (1 bis 30) haben bereits laufende Programme so lange
Zeit. Neu gestartete Programme müssen immer sofort aktualisieren.

```
npm run publish-update -- --mandatory        # sofort für alle
npm run publish-update -- --mandatory=3      # 3 Tage Frist für laufende Programme
```

Die Bat-Dateien fragen nur „Pflichtupdate? [J/N]“ (J = sofort). Eine Frist ist nur beim
Netzlaufwerk sinnvoll: Bei GitHub sperren sich alle, sobald der Erste aktualisiert hat.

Hat jemand ungespeicherte Änderungen (Arbeitsschritt, Stammdaten, Zeitbuchungen), bietet
das Update-Fenster „Erst speichern“ an.

Nutze das zum Beispiel, wenn sich das Datenformat ändert und alte Versionen die
Daten nicht mehr richtig lesen können (so war es bei 3.49.0 mit den Kontorechten).

### Was der Nutzer sieht

- Jedes Programm prüft etwa einmal pro Minute, ob im Ordner `update` eine neuere
  Version liegt. Auch beim Start wird geprüft.
- Gibt es eine, erscheint das Fenster „Update verfügbar“ mit dem Änderungstext
  aus `update-notes.txt`. Mit **Jetzt installieren** lädt das Programm die Dateien,
  beendet sich, tauscht sie aus und startet sich selbst neu. Mit **Später** kann
  der Nutzer weiterarbeiten. Über das Update-Symbol, das danach in der Kopfzeile erscheint, lässt sich
  das Fenster jederzeit wieder öffnen.
- Bei einem Pflichtupdate nach Ablauf der Frist lässt sich das Fenster nicht mehr
  wegklicken.

### Sicherheit beim Austausch

- Beim kleinen Update wird die alte `app.asar` erst zu `app.asar.bak` umbenannt
  und erst nach erfolgreichem Austausch gelöscht. Schlägt der Austausch fehl,
  wird sie automatisch wiederhergestellt, das Programm startet weiter.
- Beim großen Update wird der Programmordner ausgetauscht. Bei einem Fehler wird
  die alte Version zurückgespielt und der Vorgang im Log vermerkt.
- Vor dem Laden prüft das Programm, ob es aus demselben Ordner noch einmal läuft,
  und bricht dann mit einem Hinweis ab. Scheitert der Austausch trotzdem, steht der
  Grund beim nächsten Start im Update-Fenster.
- Die Prüfung nutzt PowerShell und entfällt, wenn PowerShell auf dem PC gesperrt ist.
  Entpackt wird in der App selbst, für den Austausch wird nur `cmd.exe` gebraucht.
- Die Daten (Datenbanken, `config.json`, `local-settings.json`) liegen außerhalb
  und werden nie angetastet.
- Ein Update kann ohne Netzlaufwerk-Zugriff nicht installiert werden. Der Nutzer
  braucht Schreibrechte auf den Programmordner.

Den Ablauf testet `npm run test:update`.

### Update-Quelle GitHub

Im Admin Bereich (Karte „Update-Quelle“) lässt sich zwischen **Netzlaufwerk** (wie oben)
und **GitHub** umstellen. Die Einstellung gilt für alle Nutzer. **Standard ist GitHub**, solange kein Admin umstellt. Sie liegt in der verschlüsselten
Datenbank, damit sie niemand mit einem Editor ändern kann: Der Ordner `update` prüft keine
Signatur, dort sollte nur der Verteiler Schreibrechte haben.

Bei GitHub holt jedes Programm beim Start und danach stündlich `manifest.json` und
`manifest.sig` vom neuesten Release (`releases/latest/download/…`). Ohne gültige
Ed25519-Signatur wird nichts beachtet. Das Paket selbst wird erst beim Installieren
geladen und gegen Größe und SHA-256 aus dem signierten Manifest geprüft.

Einmalig den Signaturschlüssel erzeugen:

```
node tools/update-keygen.js        # privat: %USERPROFILE%\.workflow-manager\update-signing-key.pem
```

Der **private Schlüssel** bleibt nur auf dem Verteiler-Rechner (Backup anlegen, nie ins
Repo). Der öffentliche steht in `update-public-key.js` und ist in die App eingebaut.

Veröffentlichen (benötigt die GitHub-CLI `gh`, angemeldet):

```
npm run build
npm run publish-update -- --github                 # kleines Update als Release v<version>
npm run publish-update -- --github --runtime       # großes Update
npm run publish-update -- --github --mandatory     # Pflichtupdate
```

Das Release wird zuerst als Entwurf hochgeladen und erst danach veröffentlicht, damit
kein Programm ein halbes Release sieht. Ohne `--github` wird nichts hochgeladen.

**Pflichtupdate bei GitHub:** Läuft ein Programm bereits auf der Version eines
Pflicht-Releases, trägt es sie als Mindestversion in `USERS.sqlite` ein (`app_meta`,
steigt nur). Ältere Programme sehen das beim Prüfen (jede Minute) und zeigen das
Update-Fenster ohne „Später“. Ist GitHub dann nicht erreichbar, steht der Grund im
Fenster. Der Test dazu: `npm run test:min-version`.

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

- **Es gibt ein Konto mit Adminlevel:** damit anmelden und im Admin Bereich ein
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
| `Chat.sqlite`, `USERS.sqlite` | Datenordner | Team-Chat, Anmeldeliste und Online-Status |
| `accounts.sqlite` | Datenordner | Konten mit verpacktem Datenbankschlüssel |
| `config.json` | Datenordner | gemeinsame Einstellungen |
| `attachments/`, `backups/`, `update/` | Datenordner | Anhänge, Backups, Update-Pakete |
| `local-settings.json` | Programmordner | Pfad zum Datenordner |

## Tests

```
npm run test:account-rights
npm run test:update
npm run test:master-slave
npm run test:time-bookings
npm run test:field-labels
```

Weitere Tests stehen in `package.json` unter `scripts`. Die meisten laufen in
Electron mit einer temporären Datenbank.

## Lizenz

MIT, siehe [LICENSE](LICENSE). Hinweise zu Komponenten Dritter (Electron,
SQLite3MultipleCiphers, Lucide-Icons) stehen in
[THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt).
