// Workflow Manager – Copyright © 2026 Kevin Lutter. MIT-Lizenz, siehe LICENSE.
//
// PAPIERKORB UND BARCODE-AENDERUNG
//
// Beim Loeschen wird alles Zugehoerige als JSON-Paket in die Tabelle "trash"
// gelegt und danach wie bisher geloescht. Bestehende Abfragen (Uebersicht,
// Suche, Fortschritt, Export ...) sehen Geloeschtes dadurch gar nicht erst.
//
// Arten:  'dataset' = kompletter Datensatz
//         'entry'   = einzelner Arbeitsschritt
//         'plan'    = alle Arbeitsschritte, die ein Import ersetzt hat
//
// parent_id: Wird ein Datensatz geloescht, haengen die schon im Papierkorb
// liegenden Schritte dieses Barcodes an dessen Paket. So bleiben sie von einem
// spaeter neu angelegten Datensatz mit demselben Barcode getrennt.
//
// Alle Funktionen arbeiten OHNE eigene Transaktion - db.js umschliesst sie.
// Anhangdateien bleiben liegen, bis das Paket endgueltig geloescht wird.

const RETENTION_DAYS = 30;

// Abstand zur Uhr des Dateiservers. Loeschzeit und 30-Tage-Frist duerfen nicht
// von der Uhr des einzelnen PCs abhaengen.
let clockOffset = 0;

function setServerTime(serverMs) {
    clockOffset = serverMs - Date.now();
}

function now() {
    return Date.now() + clockOffset;
}

function userError(message) {
    const err = new Error(message);
    err.isUserError = true;
    return err;
}

function ensureSchema(db) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS trash (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            kind TEXT NOT NULL,
            barcode TEXT NOT NULL,
            title TEXT NOT NULL DEFAULT '',
            entry_count INTEGER NOT NULL DEFAULT 0,
            parent_id INTEGER,
            deleted_at TEXT NOT NULL,
            deleted_by TEXT NOT NULL DEFAULT '',
            payload TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS idx_trash_barcode ON trash(barcode);
        -- Damit PCs, die den alten Barcode offen haben, zum neuen wechseln
        CREATE TABLE IF NOT EXISTS barcode_renames (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            old_barcode TEXT NOT NULL,
            new_barcode TEXT NOT NULL,
            renamed_at TEXT NOT NULL
        );
        -- Schritte endgueltig geloeschter Datensaetze, zu denen es noch
        -- Zeitbuchungen gibt (siehe renameBarcode)
        CREATE TABLE IF NOT EXISTS purged_dataset_entries (
            entry_id INTEGER PRIMARY KEY
        );
    `);
}

// Fuegt eine gesicherte Zeile wieder ein. Spalten, die es (noch) nicht gibt,
// werden ausgelassen; neu hinzugekommene bekommen ihren Standardwert.
function insertRow(db, table, row) {
    const columns = db.prepare(`PRAGMA table_info(${table})`).all()
        .map(c => c.name)
        .filter(name => Object.prototype.hasOwnProperty.call(row, name));
    db.prepare(`INSERT INTO ${table} (${columns.join(', ')}) VALUES (${columns.map(() => '?').join(', ')})`)
        .run(...columns.map(name => row[name]));
}

function collectEntryChildren(db, entries) {
    const statusHistory = [];
    const attachments = [];
    const historyStmt = db.prepare('SELECT * FROM status_history WHERE entry_id = ? ORDER BY id');
    const attachmentStmt = db.prepare('SELECT * FROM attachments WHERE entry_id = ? ORDER BY id');
    entries.forEach(entry => {
        historyStmt.all(entry.id).forEach(row => statusHistory.push(row));
        attachmentStmt.all(entry.id).forEach(row => attachments.push(row));
    });
    return { statusHistory, attachments };
}

function insertEntries(db, payload, barcode) {
    payload.entries.forEach(entry => insertRow(db, 'entries', { ...entry, barcode }));
    (payload.statusHistory || []).forEach(row => insertRow(db, 'status_history', row));
    (payload.attachments || []).forEach(row => insertRow(db, 'attachments', row));
}

function addPackage(db, { kind, barcode, title, entryCount, deletedBy, payload }) {
    return Number(db.prepare(`
        INSERT INTO trash (kind, barcode, title, entry_count, deleted_at, deleted_by, payload)
        VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(kind, barcode, title || '', entryCount, new Date(now()).toISOString(), deletedBy || '', JSON.stringify(payload)).lastInsertRowid);
}

function orderedEntries(db, barcode) {
    return db.prepare('SELECT * FROM entries WHERE barcode = ? ORDER BY sort_order ASC, id ASC').all(barcode);
}

// Platz direkt hinter dem naechsten noch vorhandenen Vorgaenger.
function positionAfterPrevious(currentIds, previousIds) {
    for (let i = (previousIds || []).length - 1; i >= 0; i--) {
        const found = currentIds.indexOf(previousIds[i]);
        if (found !== -1) return found + 1;
    }
    return 0;
}

// Reihenfolge samt der einzeln geloeschten Schritte, die noch im Papierkorb
// liegen (zuletzt geloeschte zuerst eingesetzt). Nur so bleibt die Position
// eindeutig, wenn mehrere Schritte geloescht und zurueckgeholt werden.
function orderIncludingTrash(db, barcode) {
    const ids = orderedEntries(db, barcode).map(row => row.id);
    db.prepare("SELECT payload FROM trash WHERE barcode = ? AND kind = 'entry' AND parent_id IS NULL ORDER BY id DESC").all(barcode)
        .forEach(row => {
            const payload = JSON.parse(row.payload);
            ids.splice(positionAfterPrevious(ids, payload.previousIds), 0, payload.entries[0].id);
        });
    return ids;
}

// ---------- In den Papierkorb ----------

function moveDataset(db, barcode, deletedBy) {
    const dataset = db.prepare('SELECT * FROM datasets WHERE barcode = ?').get(barcode);
    if (!dataset) return null;
    const entries = orderedEntries(db, barcode);
    const stammdatenHistory = db.prepare('SELECT * FROM stammdaten_history WHERE barcode = ? ORDER BY id').all(barcode);
    const id = addPackage(db, {
        kind: 'dataset', barcode, entryCount: entries.length, deletedBy,
        payload: { dataset, stammdatenHistory, entries, ...collectEntryChildren(db, entries) }
    });
    db.prepare("UPDATE trash SET parent_id = ? WHERE barcode = ? AND parent_id IS NULL AND kind <> 'dataset'").run(id, barcode);
    db.prepare('DELETE FROM datasets WHERE barcode = ?').run(barcode);
    return id;
}

function moveEntry(db, entryId, deletedBy) {
    const entry = db.prepare('SELECT * FROM entries WHERE id = ?').get(entryId);
    if (!entry) return null;
    const order = orderIncludingTrash(db, entry.barcode);
    const id = addPackage(db, {
        kind: 'entry', barcode: entry.barcode, title: entry.title, entryCount: 1, deletedBy,
        payload: {
            entries: [entry], ...collectEntryChildren(db, [entry]),
            // Vorgaenger beim Loeschen - daraus ergibt sich die alte Position,
            // auch wenn inzwischen umsortiert wurde.
            previousIds: order.slice(0, order.indexOf(entry.id))
        }
    });
    db.prepare('DELETE FROM entries WHERE id = ?').run(entry.id);
    return id;
}

function movePlan(db, barcode, deletedBy) {
    const entries = orderedEntries(db, barcode);
    if (!entries.length) return null;
    const id = addPackage(db, {
        kind: 'plan', barcode, entryCount: entries.length, deletedBy,
        payload: { entries, ...collectEntryChildren(db, entries) }
    });
    db.prepare('DELETE FROM entries WHERE barcode = ?').run(barcode);
    return id;
}

// ---------- Anzeigen ----------

function list(db) {
    const current = now();
    return db.prepare('SELECT * FROM trash ORDER BY id DESC').all().map(row => {
        const { payload, ...info } = row;
        const data = JSON.parse(payload);
        const expires = Date.parse(row.deleted_at) + RETENTION_DAYS * 86400000;
        return {
            ...info,
            dataset: data.dataset || null,
            attachment_count: (data.attachments || []).length,
            days_left: Math.max(0, Math.ceil((expires - current) / 86400000))
        };
    });
}

function count(db) {
    return db.prepare('SELECT COUNT(*) AS n FROM trash').get().n;
}

function findDatasets(db, barcode) {
    return db.prepare(`
        SELECT id, barcode, entry_count, deleted_at, deleted_by FROM trash
        WHERE kind = 'dataset' AND barcode = ? ORDER BY id DESC
    `).all(barcode);
}

function storedNames(db) {
    const names = new Set();
    db.prepare('SELECT payload FROM trash').all().forEach(row => {
        (JSON.parse(row.payload).attachments || []).forEach(a => names.add(a.stored_name));
    });
    return names;
}

// ---------- Endgueltig loeschen ----------

// Liefert die Anhang-Zeilen, deren Dateien der Aufrufer danach entfernt.
// Zu einem Datensatz-Paket gehoerende Schritte gehen mit, sie waeren ohne ihn
// nicht mehr wiederherstellbar.
function purge(db, id) {
    const rows = db.prepare('SELECT id, kind, parent_id, payload FROM trash WHERE id = ? OR parent_id = ?').all(id, id);
    const attachments = [];
    const remove = db.prepare('DELETE FROM trash WHERE id = ?');
    const rememberEntry = db.prepare(`
        INSERT OR IGNORE INTO purged_dataset_entries (entry_id)
        SELECT DISTINCT entry_id FROM time_entries WHERE entry_id = ?
    `);
    rows.forEach(row => {
        const payload = JSON.parse(row.payload);
        (payload.attachments || []).forEach(a => attachments.push(a));
        if (row.kind === 'dataset' || row.parent_id !== null) payload.entries.forEach(e => rememberEntry.run(e.id));
        remove.run(row.id);
    });
    return attachments;
}

function expiryCutoff() {
    return new Date(now() - RETENTION_DAYS * 86400000).toISOString();
}

function hasExpired(db) {
    return !!db.prepare('SELECT 1 FROM trash WHERE deleted_at < ? LIMIT 1').get(expiryCutoff());
}

function purgeExpired(db) {
    return db.prepare('SELECT id FROM trash WHERE deleted_at < ?').all(expiryCutoff())
        .flatMap(row => purge(db, row.id));
}

// ---------- Wiederherstellen ----------

// Traegt den neuen Barcode in das Stammdatenfeld ein, das beim Anlegen
// automatisch den Barcode bekommt (nur wenn dort noch der alte steht).
function mirrorBarcode(dataset, mirrorField, oldBarcode, newBarcode) {
    if (mirrorField && mirrorField !== 'barcode' && dataset[mirrorField] === oldBarcode) {
        return { ...dataset, barcode: newBarcode, [mirrorField]: newBarcode };
    }
    return { ...dataset, barcode: newBarcode };
}

function addBarcodeHistory(db, oldBarcode, newBarcode, initials) {
    db.prepare(`
        INSERT INTO stammdaten_history (barcode, field_name, old_value, new_value, changed_at, initials)
        VALUES (?, 'Barcode', ?, ?, ?, ?)
    `).run(newBarcode, oldBarcode, newBarcode, new Date().toISOString(), initials || '');
}

function freeRestoredBarcode(db, barcode) {
    const exists = db.prepare('SELECT 1 FROM datasets WHERE barcode = ?');
    let candidate = barcode;
    for (let n = 1; exists.get(candidate); n++) {
        candidate = `${barcode}_restored${n === 1 ? '' : n}`;
    }
    return candidate;
}

function setSnapshotBarcode(db, entryIds, barcode) {
    const update = db.prepare('UPDATE time_entries SET barcode_snapshot = ? WHERE entry_id = ?');
    entryIds.forEach(id => update.run(barcode, id));
}

function restoreDataset(db, pkg, payload, { restoredBy, mirrorField }) {
    const barcode = freeRestoredBarcode(db, pkg.barcode);
    const renamed = barcode !== pkg.barcode;
    insertRow(db, 'datasets', mirrorBarcode(payload.dataset, mirrorField, pkg.barcode, barcode));
    (payload.stammdatenHistory || []).forEach(row => insertRow(db, 'stammdaten_history', { ...row, barcode }));
    insertEntries(db, payload, barcode);

    if (renamed) {
        const entryIds = payload.entries.map(e => e.id);
        db.prepare('SELECT payload FROM trash WHERE parent_id = ?').all(pkg.id)
            .forEach(child => JSON.parse(child.payload).entries.forEach(e => entryIds.push(e.id)));
        setSnapshotBarcode(db, entryIds, barcode);
        addBarcodeHistory(db, pkg.barcode, barcode, restoredBy);
    }
    db.prepare('UPDATE trash SET parent_id = NULL, barcode = ? WHERE parent_id = ?').run(barcode, pkg.id);
    return { barcode, renamed };
}

function restoreEntry(db, pkg, payload, reconcile) {
    const entry = payload.entries[0];
    const currentIds = orderedEntries(db, pkg.barcode).map(row => row.id);
    const position = positionAfterPrevious(currentIds, payload.previousIds);
    const renumber = db.prepare('UPDATE entries SET sort_order = ? WHERE id = ?');
    currentIds.forEach((id, index) => renumber.run(index < position ? index : index + 1, id));
    insertEntries(db, { ...payload, entries: [{ ...entry, sort_order: position }] }, pkg.barcode);
    setSnapshotBarcode(db, [entry.id], pkg.barcode);
    const autoCompletedMasters = reconcile(db, pkg.barcode);

    // Ein offener Slave unter einem bereits gemeldeten Master: nichts
    // automatisch zuruecksetzen, aber darauf hinweisen.
    let warning = '';
    const done = db.prepare('SELECT name FROM status_options WHERE master_done_status = 1 ORDER BY id LIMIT 1').get();
    const status = db.prepare('SELECT counts_as_done FROM status_options WHERE name = ?').get(entry.status);
    if (done && entry.role === 'slave' && !(status && status.counts_as_done)) {
        const master = orderedEntries(db, pkg.barcode).slice(0, position).reverse().find(row => row.role === 'master');
        if (master && master.status === done.name) {
            warning = `Der Master "${master.title}" steht bereits auf "${done.name}", der wiederhergestellte Slave ist noch offen. Bitte prüfen.`;
        }
    }
    return { barcode: pkg.barcode, warning, autoCompletedMasters };
}

// Status, die geloescht wurden, waehrend die Schritte im Papierkorb lagen.
// "NEUANLAGE" steht nie in status_options und ist trotzdem gueltig.
function missingStatusWarning(db, entries) {
    const exists = db.prepare('SELECT 1 FROM status_options WHERE name = ?');
    const missing = [...new Set(entries.map(e => e.status))]
        .filter(name => name && name !== 'NEUANLAGE' && !exists.get(name));
    if (!missing.length) return '';
    return `Diesen Status gibt es nicht mehr: ${missing.map(name => `"${name}"`).join(', ')}. Bitte bei den wiederhergestellten Schritten einen neuen wählen.`;
}

function restore(db, id, { restoredBy = '', mirrorField = '', reconcile }) {
    const pkg = db.prepare('SELECT * FROM trash WHERE id = ?').get(id);
    if (!pkg) throw userError('Dieser Eintrag ist nicht mehr im Papierkorb.');
    const payload = JSON.parse(pkg.payload);
    let result;

    if (pkg.kind === 'dataset') {
        result = restoreDataset(db, pkg, payload, { restoredBy, mirrorField });
    } else {
        if (pkg.parent_id !== null) {
            throw userError('Der zugehörige Datensatz liegt selbst im Papierkorb. Bitte zuerst den Datensatz wiederherstellen.');
        }
        if (!db.prepare('SELECT 1 FROM datasets WHERE barcode = ?').get(pkg.barcode)) {
            throw userError(`Den Datensatz ${pkg.barcode} gibt es nicht mehr.`);
        }
        if (pkg.kind === 'entry') {
            result = restoreEntry(db, pkg, payload, reconcile);
        } else {
            // Arbeitsplan: tauschen - die jetzigen Schritte kommen als neues
            // Paket in den Papierkorb, es geht also nichts verloren.
            movePlan(db, pkg.barcode, restoredBy);
            insertEntries(db, payload, pkg.barcode);
            setSnapshotBarcode(db, payload.entries.map(e => e.id), pkg.barcode);
            result = { barcode: pkg.barcode };
        }
    }

    db.prepare('DELETE FROM trash WHERE id = ?').run(pkg.id);
    const warning = [result.warning, missingStatusWarning(db, payload.entries)].filter(Boolean).join(' ');
    return { kind: pkg.kind, renamed: false, autoCompletedMasters: [], ...result, warning };
}

// ---------- Barcode aendern ----------

function renameBarcode(db, oldBarcode, newBarcode, { changedBy = '', mirrorField = '' } = {}) {
    const dataset = db.prepare('SELECT * FROM datasets WHERE barcode = ?').get(oldBarcode);
    if (!dataset) throw userError('Der Datensatz wurde inzwischen gelöscht oder umbenannt. Bitte neu laden.');
    if (!newBarcode) throw userError('Barcode darf nicht leer sein.');
    if (newBarcode === oldBarcode) throw userError('Der neue Barcode ist mit dem bisherigen identisch.');
    if (db.prepare('SELECT 1 FROM datasets WHERE barcode = ?').get(newBarcode)) {
        throw userError(`Der Barcode ${newBarcode} ist bereits vergeben.`);
    }

    // Zeitbuchungen geloeschter Datensaetze mit demselben Barcode bleiben beim
    // alten Barcode, alle anderen ziehen mit um.
    // Das gilt auch, wenn der Datensatz schon endgueltig geloescht ist.
    const trashedDatasetEntryIds = new Set(db.prepare('SELECT entry_id FROM purged_dataset_entries').all().map(row => row.entry_id));
    db.prepare("SELECT payload FROM trash WHERE kind = 'dataset' OR parent_id IS NOT NULL").all()
        .forEach(row => JSON.parse(row.payload).entries.forEach(e => trashedDatasetEntryIds.add(e.id)));

    insertRow(db, 'datasets', mirrorBarcode(dataset, mirrorField, oldBarcode, newBarcode));
    db.prepare('UPDATE entries SET barcode = ? WHERE barcode = ?').run(newBarcode, oldBarcode);
    db.prepare('UPDATE stammdaten_history SET barcode = ? WHERE barcode = ?').run(newBarcode, oldBarcode);
    db.prepare('DELETE FROM datasets WHERE barcode = ?').run(oldBarcode);
    db.prepare("UPDATE trash SET barcode = ? WHERE barcode = ? AND parent_id IS NULL AND kind <> 'dataset'")
        .run(newBarcode, oldBarcode);

    const updateSnapshot = db.prepare('UPDATE time_entries SET barcode_snapshot = ? WHERE id = ?');
    db.prepare('SELECT id, entry_id FROM time_entries WHERE barcode_snapshot = ?').all(oldBarcode)
        .filter(row => !trashedDatasetEntryIds.has(row.entry_id))
        .forEach(row => updateSnapshot.run(newBarcode, row.id));

    addBarcodeHistory(db, oldBarcode, newBarcode, changedBy);
    db.prepare('INSERT INTO barcode_renames (old_barcode, new_barcode, renamed_at) VALUES (?, ?, ?)')
        .run(oldBarcode, newBarcode, new Date().toISOString());
    return { barcode: newBarcode };
}

// Stand der Umbenennungen beim Laden eines Datensatzes.
function renameMarker(db) {
    return db.prepare('SELECT COALESCE(MAX(id), 0) AS id FROM barcode_renames').get().id;
}

// Verfolgt alle Umbenennungen seit diesem Stand (auch mehrfache). null =
// der Datensatz heisst noch so. Ein neu angelegter Datensatz mit dem alten
// Barcode aendert daran nichts.
function followRename(db, barcode, sinceMarker) {
    const next = db.prepare('SELECT id, new_barcode FROM barcode_renames WHERE old_barcode = ? AND id > ? ORDER BY id LIMIT 1');
    let current = barcode;
    let marker = Number(sinceMarker) || 0;
    let moved = false;
    for (let row = next.get(current, marker); row; row = next.get(current, marker)) {
        current = row.new_barcode;
        marker = row.id;
        moved = true;
    }
    return moved ? { barcode: current, marker } : null;
}

// Ein umbenannter Status gilt auch fuer Schritte im Papierkorb.
function renameStatus(db, oldName, newName) {
    const update = db.prepare('UPDATE trash SET payload = ? WHERE id = ?');
    db.prepare('SELECT id, payload FROM trash').all().forEach(row => {
        const payload = JSON.parse(row.payload);
        const hits = payload.entries.filter(e => e.status === oldName);
        if (!hits.length) return;
        hits.forEach(e => { e.status = newName; });
        update.run(JSON.stringify(payload), row.id);
    });
}

module.exports = {
    RETENTION_DAYS,
    ensureSchema,
    moveDataset,
    moveEntry,
    movePlan,
    list,
    count,
    findDatasets,
    storedNames,
    purge,
    hasExpired,
    setServerTime,
    purgeExpired,
    restore,
    renameBarcode,
    renameMarker,
    followRename,
    renameStatus
};
