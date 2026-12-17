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
3. Der Admin Bereich ist mit einem eigenen Kennwort geschützt. In einer neuen
   Installation lautet es **`123456`**. **Ändere es sofort** im Admin Bereich.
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
- Das Kennwort für den Admin Bereich liegt gehasht in `config.json` im
  Datenordner.

## Wo liegt was?

| Datei | Ort | Inhalt |
| --- | --- | --- |
| `Workflow Manager.sqlite` | Datenordner | Datensätze, Arbeitsschritte, Verlauf, Einstellungen |
| `Chat.sqlite`, `USERS.sqlite` | Datenordner | Team-Chat, Anmeldeliste und Online-Status |
| `accounts.sqlite` | Datenordner | Konten mit verpacktem Datenbankschlüssel |
| `config.json` | Datenordner | gemeinsame Einstellungen, Admin-Kennwort (gehasht) |
| `attachments/`, `backups/`, `update/` | Datenordner | Anhänge, Backups, Update-Pakete |
| `local-settings.json` | Programmordner | Pfad zum Datenordner |

## Tests

```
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
