/** CSV for saved reports. RFC 4180 quoting plus spreadsheet formula neutralization. */

type Cell = unknown;
type Row = Readonly<Record<string, Cell>>;
export type CsvColumn = { key: string; label: string };

// Spreadsheets run a cell that starts with one of these as a formula, even inside quotes.
const formulaStart = /^[=+\-@\t\r]/;

/** One cell as CSV text. Finite numbers stay numeric; every text value that could start a
 * formula gets a leading apostrophe; quotes, commas and line breaks are quoted.
 * @complexity O(length of the cell). */
export function csvCell(required: { value: Cell }): string {
    const { value } = required;
    if (value === null || value === undefined) return '';
    if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
    if (typeof value === 'boolean') return String(value);
    const raw = typeof value === 'string' ? value : JSON.stringify(value);
    const text = formulaStart.test(raw) || formulaStart.test(raw.trimStart()) ? "'" + raw : raw;
    return /[",\r\n]/.test(text) ? '"' + text.replaceAll('"', '""') + '"' : text;
}

/** A header line plus one line per row, CRLF separated as RFC 4180 asks.
 * @example reportCsv({ columns: [{ key: 'campaign', label: 'Campaign' }], rows: [{ campaign: 'Spring' }] })
 * @complexity O(rows x columns). */
export function reportCsv(required: { columns: readonly CsvColumn[]; rows: readonly Row[] }): string {
    const header = required.columns.map(column => csvCell({ value: column.label })).join(',');
    const lines = required.rows.map(row => required.columns.map(column => csvCell({ value: row[column.key] })).join(','));
    return [header, ...lines].join('\r\n') + '\r\n';
}
