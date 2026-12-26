// Messwerte ueber mehrere Anlagen auswerten (seit 4.4.0): eine Zeile je Anlage,
// eine Spalte je Mass. Reine Auswertung, geschrieben wird hier nichts.

const DEFAULT_COUNT = 100;

function userError(message) {
    const err = new Error(message);
    err.isUserError = true;
    return err;
}

function toNumber(text) {
    const value = String(text ?? '').trim().replace(',', '.');
    return /^-?\d+(\.\d+)?$/.test(value) ? Number(value) : null;
}

const decimalsOf = text => (String(text).split(/[.,]/)[1] || '').length;

function parseList(stored) {
    try {
        const list = JSON.parse(stored || '[]');
        return Array.isArray(list) ? list : [];
    } catch (err) {
        return [];
    }
}

// Kalendertag nach der Uhr dieses Rechners ("2026-12-26"), '' = unbekannt
function localDay(iso) {
    const date = new Date(iso || NaN);
    if (isNaN(date.getTime())) return '';
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

// Alle Anlagen mit mindestens einem eingetragenen Messwert, aelteste zuerst.
// Zugeordnet wird ueber die beim Import gemerkte Vorlage, bei aelteren
// Schritten ueber feld6 (dort steht seit jeher der Name der Vorlage).
// Datensaetze ohne Anlegedatum (vor 4.4.0) sind aelter als alle mit Datum.
function loadUnits(db) {
    const rows = db.prepare(`
        SELECT e.barcode, e.title, e.measurements, d.created_at,
               TRIM(COALESCE(NULLIF(e.template_name, ''), d.feld6, '')) AS template
        FROM entries e JOIN datasets d ON d.barcode = e.barcode
        WHERE e.measurements <> ''
        ORDER BY d.created_at IS NOT NULL, d.created_at, d.rowid, e.sort_order, e.id
    `).all();
    const units = new Map();
    rows.forEach(row => {
        const key = JSON.stringify([row.template, row.barcode]);
        if (!units.has(key)) {
            units.set(key, { template: row.template, barcode: row.barcode, createdAt: row.created_at || '', measures: [] });
        }
        parseList(row.measurements).forEach(m => {
            units.get(key).measures.push({ ...m, step: String(row.title || '').trim(), number: toNumber(m.value) });
        });
    });
    return [...units.values()].filter(unit => unit.measures.some(m => m.number !== null));
}

function listTemplates(db) {
    const counts = new Map();
    loadUnits(db).forEach(unit => counts.set(unit.template, (counts.get(unit.template) || 0) + 1));
    return [...counts].map(([template, count]) => ({ template, count }))
        .sort((a, b) => a.template.localeCompare(b.template, 'de', { numeric: true }));
}

function selectUnits(units, { mode, count, from, to }) {
    if (mode === 'all') return units;
    if (mode === 'range') {
        const isDay = value => !value || /^\d{4}-\d{2}-\d{2}$/.test(value);
        if ((!from && !to) || !isDay(from) || !isDay(to)) throw userError('Bitte ein Start- oder Enddatum auswählen.');
        if (from && to && from > to) throw userError('Das Startdatum liegt nach dem Enddatum.');
        return units.filter(unit => {
            const day = localDay(unit.createdAt);
            return day && (!from || day >= from) && (!to || day <= to);
        });
    }
    const wanted = Number(count ?? DEFAULT_COUNT);
    if (!Number.isInteger(wanted) || wanted < 1) throw userError('Bitte eine Anzahl ab 1 eingeben.');
    return units.slice(-wanted);
}

// Ordnet jedem Messwert eine Spalte zu. Kommt ein Mass (Name und Einheit) in
// jeder Anlage nur einmal vor, zaehlt der Schritt-Titel nicht mit: ein
// umbenannter Schritt ergibt dann keine zweite Spalte.
function buildColumns(units) {
    const measureKey = m => JSON.stringify([m.name, m.unit]);
    const repeated = new Set();
    units.forEach(unit => {
        const seen = new Set();
        unit.measures.forEach(m => {
            if (seen.has(measureKey(m))) repeated.add(measureKey(m));
            seen.add(measureKey(m));
        });
    });

    const columns = new Map();
    // Neueste Anlage zuerst: Sie bestimmt Reihenfolge und angezeigte Grenzen.
    [...units].reverse().forEach(unit => {
        const used = new Map();
        unit.cells = new Map();
        unit.measures.forEach(m => {
            const withStep = repeated.has(measureKey(m));
            const base = JSON.stringify([withStep ? m.step : null, m.name, m.unit]);
            const nth = (used.get(base) || 0) + 1;
            used.set(base, nth);
            const key = `${base}#${nth}`;
            if (!columns.has(key)) {
                columns.set(key, {
                    key,
                    header: `${withStep && m.step ? `${m.step} – ` : ''}${m.name}${nth > 1 ? ` (${nth})` : ''}${m.unit ? ` [${m.unit}]` : ''}`,
                    unit: m.unit || '', min: m.min || '', max: m.max || '', limitsChanged: false
                });
            }
            const column = columns.get(key);
            if (m.number !== null && (toNumber(m.min) !== toNumber(column.min) || toNumber(m.max) !== toNumber(column.max))) {
                column.limitsChanged = true;
            }
            unit.cells.set(key, m);
        });
    });
    return [...columns.values()];
}

function addStatistics(column, units) {
    const values = units.map(unit => unit.cells.get(column.key)).filter(m => m && m.number !== null);
    const numbers = values.map(m => m.number);
    const mean = numbers.length ? numbers.reduce((sum, n) => sum + n, 0) / numbers.length : null;
    // Ausserhalb zaehlt nach den Grenzen, die beim jeweiligen Wert stehen.
    const outside = values.filter(m => {
        const min = toNumber(m.min), max = toNumber(m.max);
        return (min !== null && m.number < min) || (max !== null && m.number > max);
    }).length;
    return {
        ...column,
        count: numbers.length,
        mean,
        lowest: numbers.length ? numbers.reduce((a, b) => Math.min(a, b)) : null,
        highest: numbers.length ? numbers.reduce((a, b) => Math.max(a, b)) : null,
        // Standardabweichung einer Stichprobe (wie STABW.S in Excel)
        deviation: numbers.length > 1
            ? Math.sqrt(numbers.reduce((sum, n) => sum + (n - mean) ** 2, 0) / (numbers.length - 1)) : null,
        outside,
        hasLimits: values.some(m => toNumber(m.min) !== null || toNumber(m.max) !== null),
        decimals: values.reduce((max, m) => Math.max(max, decimalsOf(m.value)), 0)
    };
}

function buildReport(db, filter = {}) {
    const all = loadUnits(db).filter(unit => unit.template === String(filter.template ?? '').trim());
    const units = selectUnits(all, filter);
    return {
        units,
        columns: buildColumns(units).map(column => addStatistics(column, units)),
        // Nur beim Zeitraum von Belang: Anlagen, die sich nicht einordnen lassen
        withoutDate: filter.mode === 'range' ? all.filter(unit => !unit.createdAt).length : 0
    };
}

// Zelle fuer CSV mit Semikolon. Schutz vor Formel-Ausfuehrung in Excel: Werte,
// die mit = + - @ oder Tab/Wagenruecklauf beginnen, bekommen ein
// vorangestelltes ' und werden so als Text statt als Formel gelesen.
function csvCell(value) {
    let s = String(value === null || value === undefined ? '' : value);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
    return /[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

// Reine Zahlen gehen unveraendert durch, sonst waeren negative Werte in Excel Text.
const numberCell = text => (toNumber(text) === null ? '' : String(text).trim().replace('.', ','));

function toCsv({ units, columns }) {
    const day = iso => localDay(iso).split('-').reverse().join('.');
    return [
        ['Kennung', 'Angelegt am', ...columns.map(c => c.header)].map(csvCell),
        ['Min', '', ...columns.map(c => numberCell(c.min))],
        ['Max', '', ...columns.map(c => numberCell(c.max))],
        ...units.map(unit => [
            csvCell(unit.barcode), day(unit.createdAt),
            ...columns.map(c => numberCell((unit.cells.get(c.key) || {}).value))
        ])
    ].map(cells => cells.join(';')).join('\r\n');
}

module.exports = { listTemplates, buildReport, toCsv, csvCell };
