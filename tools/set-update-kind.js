/**
 * Legt fest, als was die Version aus package.json veroeffentlicht wird.
 * VOR dem Build ausfuehren, die Angabe wird mit eingebaut:
 *
 *   node tools/set-update-kind.js normal     Nutzer koennen es verschieben
 *   node tools/set-update-kind.js pflicht    sofort fuer alle
 *   node tools/set-update-kind.js freigabe   erst wenn ein Admin zustimmt, dann fuer alle Pflicht
 *
 * update-kinds.json danach mit committen: Spaetere Versionen brauchen auch die
 * frueheren Eintraege (siehe evaluateKinds in update-shared.js).
 */
const fs = require('fs');
const path = require('path');
const shared = require('../update-shared');

function setKind(source, version, kind) {
    const kinds = shared.readKinds(source);
    for (const name of ['pflicht', 'freigabe']) {
        kinds[name] = kinds[name].filter(v => v !== version);
        if (name === kind) kinds[name].push(version);
        kinds[name].sort(shared.compareVersions);
    }
    return kinds;
}

if (require.main === module) {
    const kind = process.argv[2];
    if (!['normal', 'pflicht', 'freigabe'].includes(kind)) {
        console.error('Verwendung: node tools/set-update-kind.js normal|pflicht|freigabe');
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

module.exports = { setKind };
