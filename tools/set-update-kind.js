/**
 * Legt fest, als was die Version aus package.json veroeffentlicht wird.
 * VOR dem Build ausfuehren, die Angabe wird mit eingebaut:
 *
 *   node tools/set-update-kind.js normal     Nutzer koennen es verschieben
 *   node tools/set-update-kind.js pflicht    sofort fuer alle
 *
 * update-kinds.json danach mit committen: Spaetere Versionen brauchen die letzte
 * Pflichtversion (siehe readKinds in update-shared.js).
 */
const fs = require('fs');
const path = require('path');
const shared = require('../update-shared');

// Entscheidend ist nur die hoechste Pflichtversion. Zwei weitere bleiben stehen,
// damit sie nicht verloren geht, wenn eine Version erst als Pflicht eingetragen
// und vor dem Veroeffentlichen doch auf normal gestellt wird.
const KEEP_MANDATORY = 3;

function setKind(source, version, kind) {
    const kinds = shared.readKinds(source);
    kinds.pflicht = kinds.pflicht.filter(v => v !== version);
    if (kind === 'pflicht') kinds.pflicht.push(version);
    kinds.pflicht = kinds.pflicht.sort(shared.compareVersions).slice(-KEEP_MANDATORY);
    return kinds;
}

// Zuletzt veroeffentlichte Pflichtversion, wenn sie in der neuen Liste fehlt und
// dort auch keine neuere steht, sonst null. "version" selbst zaehlt nicht: Sie darf
// beim erneuten Hochladen die Art wechseln.
function findLostMandatory(previousKinds, kinds, version) {
    const highest = list => list.slice().sort(shared.compareVersions).pop() || null;
    const last = highest(shared.readKinds(previousKinds).pflicht.filter(v => v !== version));
    const now = highest(shared.readKinds(kinds).pflicht);
    return last && (!now || shared.compareVersions(now, last) === -1) ? last : null;
}

if (require.main === module) {
    const kind = process.argv[2];
    if (!['normal', 'pflicht'].includes(kind)) {
        console.error('Verwendung: node tools/set-update-kind.js normal|pflicht');
        process.exit(1);
    }
    const version = require('../package.json').version;
    const file = path.join(__dirname, '..', 'update-kinds.json');
    const before = fs.readFileSync(file, 'utf-8');
    const after = JSON.stringify(setKind(JSON.parse(before), version, kind), null, 2) + '\n';
    // Nur bei einer Aenderung schreiben, sonst gilt ein fertiger Build als veraltet
    if (after !== before.replace(/\r\n/g, '\n')) fs.writeFileSync(file, after);
    console.log(`Version ${version}: ${kind}`);
}

module.exports = { setKind, findLostMandatory };
