import Papa from 'papaparse';
import { detectUnicodeEncoding } from '@jini-ai/core/text';
import { createFileReader, type FileContent, type FileReadLimits } from '@jini-ai/file-processor';
import { detectCsvDelimiter } from '@jini-ai/file-processor/csv-dialect';
import { xlsxExtractor } from '@jini-ai/file-processor/read/xlsx';
import { idSchema, type CallContext, type CallOptions, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ChatMedia } from './catalog.js';
import type { bindManualLeads } from './manual-leads.js';
import { bindBrowserLeadImport, importRow } from './browser-lead-import.js';
import { localImportPath, type ReadLocalImport } from './local-import.js';
import { localFailure } from './local-auth.js';

const leadImportRow = z.strictObject({
    name: z.string().max(160).describe('Person’s name.'), source: z.string().max(160).describe('Where the lead came from.'),
    email: z.string().max(320).optional().describe('Contact email.'), phone: z.string().max(128).optional().describe('Contact phone.'),
    consent: z.string().max(32).optional().describe('Declared consent. Defaults to unknown.'),
});
export const leadImportSchema = z.strictObject({ attachmentId: idSchema.optional().describe('Attachment or Library asset ID for the lead file.'),
    attachmentName: z.string().min(1).max(255).optional().describe('Exact filename to search for when the ID is unavailable.'),
    path: localImportPath.optional(),
    rows: leadImportRow.array().min(1).max(1000).optional().describe('Lead rows in their original order.'),
    sheet: z.number().int().nonnegative().optional().describe('Zero-based Excel sheet index.'),
    cursor: z.string().regex(/^(0|[1-9][0-9]{0,8})$/).optional().describe('Cursor returned with the previous page.') })
    .refine(value => value.rows ? !(value.path || value.attachmentId || value.attachmentName || value.sheet !== undefined || value.cursor)
        : value.path ? !(value.attachmentId || value.attachmentName) : Boolean(value.attachmentId || value.attachmentName),
    { message: 'Pass rows, a path, or an attachment reference.' });
type Request = Omit<z.infer<typeof leadImportSchema>, 'attachmentId' | 'rows' | 'path'> & { context: CallContext; attachmentId: string };
type Table = { header: readonly string[]; rows: readonly (readonly string[])[]; nextCursor?: string };
const limits: FileReadLimits = { maxInputBytes: 12 * 1024 * 1024, maxOutputBytes: 32 * 1024 * 1024, maxRows: 500, maxColumns: 512, maxSheets: 1000,
    maxExpandedBytes: 128 * 1024 * 1024, maxLines: 150_000, maxPages: 1 };
const sheetExtension = /\.(csv|tsv|xlsx)$/i;
const csvReader = createFileReader({ roots: {} }, { limits });

/** Resolve only an authenticated attachment. Jini owns both structured formats and all byte parsing. */
export function bindLeadImport(deps: {
    manual: ReturnType<typeof bindManualLeads>; read: ChatMedia['readAttachment'];
    canRead(input: Pick<Request, 'context' | 'attachmentId'>): Promise<boolean>;
    readLocalImport?: ReadLocalImport;
    resolveName?(input: { context: CallContext; name: string }): Promise<string | undefined>;
}) {
    async function importFile(named: Omit<Request, 'attachmentId'> & { attachmentId?: string }, options?: CallOptions) {
        const attachmentId = named.attachmentId ?? (named.attachmentName ? await deps.resolveName?.({ context: named.context, name: named.attachmentName }) : undefined);
        if (!attachmentId) return localFailure<never>({ code: 'invalid_input', message: `No CSV, TSV or XLSX named "${named.attachmentName ?? ''}" was found in this conversation or workspace.` });
        const input = { ...named, attachmentId };
        const { context } = input;
        if (!await deps.canRead(input)) return localFailure<never>({ code: 'forbidden', message: 'Lead file is unavailable.' });
        const loaded = await deps.read({ context, assetId: attachmentId, maxBytes: limits.maxInputBytes }, options);
        if (!loaded.ok) return loaded;
        const { asset, bytes } = loaded.value;
        const name = asset.record.originalFilename;
        if (!name || !sheetExtension.test(name) || asset.record.kind !== 'document') return invalidFile();
        if (bytes.byteLength > limits.maxInputBytes) return localFailure<never>({ code: 'limit_exceeded', message: 'Lead files must be 12 MiB or smaller.' });
        const parsed = await readLeadTable({ ...input, name, bytes }, options);
        if (!parsed.ok) return parsed;
        if (!await deps.canRead(input)) return localFailure<never>({ code: 'forbidden', message: 'Lead attachment access expired.' });
        return addRows({ context, source: ['lead-import', attachmentId, input.sheet ?? 0], offset: Number(input.cursor ?? 0), firstRow: 2,
            rows: parsed.value.table.rows.map(row => rowInput({ row, header: parsed.value.header })), next: parsed.value.next, add: addFromFile }, options);
    }
    /** A file row for someone already in the inbox is refused, as direct, browser and ad-form rows are. */
    const addFromFile: ReturnType<typeof bindManualLeads>['add'] = (row, options) => deps.manual.add({ ...row, skipExisting: true }, options);
    async function importPath(input: Omit<Request, 'attachmentId'> & { path: string; operationId: string }, options?: CallOptions) {
        if (!sheetExtension.test(input.path)) return invalidFile();
        if (!deps.readLocalImport) return localFailure<never>({ code: 'unavailable', message: 'Local file reader is unavailable.' });
        const loaded = await deps.readLocalImport({ ...input, maxBytes: limits.maxInputBytes }, options);
        if (!loaded.ok) return loaded;
        const file = { ...input, ...loaded.value, attachmentId: input.operationId };
        const parsed = await readLeadTable(file, options);
        if (!parsed.ok) return parsed;
        return addRows({ context: input.context, source: ['lead-import-path', input.operationId, input.sheet ?? 0], offset: Number(input.cursor ?? 0),
            firstRow: 2, rows: parsed.value.table.rows.map(row => rowInput({ row, header: parsed.value.header })), next: parsed.value.next, add: addFromFile }, options);
    }
    function importRows(input: { context: CallContext; rows: readonly z.infer<typeof leadImportRow>[]; operationId: string }, options?: CallOptions) {
        return addRows({ context: input.context, source: ['lead-import-rows', input.operationId], offset: 0, firstRow: 1,
            rows: input.rows.map(row => importRow({ row })), async add(row, callOptions) {
                const result = await deps.manual.importRow(row, callOptions);
                if (!result.ok) return result;
                const { lead } = result.value;
                return lead ? { ok: true, value: lead } : localFailure({ code: 'conflict', message: 'The lead already exists.' });
            } }, options);
    }
    return { importFile, importPath, importRows, ...bindBrowserLeadImport({ manual: deps.manual }) };
}

function readLeadTable(input: Request & { name: string; bytes: Uint8Array }, options?: CallOptions) {
    return /\.xlsx$/i.test(input.name) ? readWorkbook(input, options) : readCsv(input, options);
}

async function readWorkbook(input: Request & { name: string; bytes: Uint8Array }, options?: CallOptions) {
    try {
        const content = await xlsxExtractor.extract({ bytes: input.bytes, name: input.name, limits },
            { sheet: input.sheet ?? 0, cursor: Number(input.cursor ?? 0), signal: options?.signal });
        return parseTable({ content, sheet: input.sheet ?? 0 });
    } catch {
        return invalidFile();
    }
}

/** Jini enforces the file, format, column and row limits, then redacts PII for its display DTO.
 * Its public CSV reader has no raw import mode. Reuse the very same Papa Parse codec over the
 * same bytes for contact fields only. Replace this bridge when Jini exposes its raw CSV port.
 */
async function readCsv(input: Request & { name: string; bytes: Uint8Array }, options?: CallOptions) {
    const text = decodeText({ bytes: input.bytes });
    if (text === undefined) return invalidFile();
    const delimiter = detectCsvDelimiter(text);
    const checked = await csvReader.read({ attachmentId: input.attachmentId, delimiter, ...(input.cursor ? { cursor: input.cursor } : {}) }, { signal: options?.signal,
        attachments: { resolveAttachment: () => ({ name: input.name, bytes: input.bytes }) } });
    if (!checked.ok) return localFailure<never>({ code: checked.code === 'too_large' ? 'limit_exceeded' : 'invalid_input', message: checked.message });
    if (checked.content.kind !== 'csv') return invalidFile();
    const parsed = parseTable({ content: checked.content });
    if (!parsed.ok) return parsed;
    const csv = Papa.parse<string[]>(text, { delimiter, skipEmptyLines: true });
    const offset = Number(input.cursor ?? 0);
    if (csv.errors.length || csv.data.length < offset + parsed.value.table.rows.length + 1) return invalidFile();
    const rows = parsed.value.table.rows.map((row, index) => restoreContactCells({ row, raw: csv.data[offset + index + 1], header: parsed.value.header }));
    return { ok: true as const, value: { ...parsed.value, table: { ...parsed.value.table, rows } } };
}

/** Ad platforms and spreadsheet apps often export UTF-16. */
function decodeText({ bytes }: { bytes: Uint8Array }) {
    try {
        return new TextDecoder(detectUnicodeEncoding({ bytes }), { fatal: true }).decode(bytes);
    } catch { /* Invalid text must take the import validation path. */
        return undefined;
    }
}

function restoreContactCells(input: { row: readonly string[]; raw: readonly string[]; header: readonly string[] }) {
    return input.header.map((name, index) => name === 'email' || name === 'phone' ? input.raw[index] ?? '' : input.row[index] ?? '');
}

function invalidFile() {
    return localFailure<never>({ code: 'invalid_input', message: 'Attach a CSV or TSV, or select a sheet from an XLSX file with name, source, and email or phone columns.' });
}

/** Return a stable continuation for the current page or the next worksheet. */
function parseTable({ content, sheet = 0 }: { content: FileContent; sheet?: number }): Outcome<{ table: Table; header: string[]; next?: { sheet: number; cursor: string } }> {
    const table = content.kind === 'csv' ? content : content.kind === 'workbook' ? content.sheets[0] : undefined;
    if (!table) return invalidFile();
    const header = table.header.map(cell => cell.trim().toLowerCase());
    if (!header.includes('name') || !header.includes('source') || (!header.includes('email') && !header.includes('phone'))) return invalidFile();
    if (!table.rows.length || new Set(header).size !== header.length) return invalidFile();
    const next = nextTablePage({ content, sheet, cursor: table.nextCursor });
    return { ok: true, value: { table, header, ...(next ? { next } : {}) } };
}

function nextTablePage({ content, sheet, cursor }: { content: FileContent; sheet: number; cursor?: string }) {
    if (cursor) return { sheet, cursor };
    if (content.kind === 'workbook' && sheet + 1 < (content.totalSheets ?? content.sheets.length)) return { sheet: sheet + 1, cursor: '0' };
    return undefined;
}

function rowInput(input: { header: readonly string[]; row: readonly string[] }) {
    return importRow({ row: Object.fromEntries(input.header.map((key, index) => [key, input.row[index]?.trim() || undefined])) });
}

async function addRows(input: { context: CallContext; source: readonly (string | number)[]; offset: number; firstRow: number;
    rows: readonly ReturnType<typeof importRow>[]; next?: { sheet: number; cursor: string }; add: ReturnType<typeof bindManualLeads>['add'] }, options?: CallOptions) {
    let added = 0;
    const rejected: { row: number; reason: string }[] = [];
    for (const [pageIndex, parsed] of input.rows.entries()) {
        if (options?.signal?.aborted) break;
        const index = input.offset + pageIndex;
        const row = index + input.firstRow;
        if (!parsed.success) { rejected.push({ row, reason: 'invalid_input' }); continue; }
        const result = await input.add({ context: input.context, row: parsed.data, sourceId: JSON.stringify([...input.source, index]) }, options);
        if (result.ok) added++;
        else rejected.push({ row, reason: result.error.code });
    }
    return { ok: true as const, value: { added, rejected, cancelled: options?.signal?.aborted === true, ...(input.next ? { next: input.next } : {}) } };
}
