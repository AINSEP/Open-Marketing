import Papa from 'papaparse';
import { createFileReader, type FileContent, type FileReadLimits } from '@jini-ai/file-processor';
import { xlsxExtractor } from '@jini-ai/file-processor/read/xlsx';
import { idSchema, type CallContext, type CallOptions, type ManualLeadAdd, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ChatMedia } from './catalog.js';
import type { bindManualLeads } from './manual-leads.js';
import { bindBrowserLeadImport, importRow } from './browser-lead-import.js';
import { localFailure } from './local-auth.js';

export const leadImportSchema = z.strictObject({ attachmentId: idSchema.optional().describe('Attachment or Library asset ID for the lead file.'),
    attachmentName: z.string().min(1).max(255).optional().describe('Exact filename to search for when the ID is unavailable.'),
    sheet: z.number().int().nonnegative().optional().describe('Zero-based Excel sheet index.'),
    cursor: z.string().regex(/^(0|[1-9][0-9]{0,8})$/).optional().describe('Cursor returned with the previous page.') })
    .refine(value => value.attachmentId !== undefined || value.attachmentName !== undefined, { message: 'Pass attachmentId, or attachmentName for a file attached in chat' });
type Request = Omit<z.infer<typeof leadImportSchema>, 'attachmentId'> & { context: CallContext; attachmentId: string };
type Table = { header: readonly string[]; rows: readonly (readonly string[])[]; nextCursor?: string };
const limits: FileReadLimits = { maxInputBytes: 12 * 1024 * 1024, maxOutputBytes: 32 * 1024 * 1024, maxRows: 500, maxColumns: 512, maxSheets: 1000,
    maxExpandedBytes: 128 * 1024 * 1024, maxLines: 150_000, maxPages: 1 };
const sheetExtension = /\.(csv|tsv|xlsx)$/i;
const csvReader = createFileReader({ roots: {} }, { limits });

/** Resolve only an authenticated attachment. Jini owns both structured formats and all byte parsing. */
export function bindLeadImport(deps: {
    manual: ReturnType<typeof bindManualLeads>; read: ChatMedia['readAttachment'];
    canRead(input: Pick<Request, 'context' | 'attachmentId'>): Promise<boolean>;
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
        const file = { ...input, name, bytes };
        const parsed = /\.xlsx$/i.test(name) ? await readWorkbook(file, options) : await readCsv(file, options);
        if (!parsed.ok) return parsed;
        if (!await deps.canRead(input)) return localFailure<never>({ code: 'forbidden', message: 'Lead attachment access expired.' });
        return addRows({ ...input, ...parsed.value, add: deps.manual.add }, options);
    }
    return { importFile, ...bindBrowserLeadImport({ manual: deps.manual }) };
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
    const checked = await csvReader.read({ attachmentId: input.attachmentId, ...(input.cursor ? { cursor: input.cursor } : {}) }, { signal: options?.signal,
        attachments: { resolveAttachment: () => ({ name: input.name, bytes: input.bytes }) } });
    if (!checked.ok) return localFailure<never>({ code: checked.code === 'too_large' ? 'limit_exceeded' : 'invalid_input', message: checked.message });
    if (checked.content.kind !== 'csv') return invalidFile();
    const parsed = parseTable({ content: checked.content });
    if (!parsed.ok) return parsed;
    const csv = Papa.parse<string[]>(new TextDecoder('utf-8', { fatal: true }).decode(input.bytes), { delimiter: /\.tsv$/i.test(input.name) ? '\t' : ',', skipEmptyLines: true });
    const offset = Number(input.cursor ?? 0);
    if (csv.errors.length || csv.data.length < offset + parsed.value.table.rows.length + 1) return invalidFile();
    const rows = parsed.value.table.rows.map((row, index) => restoreContactCells({ row, raw: csv.data[offset + index + 1], header: parsed.value.header }));
    return { ok: true as const, value: { ...parsed.value, table: { ...parsed.value.table, rows } } };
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

async function addRows(input: Request & { table: Table; header: string[]; next?: { sheet: number; cursor: string }; add: ReturnType<typeof bindManualLeads>['add'] }, options?: CallOptions) {
    let added = 0;
    const rejected: { row: number; reason: string }[] = [];
    const offset = Number(input.cursor ?? 0);
    for (const [pageIndex, row] of input.table.rows.entries()) {
        const index = offset + pageIndex;
        if (options?.signal?.aborted) break;
        const parsed = rowInput({ header: input.header, row });
        if (!parsed.success) { rejected.push({ row: index + 2, reason: 'invalid_input' }); continue; }
        const result = await addRow({ ...input, row: parsed.data, index }, options);
        if (result.ok) added++;
        else rejected.push({ row: index + 2, reason: result.error.code });
    }
    return { ok: true as const, value: { added, rejected, cancelled: options?.signal?.aborted === true, ...(input.next ? { next: input.next } : {}) } };
}

function addRow(input: Request & { add: ReturnType<typeof bindManualLeads>['add']; row: ManualLeadAdd; index: number }, options?: CallOptions) {
    return input.add({ context: input.context, row: input.row,
        sourceId: JSON.stringify(['lead-import', input.attachmentId, input.sheet ?? 0, input.index]) }, options);
}
