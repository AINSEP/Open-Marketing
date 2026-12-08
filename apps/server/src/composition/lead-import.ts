import { createFileReader, type FileContent } from '@jini-ai/file-processor';
import { xlsxExtractor } from '@jini-ai/file-processor/read/xlsx';
import { idSchema, manualLeadAddSchema, type CallContext, type CallOptions, type ManualLeadAdd, type Outcome } from '@open-marketing/contracts';
import { z } from 'zod';
import type { ChatMedia } from './catalog.js';
import type { bindManualLeads } from './manual-leads.js';
import { localFailure } from './local-auth.js';

export const leadImportSchema = z.strictObject({ attachmentId: idSchema, sheet: z.number().int().min(0).max(100).optional() });
type Request = z.infer<typeof leadImportSchema> & { context: CallContext };
type Table = { header: readonly string[]; rows: readonly (readonly string[])[]; nextCursor?: string };
const limits = { maxInputBytes: 1_048_576, maxOutputBytes: 160_000, maxRows: 100, maxColumns: 20, maxSheets: 1, maxExpandedBytes: 12_000_000 };
const sheetExtension = /\.(csv|xlsx)$/i;

/** Resolve only an authenticated attachment. Jini owns both structured formats and all byte parsing. */
export function bindLeadImport(deps: {
    manual: ReturnType<typeof bindManualLeads>; read: ChatMedia['readAttachment'];
    canRead(input: Pick<Request, 'context' | 'attachmentId'>): Promise<boolean>;
}) {
    const reader = createFileReader({ roots: {} }, { limits, extractors: [xlsxExtractor] });
    async function importFile(input: Request, options?: CallOptions) {
        const { context, attachmentId, sheet } = input;
        if (!await deps.canRead(input)) return localFailure<never>({ code: 'forbidden', message: 'Lead file is not attached to this request.' });
        const loaded = await deps.read({ context, assetId: attachmentId, maxBytes: limits.maxInputBytes }, options);
        if (!loaded.ok) return loaded;
        const { asset, bytes } = loaded.value;
        const name = asset.record.originalFilename;
        if (!name || !sheetExtension.test(name) || asset.record.kind !== 'document') return invalidFile();
        const result = await reader.read({ attachmentId, sheet }, { signal: options?.signal,
            attachments: { resolveAttachment: () => ({ name, bytes }) } });
        if (!result.ok) return localFailure<never>({ code: result.code === 'too_large' ? 'limit_exceeded' : 'invalid_input', message: result.message });
        const parsed = parseTable(result.content);
        if (!parsed.ok) return parsed;
        if (!await deps.canRead(input)) return localFailure<never>({ code: 'forbidden', message: 'Lead attachment access expired.' });
        return addRows({ ...input, ...parsed.value, add: deps.manual.add }, options);
    }
    return { importFile };
}

function invalidFile() {
    return localFailure<never>({ code: 'invalid_input', message: 'Attach a CSV or select a sheet from an XLSX file with name, source, and email or phone columns.' });
}

/** Reject truncation instead of silently losing rows. Only the selected worksheet is imported. */
function parseTable(content: FileContent): Outcome<{ table: Table; header: string[] }> {
    const table = content.kind === 'csv' ? content : content.kind === 'workbook' ? content.sheets[0] : undefined;
    if (!table) return invalidFile();
    if (table.nextCursor) return localFailure({ code: 'limit_exceeded', message: 'Split the file into sheets or files of 100 rows or fewer.' });
    const header = table.header.map(cell => cell.trim().toLowerCase());
    if (!header.includes('name') || !header.includes('source') || (!header.includes('email') && !header.includes('phone'))) return invalidFile();
    if (!table.rows.length || new Set(header).size !== header.length) return invalidFile();
    return { ok: true, value: { table, header } };
}

function rowInput(input: { header: readonly string[]; row: readonly string[] }) {
    const cell = (key: string) => input.row[input.header.indexOf(key)]?.trim() || undefined;
    return manualLeadAddSchema.safeParse({
        name: cell('name'), source: cell('source'), email: cell('email'), phone: cell('phone'), consent: cell('consent') ?? 'unknown',
    });
}

async function addRows(input: Request & { table: Table; header: string[]; add: ReturnType<typeof bindManualLeads>['add'] }, options?: CallOptions) {
    let added = 0;
    const rejected: { row: number; reason: string }[] = [];
    for (const [index, row] of input.table.rows.entries()) {
        if (options?.signal?.aborted) break;
        const parsed = rowInput({ header: input.header, row });
        if (!parsed.success) { rejected.push({ row: index + 2, reason: 'invalid_input' }); continue; }
        const result = await addRow({ ...input, row: parsed.data, index }, options);
        if (result.ok) added++;
        else rejected.push({ row: index + 2, reason: result.error.code });
    }
    return { ok: true as const, value: { added, rejected, cancelled: options?.signal?.aborted === true } };
}

function addRow(input: Request & { add: ReturnType<typeof bindManualLeads>['add']; row: ManualLeadAdd; index: number }, options?: CallOptions) {
    return input.add({ context: input.context, row: input.row,
        sourceId: JSON.stringify(['lead-import', input.attachmentId, input.sheet ?? 0, input.index]) }, options);
}
