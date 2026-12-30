/**
 * Vorschau-Werkzeug (nur Entwicklung, NICHT im Build - siehe package.json
 * "build.files"): ersetzt window.electronAPI durch Beispieldaten, damit
 * workflow-manager.html ohne Datenbank, Anmeldung und Netzlaufwerk laeuft.
 *
 * Jede Funktion der echten API ist vorhanden. Wofuer unten nichts hinterlegt
 * ist, antwortet sie mit { success: true, data: [] }. Schreibende Aufrufe
 * (Speichern, Loeschen ...) tun nichts - die Vorschau ist nur fuer Optik.
 *
 * Anzeige-Einstellungen (Dunkelmodus, Filter, Kanban-Reihenfolge) werden in
 * localStorage gemerkt und ueberleben so das automatische Neuladen.
 */
const now = new Date().toISOString();
const daysAgo = (d) => new Date(Date.now() - d * 86400000).toISOString();

const COLORS = [
    'bg-red-100 text-red-800 border-red-200', 'bg-blue-100 text-blue-800 border-blue-200',
    'bg-yellow-100 text-yellow-800 border-yellow-200', 'bg-green-100 text-green-800 border-green-200',
    'bg-purple-100 text-purple-800 border-purple-200', 'bg-orange-100 text-orange-800 border-orange-200',
    'bg-pink-100 text-pink-800 border-pink-200', 'bg-cyan-100 text-cyan-800 border-cyan-200',
    'bg-teal-100 text-teal-800 border-teal-200', 'bg-indigo-100 text-indigo-800 border-indigo-200',
    'bg-gray-100 text-gray-600 border-gray-200'
];
const STATUS_NAMES = ['Offen', 'In Arbeit', 'Warten auf Teile', 'Erledigt', 'Prüfung', 'Rückfrage',
    'Nacharbeit', 'Versand', 'Dokumentation', 'Freigabe', 'Info'];
const statusOptions = STATUS_NAMES.map((name, i) => ({
    id: i + 1, name, color: COLORS[i], icon: 'circle', sort_order: i,
    counts_as_done: name === 'Erledigt' ? 1 : 0, ignore_in_progress: name === 'Info' ? 1 : 0,
    master_done_status: name === 'Erledigt' ? 1 : 0, show_in_master_history: name === 'Prüfung' || name === 'Freigabe' ? 1 : 0,
    // Statusauswahl je Rolle: "Freigabe" nur fuer Master, "Rückfrage" fuer Master
    // und Slave, "Dokumentation" nur fuer Normal (weder Master noch Slave)
    visible_for_all: ['Freigabe', 'Rückfrage', 'Dokumentation'].includes(name) ? 0 : 1,
    visible_for_master: name === 'Freigabe' || name === 'Rückfrage' ? 1 : 0,
    visible_for_slave: name === 'Rückfrage' ? 1 : 0,
    visible_for_normal: name === 'Dokumentation' ? 1 : 0
}));

const entries = STATUS_NAMES.map((status, i) => ({
    id: 100 + i, barcode: 'TEST1', status,
    title: ['Vorbereitung', 'Teil A', 'Reklamation prüfen', 'Teil B', 'Kontrolle',
        'Beschriftung', 'Test', 'Verpacken', 'Protokoll', 'Freigabe', 'Hinweis'][i],
    text: i % 3 === 0 ? 'Detailtext mit etwas mehr Inhalt, damit man Umbrüche und Abstände beurteilen kann.' : 'Kurzer Detailtext',
    attachment_count: i % 3, target_minutes: 15 * (i + 1), sort_order: i, updated_at: now,
    role: i === 0 ? 'master' : (i === 1 || i === 2 ? 'slave' : null)
}));
entries.push({ id: 200, barcode: 'TEST1', title: 'Neu angelegter Schritt', text: '', status: 'NEUANLAGE', attachment_count: 0, target_minutes: 0, sort_order: 99, updated_at: now });

const dataset = {
    barcode: 'TEST1', feld1: 'A-4711', feld2: '10', feld3: 'Typ 100', feld4: 'Beispiel GmbH', feld5: 'ID-0815',
    feld6: 'Vorlage A', feld7: 'SN-2026-001', feld8: 'M-12', feld9: 'P-555', feld10: 'Standort 1',
    eintraege: entries
};
const allDatasets = Array.from({ length: 12 }, (_, i) => ({
    barcode: i === 0 ? 'TEST1' : `BC-${1000 + i}`, feld1: `A-${4700 + i}`, feld3: `Typ ${100 + i}`, feld4: i % 2 ? 'Beispiel GmbH' : 'Muster AG',
    feld7: `SN-2026-${String(i + 1).padStart(3, '0')}`, progress_done: i % 4 === 0 ? 8 : i % 8, progress_total: i === 3 ? 0 : 8,
    has_marked_step: i === 2 ? 1 : 0, total_minutes: 45 * i, target_minutes_total: 360, creation_order: i, last_modified_at: daysAgo(i)
}));
const activity = Array.from({ length: 10 }, (_, i) => ({
    kind: i % 2 ? 'status' : 'stammdaten', barcode: allDatasets[i].barcode, entry_id: 100 + (i % 11), entry_title: entries[i % 11].title,
    field_name: i % 2 ? 'Status' : 'Feld 4', old_value: 'Offen', new_value: 'Erledigt', initials: i === 1 ? '' : (i % 3 ? 'AB' : 'CD'),
    changed_at: daysAgo(i / 3), entry_role: i === 1 ? 'master' : null, show_in_master: i === 3 ? 1 : 0,
    // i === 1: automatische Master-Meldung (Slave-Summe live), i === 3: markierter Status (Zeit des Schritts)
    slave_minutes: i === 1 ? 135 : null, entry_minutes: i === 1 ? 0 : (i === 3 ? 50 : null), target_minutes: i === 1 ? 180 : (i === 3 ? 60 : null), feld1: 'A-4711', feld9: 'P-555', feld7: 'SN-2026-001'
}));

// Eigene Zeitbuchungen fuer "Meine Zeiten" (offener + abgeschlossener Zeitraum).
const ownTimeRows = [
    { id: 1, entry_id: 100, minutes: 45, work_at: daysAgo(5), created_at: daysAgo(2.2), updated_at: daysAgo(0.1), period_name: 'November 2026', period_open: 1 },
    { id: 2, entry_id: 101, minutes: 60, work_at: daysAgo(1), created_at: daysAgo(3), updated_at: daysAgo(3), period_name: 'November 2026', period_open: 1 },
    { id: 3, entry_id: 104, minutes: 30, work_at: daysAgo(6.5), created_at: daysAgo(6), updated_at: daysAgo(6), period_name: 'November 2026', period_open: 1 },
    { id: 4, entry_id: 102, minutes: 90, work_at: daysAgo(16), created_at: daysAgo(15), updated_at: daysAgo(15), period_name: 'Oktober 2026', period_open: 0 }
].map(r => ({ ...r, barcode: 'TEST1', title: entries.find(e => e.id === r.entry_id).title, entry_deleted: 0 }));

const PREFS_KEY = 'workflow-manager-preview-prefs';
function readPrefs() {
    try { return JSON.parse(localStorage.getItem(PREFS_KEY)) || {}; } catch (err) { return {}; }
}
function writePrefs(prefs) {
    try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch (err) { /* egal */ }
}
// --dark / --light aus preview.js haben beim ersten Start Vorrang.
const forcedTheme = process.argv.find(a => a === '--preview-dark' || a === '--preview-light');
if (forcedTheme) writePrefs({ ...readPrefs(), darkMode: forcedTheme === '--preview-dark' });

const { applyRightDependencies } = require('../../userRights');
let roleRights = { print: 'read', centralPrint: 'read', measureExport: 'lead', masterEntries: 'read', masterHistory: 'write', masterStatusWindow: 'lead', masterStatusChange: 'write', multiCopy: 'write' };
const programLogo = require('fs').readFileSync(require('path').join(__dirname, '../../logo.png')).toString('base64');
let reportLogo = { mode: 'default', image: programLogo };
let titleMarker = { enabled: true, word: 'Reklamation' };
const overrides = {
    getConfig: () => ({
        dbPath: 'X:\\Workflow\\Workflow Manager.sqlite', dataDir: 'X:\\Workflow', headerInfoText: 'Vorschau – keine echten Daten',
        chatEnabled: true, backupEnabled: true, backupIntervalDays: 1, backupRetentionDays: 14, backupRedundantEnabled: true, backupRedundantPath: '\\\\server\\sicherung', timeTrackingEnabled: true, timeTrackingManualTimestamp: true,
        roleRights: applyRightDependencies({ ...roleRights }), barcodeMirrorField: 'feld7',
        reportSettings: { title: 'Arbeitsschrittprotokoll', fileName: '{Titel}_{Kennung}', footer: '', pageNumbers: true, creator: true }
    }),
    getReportLogo: () => ({ success: true, data: reportLogo }),
    pickReportLogo: () => ({ success: true, data: { canceled: true } }),
    setReportLogo: (mode) => { reportLogo = { mode, image: mode === 'none' ? null : programLogo }; return { success: true, data: reportLogo }; },
    getRoleRights: () => ({ success: true, data: applyRightDependencies({ ...roleRights }) }),
    setRoleRight: (key, level) => { roleRights = { ...roleRights, [key]: level }; return { success: true, data: applyRightDependencies({ ...roleRights }) }; },
    getUsername: () => ({ success: true, username: 'vorschau' }),
    checkTermsAccepted: () => ({ success: true, accepted: true, data: { accepted: true } }),
    getSession: () => ({ success: true, data: { username: 'vorschau', canWrite: true, isAdmin: true } }),
    getUiPrefs: () => readPrefs(),
    setUiPref: (key, value) => { writePrefs({ ...readPrefs(), [key]: value }); return { success: true }; },
    getReleaseInfo: () => ({ builtAt: now, notes: readUpdateNotes() }),
    getThirdPartyNotices: () => readRootFile('THIRD-PARTY-NOTICES.txt'),
    openSourceRepository: () => ({ success: true }),
    openManual: () => ({ success: true }),
    getLastUpdateFailure: () => '',
    checkUpdateStatus: () => ({ success: true, data: { available: false } }),
    getVersionLock: () => null,
    'db.ping': () => ({ success: true }),
    // Ein Pflichtfeld als Beispiel (neu eingerichtet ist keines Pflicht)
    'db.getStammdatenFieldSettings': () => ({ success: true, data: [{ field_key: 'feld1', required: 1 }] }),
    'db.getStatusOptions': () => ({ success: true, data: statusOptions }),
    'db.getDataset': (barcode) => (barcode === 'TEST1' || allDatasets.some(d => d.barcode === barcode))
        ? { success: true, data: { ...JSON.parse(JSON.stringify(dataset)), barcode, archived: allDatasets.some(d => d.barcode === barcode && d.archived) ? 1 : 0 } }
        : { success: true, data: null },
    'db.getEntryById': (id) => ({ success: true, data: entries.find(e => e.id === id) || entries[0] }),
    'db.getAllDatasets': () => ({ success: true, data: allDatasets.map(d => ({ ...d })) }),
    // Fenster "Messwerte exportieren" (Beispielzahlen)
    'db.getMeasurementTemplates': () => ({ success: true, data: [{ template: 'Vorlage A', count: 128 }, { template: 'Vorlage B', count: 12 }] }),
    'db.getMeasurementReport': (filter) => {
        const n = filter.template === 'Vorlage B' ? 12 : (filter.mode === 'last' ? Math.min(filter.count, 128) : 128);
        const column = c => ({ unit: 'mm', min: '', max: '', limitsChanged: false, count: n, outside: 0, hasLimits: !!(c.min || c.max), decimals: 2, ...c });
        return { success: true, data: { unitCount: n, withoutDate: filter.mode === 'range' ? 3 : 0, columns: [
            column({ header: 'Durchmesser [mm]', min: '19,95', max: '20,05', mean: 20.0034, lowest: 19.94, highest: 20.06, deviation: 0.0213, outside: 3, limitsChanged: true }),
            column({ header: 'Vormontage – Länge [mm]', min: '149,5', max: '150,5', mean: 150.0212, lowest: 149.7, highest: 150.4, deviation: 0.1534, decimals: 1 }),
            column({ header: 'Endprüfung – Länge [mm]', min: '149,5', max: '150,5', mean: 150.0187, lowest: 149.6, highest: 150.3, deviation: 0.1491, decimals: 1, count: n - 2 }),
            column({ header: 'Drehzahl [U/min]', unit: 'U/min', mean: 1498.2, lowest: 1480, highest: 1512, deviation: 6.8812, decimals: 0 })
        ] } };
    },
    'db.exportMeasurementsCsv': () => ({ success: true, data: { canceled: false, filePath: 'X:\\Messwerte.csv', unitCount: 100 } }),
    'db.setDatasetsArchived': (barcodes, archived) => {
        const changed = allDatasets.filter(d => barcodes.includes(d.barcode) && !!d.archived !== archived);
        changed.forEach(d => { d.archived = archived ? 1 : 0; });
        return { success: true, data: changed.map(d => d.barcode) };
    },
    'db.getAllBarcodes': (options) => ({ success: true, data: allDatasets.filter(d => !(options && options.activeOnly && d.archived)).map(d => d.barcode) }),
    'db.getGlobalActivity': () => ({ success: true, data: activity }),
    'db.getStatusHistory': () => ({ success: true, data: activity.filter(a => a.kind === 'status') }),
    'db.getStammdatenHistory': () => ({ success: true, data: activity.filter(a => a.kind === 'stammdaten') }),
    'db.getLatestActivityForBarcode': () => ({ success: true, data: activity[0] }),
    'db.updateEntryTargetMinutes': ({ minutes }) => ({ success: true, data: { target_minutes: minutes, changed: true } }),
    // Fenster "Master Status": Beispiel-Master im Master-Ziel-Status "Erledigt"
    // (einmal automatisch, einmal von Hand gesetzt) plus ein normaler Schritt.
    'db.getMasterStatusEntries': () => ({ success: true, data: { statusName: 'Erledigt', historyStatusNames: ['Prüfung', 'Freigabe'], entries: [
        { ...entries[0], id: 900, barcode: 'TEST1', status: 'Erledigt', title: 'Hauptschritt', feld4: 'Beispiel GmbH', feld3: 'Typ 3', feld9: 'P-555', set_at: now, set_by: '', total_minutes: 30, slave_minutes: 135, slave_count: 2 },
        { ...entries[0], id: 901, barcode: 'TEST4', status: 'Erledigt', title: 'Abschluss', feld4: 'Muster AG', feld3: 'Typ 2', feld9: 'P-777', set_at: now, set_by: 'vorschau', attachment_count: 2, total_minutes: 0, slave_minutes: 0, slave_count: 1 },
        { ...entries[3], id: 902, barcode: 'TEST7', status: 'Prüfung', role: null, feld4: 'Beispiel GmbH', feld3: '', feld9: '', set_at: null, set_by: null, total_minutes: 45, slave_minutes: null, slave_count: 0 }
    ] } }),
    'chat.getNotice': () => ({ success: true, data: true }),
    'chat.users': () => ({ success: true, data: ['AB', 'CD', 'leser'] }),
    'chat.list': () => ({ success: true, data: { enabled: true, messages: [
        { id: 1, kuerzel: 'AB', message: 'Moin zusammen, Typ 100 ist fertig.', created_at: daysAgo(0.2) },
        { id: 2, kuerzel: 'CD', message: 'Danke! Kontrolle startet nach der Mittagspause.', created_at: daysAgo(0.1) }] } }),
    'accounts.list': () => ({ success: true, data: [
        { id: 1, username: 'vorschau', can_write: 1, is_admin: 1, last_seen: now, created_at: daysAgo(90), password_changed_at: daysAgo(10) },
        { id: 2, username: 'leser', can_write: 0, is_admin: 0, last_seen: daysAgo(2), created_at: daysAgo(30) }] }),
    'users.list': () => ({ success: true, data: [{ username: 'vorschau', last_seen: now, app_version: '3.39.0' }, { username: 'leser', last_seen: daysAgo(1), app_version: '3.38.1' }] }),
    'backup.redundantStatus': () => ({ success: true, data: { warning: '' } }),
    'backup.list': () => ({ success: true, data: [{ date: daysAgo(0).slice(0, 10), completedAt: daysAgo(0), sizeBytes: 1234567, complete: true, redundantComplete: true }, { date: daysAgo(1).slice(0, 10), completedAt: daysAgo(1), sizeBytes: 1200000, complete: true, redundantComplete: false }] }),
    'time.listPeriods': () => ({ success: true, data: [{ id: 1, name: 'November 2026', started_at: daysAgo(9), closed_at: null }] }),
    // Gesamtzeiten (alle Nutzer) fuer die Admin-Ansicht: Master 100 hat die
    // Slaves 101 (60 Min) und 102 (75 Min) -> "Slaves: 2 Std 15 Min".
    'time.getTotalForEntries': () => ({ success: true, data: { rows: [
        { entry_id: 100, total_minutes: 10 }, { entry_id: 101, total_minutes: 60 }, { entry_id: 102, total_minutes: 75 }, { entry_id: 104, total_minutes: 30 }] } }),
    'time.getOwnEntries': () => ({ success: true, data: { editable: true, totalMinutes: 135, rows: ownTimeRows.filter(r => r.period_open === 1) } }),
    'time.getOwnEntriesInRange': (fromIso, toIso) => {
        const rows = ownTimeRows.filter(r => r.updated_at >= fromIso && r.updated_at < toIso);
        return { success: true, data: { totalMinutes: rows.reduce((s, r) => s + r.minutes, 0), rows } };
    },
    // Einzelbuchungen an einem Arbeitsschritt (normale, uebernommene, Korrektur, abgeschlossener Zeitraum)
    'time.getOwnBookingsForEntry': () => ({ success: true, data: {
        manualTimestamp: true, totalMinutes: 125, openPeriodMinutes: 95, openPeriod: { id: 1, name: 'November 2026' },
        rows: [
            { id: 4, minutes: 45, work_at: daysAgo(0.3), created_at: daysAgo(0.1), updated_at: daysAgo(0.1), source: 'booking', period_id: 1, period_name: 'November 2026', period_open: 1 },
            { id: 3, minutes: 30, work_at: daysAgo(2.5), created_at: daysAgo(1), updated_at: daysAgo(0.5), source: 'booking', period_id: 1, period_name: 'November 2026', period_open: 1 },
            { id: 2, minutes: 20, work_at: daysAgo(4), created_at: daysAgo(4), updated_at: daysAgo(4), source: 'legacy', period_id: 1, period_name: 'November 2026', period_open: 1 },
            { id: 1, minutes: 30, work_at: daysAgo(40), created_at: daysAgo(40), updated_at: daysAgo(40), source: 'booking', period_id: 0, period_name: 'Oktober 2026', period_open: 0 }] } }),
    'time.listUsers': () => ({ success: true, data: ['bauer', 'meier', 'vorschau'] }),
    'time.getUserEntries': () => ({ success: true, data: { editable: true, totalMinutes: 95, rows: ownTimeRows.filter(r => r.period_open === 1).slice(0, 2) } }),
    'time.getOwnBookingsInRange': (fromIso, toIso) => {
        // Wie db.js: massgeblich ist der Zeitstempel (work_at), nicht die Buchungszeit.
        const rows = ownTimeRows.filter(r => r.work_at >= fromIso && r.work_at < toIso)
            .map(r => ({ ...r, source: 'booking' }));
        return { success: true, data: { totalMinutes: rows.reduce((s, r) => s + r.minutes, 0), rows } };
    },
    'time.getOwnBookingsForPeriod': () => {
        const rows = ownTimeRows.filter(r => r.period_open === 1)
            .map(r => ({ ...r, source: 'booking' }));
        return { success: true, data: { editable: true, totalMinutes: rows.reduce((s, r) => s + r.minutes, 0), rows } };
    },
    'time.getUserBookingsForPeriod': () => {
        const rows = ownTimeRows.filter(r => r.period_open === 1).slice(0, 2).map(r => ({ ...r, source: 'booking' }));
        return { success: true, data: { editable: true, totalMinutes: rows.reduce((s, r) => s + r.minutes, 0), rows } };
    },
    'db.getTitleMarker': () => ({ success: true, data: { ...titleMarker } }),
    'db.setTitleMarker': (marker) => { titleMarker = { ...marker }; return { success: true, data: { ...marker } }; },
    'db.getDetailFields': () => ({ success: true, data: { title: { label: '', admin: true, required: false }, text: { label: '', admin: false, required: false }, extra: { label: 'Hinweise', admin: false, required: true, enabled: true } } }),
    'templates.list': () => ({ success: true, data: ['Vorlage A', 'Vorlage B', 'Vorlage C', 'Vorlage D'].map((name, i) => ({ id: i + 1, name })) }),
    'templates.read': (id) => ({ success: true, data: { id, name: `Vorlage ${'ABCD'[id - 1]}`, content: 'Vorbereitung;Sichtprüfung;;15\nTeil A;Laut Plan;;45\nKontrolle;;;30' } }),
    'templates.save': ({ name }) => ({ success: true, data: { id: 'ABCD'.indexOf(name.slice(-1)) + 1 } }),
    'templates.delete': () => ({ success: true, data: { deleted: true } }),
    'templates.pickFiles': () => ({ success: false, canceled: true }),
    'templates.export': ({ name }) => ({ success: true, data: { filePath: `X:\\Export\\${name}.txt` } })
};
const staticValues = { versions: { electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node, platform: process.platform, arch: process.arch } };

function readUpdateNotes() {
    try {
        const fs = require('fs');
        const path = require('path');
        const root = path.join(__dirname, '..', '..');
        const { truncateChangelog } = require(path.join(root, 'update-shared.js'));
        return truncateChangelog(fs.readFileSync(path.join(root, 'update-notes.txt'), 'utf8'));
    } catch (err) {
        return 'Version x.y.z\n\nNeu:\n- (update-notes.txt nicht lesbar)';
    }
}

function readRootFile(name) {
    try {
        const fs = require('fs');
        const path = require('path');
        return fs.readFileSync(path.join(__dirname, '..', '..', name), 'utf8');
    } catch (err) {
        return '';
    }
}

function defaultResult() {
    // Mischung aus Array und Objekt, damit sowohl result.data.forEach als auch
    // result.data.rows/messages/entries funktionieren.
    return { success: true, data: Object.assign([], { rows: [], messages: [], enabled: true, entries: [] }) };
}

function makeApi(path) {
    return new Proxy(function () {}, {
        get(_target, prop) {
            if (prop === 'then') return undefined;
            const full = path ? `${path}.${String(prop)}` : String(prop);
            if (full in staticValues) return staticValues[full];
            return makeApi(full);
        },
        apply(_target, _this, args) {
            const handler = overrides[path];
            return Promise.resolve(handler ? handler(...args) : defaultResult());
        }
    });
}

window.electronAPI = makeApi('');

// Startfenster (startup.html --startup): Beispiel-Anmeldedialog anzeigen.
window.startupAPI = {
    onStatus: (cb) => setTimeout(() => cb({ message: 'WorkFlow Manager wird vorbereitet …', detail: 'Vorschau – keine echte Anmeldung' }), 50),
    onPrompt: (cb) => setTimeout(() => cb({
        id: 1, type: 'info', title: 'Anmelden', message: 'Bitte mit deinem Konto anmelden.',
        detail: 'Noch kein Konto? Bitte vom Admin im Admin-Bereich ein Konto anlegen lassen.',
        inputs: [
            { name: 'username', label: 'Nutzername', value: 'vorschau' },
            { name: 'password', label: 'Passwort', type: 'password', placeholder: 'Passwort', autofocus: true },
            { name: 'remember', label: 'Nutzernamen auf diesem PC merken', type: 'checkbox', checked: true },
            { name: 'rememberPassword', label: 'Nutzernamen & Passwort speichern', type: 'checkbox', forceChecked: 'remember' }
        ],
        buttons: ['Anmelden', 'Beenden'], defaultId: 0, cancelId: 1
    }), 100),
    respond: () => {},
    notifyReady: () => {}
};
