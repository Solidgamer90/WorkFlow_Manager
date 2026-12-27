const { app } = require('electron');
const Database = require('better-sqlite3-multiple-ciphers');
const dbFunctions = require('../db');
const trash = require('../trash');

function assert(condition, message) {
    if (!condition) throw new Error(message);
}

function createTestDatabase() {
    const db = new Database(':memory:');
    db.exec(`
        CREATE TABLE datasets (
            barcode TEXT PRIMARY KEY,
            feld4 TEXT DEFAULT '',
            feld3 TEXT DEFAULT '',
            feld1 TEXT DEFAULT '',
            feld9 TEXT DEFAULT '',
            feld7 TEXT DEFAULT ''
        );
        CREATE TABLE entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            barcode TEXT NOT NULL,
            title TEXT DEFAULT '',
            text TEXT DEFAULT '',
            status TEXT DEFAULT 'Offen',
            sort_order INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT,
            target_minutes INTEGER NOT NULL DEFAULT 0,
            role TEXT DEFAULT NULL,
            is_manual INTEGER NOT NULL DEFAULT 0,
            extra_text TEXT NOT NULL DEFAULT '',
            measurements TEXT NOT NULL DEFAULT '',
            template_name TEXT NOT NULL DEFAULT '',
            protocol INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE status_options (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            name TEXT NOT NULL UNIQUE,
            color TEXT NOT NULL,
            icon TEXT NOT NULL,
            sort_order INTEGER NOT NULL,
            counts_as_done INTEGER NOT NULL DEFAULT 0,
            ignore_in_progress INTEGER NOT NULL DEFAULT 0,
            master_done_status INTEGER NOT NULL DEFAULT 0,
            show_in_master_history INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE status_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL,
            field_name TEXT NOT NULL DEFAULT 'Status',
            old_value TEXT,
            new_value TEXT,
            status TEXT NOT NULL,
            changed_at TEXT NOT NULL,
            initials TEXT NOT NULL,
            entry_role TEXT DEFAULT NULL,
            show_in_master INTEGER NOT NULL DEFAULT 0,
            slave_minutes INTEGER DEFAULT NULL
        );
        CREATE TABLE time_entries (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL,
            username TEXT NOT NULL,
            period_id INTEGER NOT NULL,
            minutes INTEGER NOT NULL
        );
        CREATE TABLE attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            entry_id INTEGER NOT NULL,
            stored_name TEXT NOT NULL
        );
        CREATE TABLE stammdaten_history (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            barcode TEXT NOT NULL,
            field_name TEXT NOT NULL,
            old_value TEXT,
            new_value TEXT,
            changed_at TEXT NOT NULL,
            initials TEXT NOT NULL
        );
        INSERT INTO status_options
            (name, color, icon, sort_order, counts_as_done, ignore_in_progress, master_done_status)
        VALUES
            ('Offen', '', '', 0, 0, 0, 0),
            ('Erledigt', '', '', 1, 1, 0, 1);
    `);
    trash.ensureSchema(db);
    return db;
}

function insertEntry(db, barcode, title, status, sortOrder, role) {
    db.prepare('INSERT OR IGNORE INTO datasets (barcode) VALUES (?)').run(barcode);
    const updatedAt = `2026-01-01T00:00:0${sortOrder}.000Z`;
    const result = db.prepare(`
        INSERT INTO entries (barcode, title, text, status, sort_order, updated_at, role)
        VALUES (?, ?, '', ?, ?, ?, ?)
    `).run(barcode, title, status, sortOrder, updatedAt, role);
    return db.prepare('SELECT * FROM entries WHERE id = ?').get(result.lastInsertRowid);
}

async function updateStatus(db, entry, status) {
    return dbFunctions.updateEntry(db, {
        id: entry.id,
        title: entry.title,
        text: entry.text,
        status,
        role: entry.role,
        expectedUpdatedAt: entry.updated_at
    });
}

app.whenReady().then(async () => {
    const db = createTestDatabase();
    try {
        const master = insertEntry(db, 'A', 'Master', 'Offen', 0, 'master');
        const slave1 = insertEntry(db, 'A', 'Slave 1', 'Offen', 1, 'slave');
        const slave2 = insertEntry(db, 'A', 'Slave 2', 'Offen', 2, 'slave');
        // Zeiten: zwei Nutzer, zwei Abrechnungszeitraeume an den Slaves, dazu
        // eine Zeit am Master selbst (zaehlt NICHT zur Slave-Summe).
        db.prepare(`INSERT INTO time_entries (entry_id, username, period_id, minutes) VALUES
            (?, 'alice', 1, 30), (?, 'bob', 2, 45), (?, 'alice', 2, 20), (?, 'alice', 2, 999)`).run(slave1.id, slave1.id, slave2.id, master.id);

        const first = await updateStatus(db, slave1, 'Erledigt');
        assert(first.autoCompletedMasters.length === 0, 'Master wurde zu frueh abgeschlossen.');

        const second = await updateStatus(db, slave2, 'Erledigt');
        assert(second.autoCompletedMasters.length === 1, 'Master wurde nach dem letzten Slave nicht abgeschlossen.');
        assert(db.prepare('SELECT status FROM entries WHERE id = ?').get(master.id).status === 'Erledigt', 'Master-Status fehlt in der DB.');
        assert(db.prepare('SELECT COUNT(*) AS count FROM status_history WHERE entry_id = ?').get(master.id).count === 1, 'Automatischer Verlauf wurde nicht atomar angelegt.');
        assert(db.prepare('SELECT entry_role FROM status_history WHERE entry_id = ?').get(master.id).entry_role === 'master', 'Master-Rolle wurde im Verlauf nicht festgeschrieben.');
        assert(db.prepare('SELECT slave_minutes FROM status_history WHERE entry_id = ?').get(master.id).slave_minutes === 95, 'Slave-Zeitsumme wurde bei der automatischen Meldung nicht (korrekt) festgeschrieben.');
        // LIVE berechnet: eine NACH der Meldung erfasste Zeit zaehlt mit.
        db.prepare("INSERT INTO time_entries (entry_id, username, period_id, minutes) VALUES (?, 'carol', 2, 15)").run(slave2.id);
        const liveRow = (await dbFunctions.getGlobalActivity(db)).find(row => row.entry_id === master.id && row.field_name === 'Status');
        // Ausgeblendete Master-Schritte fehlen im Verlauf und in "Zuletzt geaendert"
        const filtered = await dbFunctions.getGlobalActivity(db, undefined, { hideMaster: true });
        assert(liveRow && !filtered.some(row => row.entry_id === master.id), 'Master-Verlauf nicht ausgeblendet.');
        const latest = await dbFunctions.getLatestActivityForBarcode(db, liveRow.barcode, { hideMaster: true });
        assert(!latest || latest.entry_id !== master.id, 'Master in "Zuletzt geaendert" sichtbar.');
        assert(liveRow.slave_minutes === 110, `Slave-Zeitsumme wird nicht live berechnet (erwartet 110, erhalten ${liveRow.slave_minutes}).`);
        assert(liveRow.entry_minutes === 999, 'Eigene Zeit des Masters fehlt im Verlauf.');
        assert(liveRow.target_minutes === null, 'Ohne Sollzeit muss target_minutes NULL sein.');
        db.prepare('UPDATE entries SET target_minutes = 120 WHERE id = ?').run(master.id);
        assert((await dbFunctions.getGlobalActivity(db)).find(row => row.entry_id === master.id && row.field_name === 'Status').target_minutes === 120, 'Sollzeit des Masters fehlt im Master Status Verlauf.');
        assert(!('current_role' in liveRow), 'Hilfsspalte current_role darf nicht ausgeliefert werden.');
        db.prepare('UPDATE entries SET role = NULL WHERE id = ?').run(master.id);
        db.prepare(`
            INSERT INTO stammdaten_history (barcode, field_name, old_value, new_value, changed_at, initials)
            VALUES ('A', 'Feld 4', 'Alt', 'Neu', '2026-01-01T00:00:09.000Z', 'ab')
        `).run();
        const activity = await dbFunctions.getGlobalActivity(db);
        const masterActivity = activity.find(row => row.kind === 'status' && row.entry_title === 'Master');
        assert(activity.find(row => row.entry_id === master.id).slave_minutes === null, 'Kein Master mehr -> keine Slave-Zeitsumme.');
        assert(activity.find(row => row.entry_id === master.id).entry_minutes === 999, 'Zeit des Arbeitsschritts fehlt nach Rollenwechsel.');
        assert(activity.filter(row => row.kind === 'stammdaten').every(row => row.slave_minutes === null && row.entry_minutes === null), 'Stammdaten-Zeilen duerfen keine Zeit haben.');
        assert(masterActivity && masterActivity.entry_role === 'master', 'Master-Verlauf haengt faelschlich von der heutigen Rolle ab.');
        assert(masterActivity.entry_id === master.id, 'Änderungsverlauf liefert keine/falsche entry_id (noetig, um beim Klick direkt zum Arbeitsschritt zu springen).');
        const stammdatenActivityRows = activity.filter(row => row.kind === 'stammdaten');
        assert(stammdatenActivityRows.every(row => row.entry_id === null), 'Stammdaten-Aenderungen duerfen keinem einzelnen Arbeitsschritt zugeordnet sein.');

        db.prepare('INSERT INTO datasets (barcode) VALUES (?)').run('B');
        const imported = await dbFunctions.importEntries(db, 'B', [
            { title: 'Master', status: 'Offen', role: 'master' },
            { title: 'Slave', status: 'Erledigt', role: 'slave' }
        ]);
        assert(imported.entries.length === 2, 'Import-Rueckgabe ist unvollstaendig.');
        assert(imported.autoCompletedMasters.length === 1, 'Import hat fertige Master/Slave-Gruppe nicht ausgewertet.');
        assert(db.prepare('SELECT slave_minutes FROM status_history WHERE entry_id = ?').get(imported.autoCompletedMasters[0].id).slave_minutes === 0, 'Gruppe ohne Zeiten muss 0 (nicht NULL) festschreiben.');

        const masterC = insertEntry(db, 'C', 'Master', 'Offen', 0, 'master');
        insertEntry(db, 'C', 'Fertig', 'Erledigt', 1, 'slave');
        const openSlave = insertEntry(db, 'C', 'Offen', 'Offen', 2, 'slave');
        const deleted = await dbFunctions.deleteEntry(db, openSlave.id);
        assert(deleted.autoCompletedMasters.some(entry => entry.id === masterC.id), 'Loeschen des letzten offenen Slaves hat den Master nicht ausgewertet.');

        const reviewStatusId = db.prepare(`
            INSERT INTO status_options
                (name, color, icon, sort_order, counts_as_done, ignore_in_progress, master_done_status)
            VALUES ('Abnahme', '', '', 2, 0, 0, 0)
        `).run().lastInsertRowid;
        const masterD = insertEntry(db, 'D', 'Master', 'Offen', 0, 'master');
        insertEntry(db, 'D', 'Abnahme', 'Abnahme', 1, 'slave');
        const flags = await dbFunctions.updateStatusFlags(db, reviewStatusId, { countsAsDone: true, ignoreInProgress: false });
        assert(flags.autoCompletedMasters.some(entry => entry.id === masterD.id), 'Aenderung des Erledigt-Flags hat bestehende Gruppen nicht ausgewertet.');

        const masterE1 = insertEntry(db, 'E', 'Master 1', 'Offen', 0, 'master');
        const doneE1 = insertEntry(db, 'E', 'Fertig 1', 'Erledigt', 1, 'slave');
        const openE = insertEntry(db, 'E', 'Offen', 'Offen', 2, 'slave');
        const masterE2 = insertEntry(db, 'E', 'Master 2', 'Offen', 3, 'master');
        const doneE2 = insertEntry(db, 'E', 'Fertig 2', 'Erledigt', 4, 'slave');
        const reordered = await dbFunctions.reorderEntries(db, [masterE1.id, doneE1.id, masterE2.id, doneE2.id, openE.id]);
        assert(reordered.autoCompletedMasters.some(entry => entry.id === masterE1.id), 'Umsortierung hat die neue Master-Gruppe nicht ausgewertet.');

        const entryF1 = insertEntry(db, 'F', 'Erster', 'Offen', 0, null);
        const entryF2 = insertEntry(db, 'F', 'Zweiter', 'Offen', 1, null);
        const insertedF = await dbFunctions.addEntry(db, {
            barcode: 'F',
            title: 'Dazwischen',
            status: 'NEUANLAGE',
            afterEntryId: entryF1.id
        });
        const orderF = db.prepare('SELECT id FROM entries WHERE barcode = ? ORDER BY sort_order, id').all('F').map(row => row.id);
        assert(orderF.join(',') === [entryF1.id, insertedF.id, entryF2.id].join(','), 'Positionsgenaues Einfuegen hat die Reihenfolge nicht erhalten.');

        let invalidRoleRejected = false;
        try {
            await dbFunctions.updateEntry(db, { ...master, role: 'invalid', expectedUpdatedAt: master.updated_at });
        } catch (error) {
            invalidRoleRejected = /Ungueltige Master\/Slave-Rolle/.test(error.message);
        }
        assert(invalidRoleRejected, 'Ungueltige Rolle wurde akzeptiert.');

        // "Im Master Status Verlauf anzeigen": Wechsel eines normalen
        // Arbeitsschritts in einen markierten Status landet im Master-Verlauf,
        // seit 3.41.1 auch beim Master-Ziel-Status.
        const pruefungId = db.prepare(`
            INSERT INTO status_options (name, color, icon, sort_order) VALUES ('Pruefung', '', '', 3)
        `).run().lastInsertRowid;
        const erledigtId = db.prepare("SELECT id FROM status_options WHERE name = 'Erledigt'").get().id;
        await dbFunctions.setStatusShowInMasterHistory(db, pruefungId, true);
        await dbFunctions.setStatusShowInMasterHistory(db, erledigtId, true);
        assert(db.prepare('SELECT show_in_master_history FROM status_options WHERE id = ?').get(erledigtId).show_in_master_history === 1, 'Master-Ziel-Status konnte nicht im Master Status Verlauf markiert werden.');
        const plainG = insertEntry(db, 'G', 'Normal', 'Offen', 0, null);
        await dbFunctions.addStatusHistory(db, { entryId: plainG.id, fieldName: 'Status', oldValue: 'Offen', newValue: 'Pruefung', status: 'Pruefung', initials: 'kl' });
        await dbFunctions.addStatusHistory(db, { entryId: plainG.id, fieldName: 'Status', oldValue: 'Pruefung', newValue: 'Offen', status: 'Offen', initials: 'kl' });
        await dbFunctions.addStatusHistory(db, { entryId: plainG.id, fieldName: 'Titel', oldValue: 'a', newValue: 'Pruefung', status: 'Offen', initials: 'kl' });
        const flaggedG = db.prepare('SELECT new_value, field_name FROM status_history WHERE entry_id = ? AND show_in_master = 1').all(plainG.id);
        assert(flaggedG.length === 1 && flaggedG[0].new_value === 'Pruefung' && flaggedG[0].field_name === 'Status', 'Wechsel in markierten Status wurde nicht (oder falsch) fuer den Master-Verlauf festgeschrieben.');
        const activityG = await dbFunctions.getGlobalActivity(db);
        assert(activityG.some(row => row.entry_id === plainG.id && row.show_in_master === 1), 'getGlobalActivity liefert show_in_master nicht mit.');
        assert(activityG.find(row => row.entry_id === plainG.id && row.show_in_master === 1).entry_minutes === 0, 'Ohne erfasste Zeit muss die Zeit des Arbeitsschritts 0 sein.');
        db.prepare(`INSERT INTO time_entries (entry_id, username, period_id, minutes) VALUES (?, 'alice', 1, 25), (?, 'bob', 2, 10)`).run(plainG.id, plainG.id);
        const activityG2 = (await dbFunctions.getGlobalActivity(db)).filter(row => row.entry_id === plainG.id);
        assert(activityG2.find(row => row.show_in_master === 1).entry_minutes === 35, 'Zeit des Arbeitsschritts (alle Nutzer, alle Zeitraeume) fehlt im Master Status Verlauf.');
        assert(activityG2.filter(row => row.show_in_master !== 1).every(row => row.entry_minutes === null && row.slave_minutes === null && row.target_minutes === null), 'Nicht markierte Zeilen duerfen keine Zeit tragen.');
        await dbFunctions.addStatusHistory(db, { entryId: plainG.id, fieldName: 'Status', oldValue: 'Offen', newValue: 'Erledigt', status: 'Erledigt', initials: 'kl' });
        assert(db.prepare("SELECT show_in_master FROM status_history WHERE entry_id = ? AND new_value = 'Erledigt'").get(plainG.id).show_in_master === 1, 'Wechsel in den markierten Master-Ziel-Status wurde nicht fuer den Master-Verlauf festgeschrieben.');
        await dbFunctions.setMasterDoneStatus(db, pruefungId, true);
        assert(db.prepare('SELECT show_in_master_history FROM status_options WHERE id = ?').get(pruefungId).show_in_master_history === 1, 'Master-Verlauf-Flag wurde beim Setzen als Master-Ziel-Status geleert.');
        await dbFunctions.setStatusShowInMasterHistory(db, erledigtId, false);
        await dbFunctions.addStatusHistory(db, { entryId: plainG.id, fieldName: 'Status', oldValue: 'Erledigt', newValue: 'Erledigt', status: 'Erledigt', initials: 'kl' });
        assert(db.prepare("SELECT COUNT(*) AS c FROM status_history WHERE entry_id = ? AND new_value = 'Erledigt' AND show_in_master = 1").get(plainG.id).c === 1, 'Nach Entfernen des Hakens wurde trotzdem fuer den Master-Verlauf festgeschrieben.');
        assert(db.prepare('SELECT show_in_master FROM status_history WHERE entry_id = ? AND new_value = ?').get(plainG.id, 'Pruefung').show_in_master === 1, 'Bereits festgeschriebener Verlauf wurde rueckwirkend veraendert.');

        // Sollzeit direkt aendern (seit 3.42.0): Wert + Verlaufseintrag in
        // einer Transaktion, updated_at bleibt unveraendert, ungueltige Werte
        // werden abgelehnt, gleicher Wert erzeugt keinen Verlaufseintrag.
        const entryH = insertEntry(db, 'H', 'Soll', 'Offen', 0, 'slave');
        const sollResult = await dbFunctions.updateEntryTargetMinutes(db, { id: entryH.id, minutes: 45, initials: 'kl' });
        assert(sollResult.changed === true && sollResult.target_minutes === 45, 'Sollzeit wurde nicht gespeichert.');
        const rowH = db.prepare('SELECT target_minutes, updated_at FROM entries WHERE id = ?').get(entryH.id);
        assert(rowH.target_minutes === 45 && rowH.updated_at === entryH.updated_at, 'Sollzeit falsch gespeichert oder updated_at veraendert.');
        const histH = db.prepare("SELECT old_value, new_value, initials, entry_role FROM status_history WHERE entry_id = ? AND field_name = 'Sollzeit'").all(entryH.id);
        assert(histH.length === 1 && histH[0].old_value === '0' && histH[0].new_value === '45' && histH[0].entry_role === 'slave', 'Sollzeit-Verlauf fehlt oder ist falsch.');
        const sameH = await dbFunctions.updateEntryTargetMinutes(db, { id: entryH.id, minutes: 45, initials: 'kl' });
        assert(sameH.changed === false, 'Unveraenderte Sollzeit wurde als Aenderung behandelt.');
        for (const bad of [-1, 1.5, 'abc', 100000]) {
            let rejected = false;
            try { await dbFunctions.updateEntryTargetMinutes(db, { id: entryH.id, minutes: bad, initials: 'kl' }); }
            catch (error) { rejected = /Ungültige Sollzeit/.test(error.message); }
            assert(rejected, `Ungueltige Sollzeit ${bad} wurde akzeptiert.`);
        }
        const activityH = await dbFunctions.getGlobalActivity(db);
        assert(activityH.some(row => row.entry_id === entryH.id && row.field_name === 'Sollzeit'), 'Sollzeit-Aenderung fehlt im Aenderungsverlauf ueber alle Datensaetze.');

        console.log('Master/Slave-Smoke-Test erfolgreich.');
        app.exit(0);
    } catch (error) {
        console.error(error.stack || error.message || error);
        app.exit(1);
    } finally {
        db.close();
    }
});
