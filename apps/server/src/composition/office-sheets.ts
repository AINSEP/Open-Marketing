import type { OfficeFile } from '@jini-ai/office/export';
import { bounds, createSheets, createWorkbookPort, readRange, type WorkbookRef, type WorkbookSnapshot } from '@jini-ai/office/spreadsheets';
import { a1Range, sheetName, sheetPatchSchema } from '@jini-ai/office/spreadsheets/tools';
import { createSqliteUnitOfWork, type OfficeSqliteKernel } from '@jini-ai/office/storage/sqlite';
import { OfficeError, type RevisionedStore, type RowQuery } from '@jini-ai/office/storage';
import { idSchema, type CallContext, type ClockPort, type IdPort } from '@open-marketing/contracts';
import { z } from 'zod';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { scopeKey } from './calendar.js';
import type { bindServerDatabase } from './database.js';
import { bindOfficeLibrary } from './office-files.js';
import { exportNote, officeFileList, officeToolAttempt, pendingNote, suggest } from './office-doc-tools.js';
import { sheetCatalogTools, sheetFiles, type SheetRow, sheetTitle } from './office-sheet-catalog.js';
import { createSheetPatchParts } from './office-sheet-save.js';
import { datedStore } from './office-store.js';

type Database = Pick<ReturnType<typeof bindServerDatabase>, 'kernel' | 'unit' | 'reads'>;
const maxRangeCells = 256;
const sheetLimits = { cellChars: 4096, formulaChars: 4096 };
const target = z.strictObject({ id: idSchema });
const revision = target.extend({ revision: z.number().int().positive() });
const sql = z.string().trim().min(1).max(20_000)
    .describe('One read-only SQLite SELECT over the table named sheet. Row 1 holds the column names; quote names with spaces, such as "Spend (USD)".');
const question = target.extend({ sql, sheet: sheetName.optional() });

export function bindOfficeSheets({ kernel, unit, reads }: Database, { clock }: { clock?: ClockPort } = {}) {
    const patchPart = createSheetPatchParts();
    const transact: OfficeSqliteKernel['transact'] = work => unit.transaction({ work });
    const initialize = () => unit.transaction({ work: () => createSqliteUnitOfWork<Record<string, SheetRow>>({ ...kernel, transact }) });
    let storage: ReturnType<typeof initialize> | undefined;
    let adapters: ReturnType<typeof spreadsheetAdapters> | undefined;
    return async ({ context }: { context: CallContext }) => {
        storage ??= initialize().catch((error: unknown) => { storage = undefined; throw error; });
        adapters ??= spreadsheetAdapters().catch((error: unknown) => { adapters = undefined; throw error; });
        const scope = scopeKey({ context });
        const rows = (await storage).store('sheet:' + scope) as RevisionedStore<SheetRow, WorkbookRef>;
        const store = datedStore({ store: rows }, { clock });
        const port = createWorkbookPort({
            ...store,
            read: ref => reads.transaction({ work: () => store.read(ref) }),
        }, await adapters);
        const { saved } = await adapters;
        return {
            port,
            patchPart: ({ value }: { value: unknown }) => patchPart({ port, scope, value }),
            files: sheetFiles({ store }),
            /** Inspect or query the worksheets of a saved workbook. */
            async table({ ref }: { ref: WorkbookRef }) {
                const snapshot = await port.open({ ref });
                return { snapshot, ...saved({ snapshot }) };
            },
            list: (query: RowQuery<WorkbookRef>) => reads.transaction({ work: () => store.list(query) }),
            readRange: (input: Parameters<typeof port.readRange>[0]) => port.readRange(input),
        };
    };
}

type Query = { sheet?: string; sql: string; signal: AbortSignal };

async function spreadsheetAdapters() {
    const [{ createNodeSheetCodec, encodeWorkbook }, { detectCsvDelimiter }, { readXlsx }, { xlsxExporter }, { createWorkbookSqliteAnalysis }] =
        await Promise.all([import('@jini-ai/office/spreadsheets/xlsx'), import('@jini-ai/file-processor/csv-dialect'),
            import('@jini-ai/file-processor/read/xlsx'), import('@jini-ai/file-processor/write/xlsx'), import('@jini-ai/office/spreadsheets/sqlite')]);
    const processor = { readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter };
    const codec = createNodeSheetCodec(processor);
    const analysis = createWorkbookSqliteAnalysis();
    // Stay under the 64 KiB tool result. Results saved to a file have no such limit.
    const replyAnalysis = createWorkbookSqliteAnalysis({ responseBudget: { bytes: 48 * 1024 } });
    /** Read worksheets directly from storage. A CSV round trip would escape negative numbers stored as text. */
    const saved = ({ snapshot: { workbook } }: { snapshot: WorkbookSnapshot }) => {
        const open = async () => workbook.worksheets;
        const source = { format: workbook.format, bytes: new Uint8Array() };
        const reply = createSheets({ codec: { ...codec, open }, analysis: replyAnalysis, sheetLimits });
        const file = createSheets({ codec: { ...codec, open }, analysis, sheetLimits });
        return {
            inspect: ({ sheet }: { sheet?: string }) => reply.inspect({ ...source, sheet }),
            query: (input: Query) => reply.query({ ...source, ...input }),
            csv: async (input: Query) => file.encodeResult({ result: await file.query({ ...source, ...input }, { save: true }) }),
        };
    };
    return { sheetLimits, sheets: createSheets({ codec, analysis, sheetLimits }), encode: encodeWorkbook(processor), saved };
}

function cellAddress({ column, row }: { column: number; row: number }) {
    let letters = '';
    for (let position = column + 1; position > 0; position = Math.floor((position - 1) / 26)) {
        letters = String.fromCharCode(65 + (position - 1) % 26) + letters;
    }
    return letters + (row + 1);
}

export function sheetRangePage({ range, offset, maxCells = maxRangeCells }: { range: string; offset: number; maxCells?: number }) {
    const { start, end, size } = bounds(range);
    if (offset >= size) throw new OfficeError('invalid-range', 'The continuation offset is past the requested range.');
    const width = end.column - start.column + 1;
    const row = start.row + Math.floor(offset / width);
    const column = start.column + offset % width;
    const rows = column === start.column ? Math.max(1, Math.floor(maxCells / width)) : 1;
    const lastRow = Math.min(row + rows - 1, end.row);
    const lastColumn = Math.min(column + maxCells - 1, end.column);
    return { range: cellAddress({ column, row }) + ':' + cellAddress({ column: lastColumn, row: lastRow }),
        cells: (lastRow - row + 1) * (lastColumn - column + 1), total: size };
}

type Sheets = Awaited<ReturnType<ReturnType<typeof bindOfficeSheets>>>;

async function rangeReply({ sheets, value }: { sheets: Sheets; value: { id: string; range: string; sheet?: string; offset?: number; revision?: number } }) {
    const ref = value.id as WorkbookRef;
    const current = await sheets.port.open({ ref });
    if (value.revision !== undefined && current.revision !== value.revision) throw new OfficeError('stale-revision', 'The spreadsheet changed. Read the latest revision from offset zero.');
    const offset = value.offset ?? 0;
    for (let maxCells = maxRangeCells; maxCells > 0; maxCells = Math.floor(maxCells / 2)) {
        const page = sheetRangePage({ range: value.range, offset, maxCells });
        // Read and continuation metadata come from one saved workbook revision.
        const result = readRange(current, value.sheet, page.range, sheetLimits);
        const nextOffset = offset + page.cells < page.total ? offset + page.cells : undefined;
        const reply = { ...result, id: value.id, revision: current.revision,
            ...(nextOffset === undefined ? {} : { nextOffset, message: 'Call om_sheet_read_range with the original range, this revision, and offset equal to nextOffset.' }) };
        if (Buffer.byteLength(JSON.stringify(reply)) <= 64 * 1024) return reply;
    }
    throw new OfficeError('invalid-range', 'The cell exceeds the spreadsheet cell size limit.');
}

function sheetFile({ file }: { file: OfficeFile }): OfficeFile {
    if (/\.xlsx$/iu.test(file.name)) return { ...file, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' };
    if (!/\.(?:csv|tsv)$/iu.test(file.name) && !['text/csv', 'text/tab-separated-values'].includes(file.mimeType)) return file;
    const bom = file.bytes[0] === 0xff && file.bytes[1] === 0xfe ? 'utf-16le'
        : file.bytes[0] === 0xfe && file.bytes[1] === 0xff ? 'utf-16be' : undefined;
    const bytes = bom ? new TextEncoder().encode(new TextDecoder(bom, { fatal: true }).decode(file.bytes)) : file.bytes;
    return { name: file.name.replace(/\.tsv$/iu, '.csv'), mimeType: 'text/csv', bytes };
}

export function officeSheetTools({ sheets, library, ids }: {
    sheets: ReturnType<typeof bindOfficeSheets>; library: ReturnType<typeof bindOfficeLibrary>; ids: IdPort;
}) {
    function define<T>(tool: { name: string; capability: string; schema: z.ZodType<T>; policy: 'read' | 'write';
        work(input: { sheets: Sheets; value: T; context: CallContext; signal?: AbortSignal }): Promise<unknown> }) {
        return serviceDefinition({ ...tool, name: 'om_sheet_' + tool.name,
            invoke: async input => officeToolAttempt({ work: async () => tool.work({ ...input, sheets: await sheets(input) }) }) });
    }
    const newRef = () => ids.next({}) as WorkbookRef;
    return [
        define({ name: 'list', capability: 'List saved spreadsheets in the current workspace', policy: 'read',
            schema: z.strictObject({ after: idSchema.optional(), includeTrashed: z.boolean().optional().describe('Also list spreadsheets in Trash.') }),
            work: async ({ sheets, value }) => {
                const { items, next } = await sheets.list({ after: value.after as WorkbookRef | undefined, limit: 50, includeTrashed: value.includeTrashed });
                return { items: items.map(({ ref, row, revision, trashed }) => ({ id: ref, title: row.title, revision, trashed })), ...(next === undefined ? {} : { next }) };
            } }),
        define({ name: 'create', capability: 'Create a spreadsheet with a blank worksheet', policy: 'write',
            schema: z.strictObject({ title: sheetTitle }),
            work: async ({ sheets, value }) => summary({ snapshot: await sheets.port.create({ ref: newRef(), title: value.title }) }) }),
        define({ name: 'read_range', capability: 'Read a page of values and formulas from an A1 spreadsheet range', policy: 'read',
            schema: target.extend({ range: a1Range, sheet: sheetName.optional(), offset: z.number().int().nonnegative().optional(), revision: revision.shape.revision.optional() }),
            work: rangeReply }),
        define({ name: 'inspect', capability: 'List the worksheets, column names, column types, row count and first rows of a saved spreadsheet', policy: 'read',
            schema: target.extend({ sheet: sheetName.optional() }),
            work: async ({ sheets, value }) => inspectReply({ table: await sheets.table({ ref: value.id as WorkbookRef }), sheet: value.sheet }) }),
        define({ name: 'query', capability: 'Count, total, filter or group the rows of a saved workspace spreadsheet with SQL. Pass its saved spreadsheet ID as id. For a CSV or Excel attachment, use spreadsheet_query instead', policy: 'read', schema: question,
            work: async ({ sheets, value: { id, ...query }, signal = neverAborted() }) => {
                const { snapshot, ...table } = await sheets.table({ ref: id as WorkbookRef });
                const result = await table.query({ ...query, signal });
                return { id, revision: snapshot.revision, ...result,
                    ...(result.truncated ? { message: 'Only the first rows fit. Group or filter the rows, or save the whole result with om_sheet_save_result.' } : {}) };
            } }),
        define({ name: 'save_result', capability: 'Save the full result of a spreadsheet SQL query as a CSV file in the Library', policy: 'write',
            schema: question.extend({ name: z.string().trim().min(1).max(200).describe('Name for the new file.') }),
            work: async ({ sheets, context, value: { id, name, ...query }, signal = neverAborted() }) => {
                const { csv } = await sheets.table({ ref: id as WorkbookRef });
                return library.save({ context, signal, file: { name: name.replace(/\.csv$/iu, '') + '.csv', mimeType: 'text/csv', bytes: await csv({ ...query, signal }) } });
            } }),
        define({ name: 'write_cells', capability: 'Apply a spreadsheet patch to write cells, formulas or sheet layout', policy: 'write',
            schema: revision.extend({ suggest, patch: sheetPatchSchema }),
            work: async ({ sheets, value }) => summary({ snapshot: await sheets.port.edit({ ref: value.id as WorkbookRef, expectedRevision: value.revision, suggestion: value.suggest, patch: value.patch }) }) }),
        define({ name: 'undo', capability: 'Undo the most recent spreadsheet edit', policy: 'write', schema: revision,
            work: async ({ sheets, value }) => summary({ snapshot: await sheets.port.undo({ ref: value.id as WorkbookRef, expectedRevision: value.revision }) }) }),
        define({ name: 'accept', capability: 'Accept the suggestions waiting in a spreadsheet when the owner asks', policy: 'write', schema: revision,
            work: async ({ sheets, value }) => summary({ snapshot: await sheets.port.accept({ ref: value.id as WorkbookRef, expectedRevision: value.revision }) }) }),
        define({ name: 'import', capability: 'Open a CSV or XLSX from the Library as a new workspace spreadsheet', policy: 'write',
            schema: z.strictObject({ reference: z.string().min(1).max(128) }),
            work: async ({ sheets, context, value }) => summary({ snapshot: await sheets.port.importFile({ ref: newRef(), file: sheetFile({ file: await library.read({ context, ...value }) }) }) }) }),
        define({ name: 'export', capability: 'Save a spreadsheet as an XLSX or CSV file in the Library', policy: 'write',
            schema: revision.extend({ format: z.enum(['xlsx', 'csv']), sheet: sheetName.optional() }),
            work: async ({ sheets, context, value, signal }) => {
                const ref = value.id as WorkbookRef;
                const file = await sheets.port.export({ ref, expectedRevision: value.revision, format: value.format, sheet: value.sheet });
                return { ...await library.save({ context, signal, file }), ...exportNote(await sheets.port.open({ ref })) };
            } }),
        ...sheetCatalogTools({ sheets, ids }),
    ];
}

function neverAborted() {
    return new AbortController().signal;
}

const maxColumns = 200;

async function inspectReply({ table, sheet }: { table: Awaited<ReturnType<Sheets['table']>>; sheet?: string }) {
    const { snapshot } = table;
    const { columns, sample, ...facts } = await table.inspect({ sheet });
    const cells = snapshot.workbook.worksheets.find(({ name }) => name === facts.sheet)?.cells ?? [];
    const uncalculated = cells.filter(({ formula, value }) => formula && value === null).length;
    // A wide sheet can exceed the tool result limit through its sample alone.
    const fits = Buffer.byteLength(JSON.stringify(sample)) <= 24 * 1024;
    return { id: snapshot.ref, title: snapshot.title, revision: snapshot.revision, ...facts,
        columnCount: columns.length, columns: columns.slice(0, maxColumns), ...(fits ? { sample } : {}),
        ...(uncalculated ? { uncalculatedFormulas: uncalculated, message: 'These formulas have no saved result, so a query reads them as empty.' } : {}) };
}

function summary({ snapshot }: { snapshot: WorkbookSnapshot }) {
    return { id: snapshot.ref, title: snapshot.title, revision: snapshot.revision, canUndo: snapshot.canUndo, ...pendingNote(snapshot) };
}

export function readOfficeSheet({ sheets, command }: { sheets: ReturnType<typeof bindOfficeSheets>;
    command: { id: string; context: CallContext; value: unknown } }) {
    return officeToolAttempt({ work: async () => {
        const scoped = await sheets(command);
        if (command.id === 'sheet.list') return officeFileList({ value: command.value, list: scoped.list });
        if (command.id === 'sheet.patch_part') return scoped.patchPart(command);
        const { id } = target.parse(command.value);
        return scoped.port.open({ ref: id as WorkbookRef });
    } });
}
