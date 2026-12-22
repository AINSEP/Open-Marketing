import { z } from 'zod';
import { boundedJsonSchema } from '@open-marketing/contracts';
import type { SheetDocument, SheetEdit, SheetPatch } from '@jini-ai/office/spreadsheets';
import type { mountSheetGrid } from '@jini-ai/office/spreadsheets/univer';
import {
    downloadOfficeFile, failure, importOfficePage, officeAction, officeField, officeLibraryPicker,
    openOfficeRecord, readOfficePiece, runOfficeTool, type PieceAdapter, type PieceConnection, type PieceScope,
} from './office-piece.js';

type SheetTarget = { ref: string };
type SheetWrite = SheetTarget & { revision: number; patch: SheetPatch | { op: 'accept' | 'undo' } };
type SheetDownload = SheetTarget & { revision: number; format: 'csv' | 'xlsx'; sheet?: string };
type MountGrid = typeof mountSheetGrid;
type CreatePage = (options: Record<string, unknown>) => PieceAdapter;
type NativeGrid = { grid: ReturnType<MountGrid>; document: SheetDocument; saved: SheetEdit[] };
const list = z.object({ items: z.array(z.object({ id: z.string(), title: z.string() })) });
const record = z.object({ id: z.string() });
const gridTabs = z.object({ sheetOrder: z.array(z.string()), sheets: z.record(z.string(), z.object({ name: z.string() })) });

export async function connectSpreadsheets(connection: PieceConnection) {
    const createSpreadsheetPageAdapter = await importOfficePage<CreatePage>({ ...connection, piece: 'spreadsheet', name: 'createSpreadsheetPageAdapter' });
    return {
        invoke: async () => list.parse(await readOfficePiece({ ...connection, name: 'sheet.list' })).items,
        async mount(scope: PieceScope) {
            if (scope.route.view === 'editor') await import('@jini-ai/office/spreadsheets/styles.css');
            const port = spreadsheetBindings({ ...connection, signal: scope.signal, root: scope.root });
            const open = z.function({ input: [z.string(), z.string(), z.object({ ref: z.string().optional() }).optional()] })
                .implement((_piece, _view, params) => openOfficeRecord({ piece: 'spreadsheet', ref: params?.ref }));
            const page = createSpreadsheetPageAdapter(port);
            const controls = await spreadsheetControls({ scope, connection });
            const release = await page.mount({ ...scope, open });
            scope.root.prepend(controls);
            return release;
        },
    };
}

function spreadsheetBindings(connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal'> & { root: HTMLElement }) {
    let native: NativeGrid | undefined;
    const open = ({ ref }: SheetTarget) => readOfficePiece({ ...connection, name: 'sheet.get', input: { id: ref } });
    const commands = { accept: 'om_sheet_accept', undo: 'om_sheet_undo', write_cells: 'om_sheet_write_cells', export: 'om_sheet_export' } as const;
    const run = ({ name, input }: { name: keyof typeof commands; input: unknown }) =>
        runOfficeTool({ ...connection, name: commands[name], input: JSON.parse(JSON.stringify(input)) });
    return {
        async loadGrid() {
            await import('@jini-ai/office/spreadsheets/univer.css');
            const { mountSheetGrid } = await import('@jini-ai/office/spreadsheets/univer');
            const mount: MountGrid = options => {
                const grid = mountSheetGrid(options);
                native = { grid, document: options.document, saved: [] };
                return grid;
            };
            return mount;
        },
        bindings: {
            open,
            async patch({ ref, revision, patch }: SheetWrite) {
                const target = { id: ref, revision };
                if (patch.op === 'undo' || patch.op === 'accept') {
                    await run({ name: patch.op, input: target });
                    return open({ ref });
                }
                const current = patch.op === 'sheet.capture' ? await native?.grid.edits({}) : undefined;
                const write = current && native ? compactCapture({ native, current, target, patch }) : patch;
                await run({ name: 'write_cells', input: { ...target, patch: write } });
                if (current && native) native.saved = current;
                return open({ ref });
            },
            async download({ ref, revision, format, sheet }: SheetDownload) {
                const file = await run({ name: 'export', input: { id: ref, revision, format, sheet } });
                downloadOfficeFile({ file, root: connection.root });
            },
        },
    };
}

function compactCapture({ native, current, target, patch }: { native: NativeGrid; current: SheetEdit[]; target: unknown; patch: SheetWrite['patch'] }) {
    if (patch.op !== 'sheet.capture' || boundedJsonSchema.safeParse({ target, patch }).success) return patch;
    const { sheets, sheetOrder } = gridTabs.parse(JSON.parse(patch.grid));
    const names = sheetOrder.map(id => sheets[id]?.name);
    if (JSON.stringify(names) !== JSON.stringify(native.document.worksheets.map(sheet => sheet.name))) {
        throw failure({ code: 'limit-exceeded', message: 'This workbook is too large to save worksheet layout changes in one operation.' });
    }
    const edits = changedCells({ document: native.document, saved: native.saved, current });
    if (!edits.length) throw failure({ code: 'limit-exceeded', message: 'This workbook is too large to save formatting changes in one operation.' });
    return { op: 'sheet.edit' as const, edits };
}

const cellKey = ({ sheet, row, column }: SheetEdit) => JSON.stringify([sheet, row, column]);

export function changedCells({ document, saved, current }: { document: SheetDocument; saved: SheetEdit[]; current: SheetEdit[] }) {
    const currentByCell = new Map(current.map(cell => [cellKey(cell), cell]));
    const savedByCell = new Map(saved.map(cell => [cellKey(cell), cell]));
    const edits = current.filter(cell => {
        const before = savedByCell.get(cellKey(cell));
        return !before || before.value !== cell.value || before.formula !== cell.formula;
    });
    for (const cell of saved) {
        if (!currentByCell.has(cellKey(cell))) {
            const original = document.worksheets.find(sheet => sheet.name === cell.sheet)?.cells.find(item => item.row === cell.row && item.column === cell.column);
            edits.push({ sheet: cell.sheet, row: cell.row, column: cell.column, value: null, ...original });
        }
    }
    return edits;
}

async function spreadsheetControls({ scope, connection }: { scope: PieceScope; connection: PieceConnection }) {
    const { root, route, signal, t } = scope;
    const toolbar = root.ownerDocument.createElement('div');
    toolbar.className = 'om-office__controls';
    if (route.params?.ref) {
        toolbar.append(officeAction({ root, label: t('All spreadsheets'), run: () => openOfficeRecord({ piece: 'spreadsheet' }) }));
        return toolbar;
    }
    const title = officeField({ root, name: 'title', label: t('Spreadsheet title') });
    const library = await officeLibraryPicker({ root, label: t('Spreadsheet from Library'), connection, kind: 'sheet' });
    const status = root.ownerDocument.createElement('p');
    status.setAttribute('role', 'status');
    const open = ({ name, input }: { name: 'om_sheet_create' | 'om_sheet_import'; input: unknown }) => {
        status.textContent = '';
        void runOfficeTool({ ...connection, signal, name, input }).then(value => {
            if (!signal.aborted) openOfficeRecord({ piece: 'spreadsheet', ref: record.parse(value).id });
        }).catch((error: unknown) => { if (!signal.aborted) status.textContent = error instanceof Error ? error.message : String(error); });
    };
    const importSheet = officeAction({ root, label: t('Open from Library'), run: () =>
        open({ name: 'om_sheet_import', input: { reference: library.select.value } }) });
    importSheet.disabled = library.select.options.length === 0;
    toolbar.append(title.wrapper, officeAction({ root, label: t('New spreadsheet'), run: () =>
        open({ name: 'om_sheet_create', input: { title: title.input.value } }) }), library.wrapper, importSheet, status);
    return toolbar;
}
