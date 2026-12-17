/**
 * Schreibt build-info.json (Erstellungsdatum + Update-Notes dieses Builds).
 * Laeuft automatisch vor "npm run build" und wird mit in die app.asar gebaut;
 * das "Über"-Fenster zeigt daraus Datum und Notes der installierten Version.
 */
const fs = require('fs');
const path = require('path');
const { truncateChangelog } = require('./update-shared');

// Gleiche 4000-Zeichen-Grenze wie im Update-Paket: zu alte Versionsbloecke
// fallen komplett weg (siehe truncateChangelog in update-shared.js).
const notesFile = path.join(__dirname, 'update-notes.txt');
const notes = fs.existsSync(notesFile) ? truncateChangelog(fs.readFileSync(notesFile, 'utf-8')) : '';
const info = { builtAt: new Date().toISOString(), notes };
fs.writeFileSync(path.join(__dirname, 'build-info.json'), JSON.stringify(info, null, 2));
console.log('build-info.json geschrieben (' + info.builtAt + ').');
