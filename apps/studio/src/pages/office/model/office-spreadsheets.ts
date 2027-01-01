import { captureOfficeSave } from './office-save-guard.js';
import { z } from 'zod';
import type { SheetPatch } from '@jini-ai/office/spreadsheets';
import type { mountSheetGrid } from '@jini-ai/office/spreadsheets/univer';
import {
    downloadOfficeFile, importOfficePage, lastingSignal, officeImport, officeLibraryPicker, listOfficeFiles,
    officeListNavigation, openOfficeRecord, pieceInvoke, readOfficePiece, runOfficeTool, type PieceAdapter, type PieceConnection, type PieceScope,
} from './office-piece.js';
import { sheetCharts } from './office-sheet-charts.js';
import { createSheetSave } from './office-sheet-save.js';
import { mirrorPageButtons, savedUndoButton } from './office-header.js';
import type { OfficeTranslation } from './office-module.js';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';

/** Assistant calls that can change a spreadsheet or the list of spreadsheets. */
export const sheetWrites = /^(?:.*__)?om_sheet_(?!(?:list|read_range|inspect|query|export)$)[a-z_]{1,40}$/;

type SheetTarget = { ref: string };
type SheetWrite = SheetTarget & { revision: number; patch: SheetPatch | { op: 'accept' | 'undo' } };
type SheetDownload = SheetTarget & { revision: number; format: 'csv' | 'xlsx'; sheet?: string };
type MountGrid = typeof mountSheetGrid;
type CreatePage = (options: Record<string, unknown>) => PieceAdapter;
const record = z.object({ id: z.string() });
const openedSheet = z.object({ title: z.string() });
const listRow = z.object({ id: z.string(), revision: z.number() });

const navigation = officeListNavigation({ piece: 'spreadsheet' });

export async function connectSpreadsheets(connection: PieceConnection) {
    const createSpreadsheetPageAdapter = await importOfficePage<CreatePage>({ ...connection, piece: 'spreadsheet', name: 'createSpreadsheetPageAdapter' });
    return {
        invoke: pieceInvoke.implementAsync(async (_name, query) => listOfficeFiles({ connection, name: 'sheet.list', query })),
        async mount(scope: PieceScope) {
            if (scope.route.view === 'editor') await import('@jini-ai/office/spreadsheets/styles.css');
            const port = spreadsheetBindings({ ...connection, signal: scope.signal, root: scope.root, ref: scope.route.params?.ref });
            const page = createSpreadsheetPageAdapter({ ...port, ...editorAdditions({ connection, scope }) });
            const controls = scope.route.view === 'editor' ? undefined : await importControls({ scope, connection });
            const release = await page.mount({ ...scope, ...navigation, ...captureOfficeSave(scope) });
            if (scope.route.view === 'editor') return editorRelease({ scope, connection, release });
            if (controls) scope.root.prepend(controls);
            const unwatch = watchChatWrites({ session: connection.session, changes: sheetWrites, refresh: () => reloadList({ root: scope.root }) });
            return () => { unwatch(); if (typeof release === 'function') release(); };
        },
    };
}

/** The open sheet's charts, and its reload after the assistant changes it. Jini holds that reload while edits are unsaved. */
function editorAdditions({ connection, scope }: { connection: PieceConnection; scope: PieceScope }) {
    if (scope.route.view !== 'editor') return {};
    const { charts, translate, session } = connection;
    return {
        // Jini passes the open sheet and then what to call when it changed.
        subscribe: z.function({ input: z.tuple([z.unknown(), z.custom<() => void>()], z.unknown()) })
            .implement((_target, changed) => watchChatWrites({ session, changes: sheetWrites, refresh: changed })),
        mountChart: charts && translate ? sheetCharts({ source: charts, signal: scope.signal, translate }) : undefined,
    };
}

/** Jini's list has no refresh call. Its search box reloads the rows and keeps the search, the filter and a name being typed. */
function reloadList({ root }: { root: HTMLElement }) {
    const search = root.querySelector('.jini-office-search input');
    const view = root.ownerDocument.defaultView;
    if (search && view) search.dispatchEvent(new view.Event('input'));
}

/** Text for the chat box. The person finishes the question and sends it. */
export function askPrompt({ translate, id, title, selection }: {
    translate: OfficeTranslation; id: string; title: string; selection?: { sheet?: string; range?: string };
}) {
    const { sheet, range } = selection ?? {};
    const template = translate.current(sheet && range
        ? 'In the spreadsheet "{title}" (ID {id}), sheet "{sheet}", cells {range}: '
        : 'In the spreadsheet "{title}" (ID {id}): ');
    const values: Record<string, string> = { id, title, sheet: sheet ?? '', range: range ?? '' };
    return template.replace(/\{(id|title|sheet|range)\}/gu, (_match, key: string) => values[key]!);
}

export function spreadsheetBindings(connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal' | 'onAsk' | 'translate'> & { root: HTMLElement; ref?: string }) {
    const captures = new WeakMap<SheetPatch, () => SheetPatch>();
    let title = '';
    const { onAsk, translate, ref: id } = connection;
    const open = async ({ ref }: SheetTarget) => {
        const snapshot = await readOfficePiece({ ...connection, name: 'sheet.get', input: { id: ref } });
        title = openedSheet.safeParse(snapshot).data?.title ?? title;
        return snapshot;
    };
    const ask = onAsk && translate && id
        ? (selection?: { sheet?: string; range?: string }) => onAsk({ text: askPrompt({ translate, id, title, selection }) }) : undefined;
    const commands = { accept: 'om_sheet_accept', undo: 'om_sheet_undo', write_cells: 'om_sheet_write_cells', export: 'om_sheet_export' } as const;
    const run = ({ name, input, signal = connection.signal }: { name: keyof typeof commands; input: unknown; signal?: AbortSignal }) =>
        runOfficeTool({ ...connection, signal, name: commands[name], input: JSON.parse(JSON.stringify(input)) });
    const saving = { ...connection, signal: lastingSignal(connection) };
    const save = createSheetSave(saving);
    const write = (command: { name: keyof typeof commands; input: unknown }) => run({ ...command, signal: saving.signal });
    const reopen = ({ ref }: SheetTarget) => readOfficePiece({ ...saving, name: 'sheet.get', input: { id: ref } });
    return {
        actions: listActions(connection),
        async loadGrid() {
            await import('@jini-ai/office/spreadsheets/univer.css');
            const { mountSheetGrid } = await import('@jini-ai/office/spreadsheets/univer');
            const mount: MountGrid = options => rememberCaptures({ grid: mountSheetGrid(options), captures });
            return mount;
        },
        bindings: {
            open,
            ask,
            async patch({ ref, revision, patch }: SheetWrite) {
                const target = { id: ref, revision };
                if (patch.op === 'undo' || patch.op === 'accept') {
                    await write({ name: patch.op, input: target });
                    return reopen({ ref });
                }
                if (patch.op === 'sheet.grid' || patch.op === 'sheet.capture') return save({ ...target, patch, whole: captures.get(patch) });
                await write({ name: 'write_cells', input: { ...target, patch } });
                return reopen({ ref });
            },
            async download({ ref, revision, format, sheet }: SheetDownload) {
                const file = await run({ name: 'export', input: { id: ref, revision, format, sheet } });
                downloadOfficeFile({ file, root: connection.root });
            },
        },
    };
}

/** The file commands provided to the shared office list. */
function listActions(connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal'>) {
    const run = ({ name, row, title }: { name: 'om_sheet_rename' | 'om_sheet_duplicate' | 'om_sheet_trash' | 'om_sheet_restore'; row: unknown; title?: string }) =>
        runOfficeTool({ ...connection, name, input: { ...listRow.parse(row), title } });
    // Jini's list passes the row, a new name when renaming, and then its own signal.
    const rowOnly = z.function({ input: z.tuple([z.unknown()], z.unknown()) });
    return {
        create: z.function({ input: z.tuple([z.string()], z.unknown()) })
            .implementAsync(async title => runOfficeTool({ ...connection, name: 'om_sheet_create', input: { title } })),
        rename: z.function({ input: z.tuple([z.unknown(), z.string()], z.unknown()) })
            .implementAsync(async (row, title) => run({ name: 'om_sheet_rename', row, title })),
        duplicate: rowOnly.implementAsync(async row => run({ name: 'om_sheet_duplicate', row })),
        trash: rowOnly.implementAsync(async row => run({ name: 'om_sheet_trash', row })),
        restore: rowOnly.implementAsync(async row => run({ name: 'om_sheet_restore', row })),
    };
}

/** Keep the compact full capture Jini took at the same instant as its delta. */
function rememberCaptures({ grid, captures }: { grid: ReturnType<MountGrid>; captures: WeakMap<SheetPatch, () => SheetPatch> }): ReturnType<MountGrid> {
    const captureChange = grid.captureChange;
    if (!captureChange) return grid;
    return { ...grid, captureChange(incremental: boolean) {
        const change = captureChange(incremental);
        if (change.whole) captures.set(change.patch, change.whole);
        return change;
    } };
}

/** The page's own buttons move to the tab row; its header is hidden by office.css. Ask AI is in the menu: as an icon it
 * looked like a second copy of the assistant button. */
const sheetButtons = [
    savedUndoButton,
    { id: 'ask', icon: 'sparkles', selector: '[data-action="ask"]', group: 'menu' },
    { id: 'pick', icon: 'folder', selector: '[data-action="pick"]', group: 'icons' },
    { id: 'xlsx', icon: 'download', selector: '[data-action="xlsx"]', group: 'menu' },
    { id: 'csv', icon: 'download', selector: '[data-action="csv"]', group: 'menu' },
] as const;

function editorRelease({ scope, connection, release }: {
    scope: PieceScope; connection: PieceConnection; release: Awaited<ReturnType<PieceAdapter['mount']>>;
}) {
    const publish = connection.onHeader;
    if (!publish) return release;
    const { root, signal } = scope;
    const unmirror = mirrorPageButtons({ root, signal, publish, buttons: sheetButtons,
        title: () => root.querySelector('[data-title]')?.textContent ?? '' });
    return () => {
        unmirror();
        if (typeof release === 'function') release();
    };
}

/** Above the spreadsheet list: open a sheet file from the Library. */
async function importControls({ scope, connection }: { scope: PieceScope; connection: PieceConnection }) {
    const { root, signal, t } = scope;
    const toolbar = root.ownerDocument.createElement('div');
    toolbar.className = 'om-office__controls';
    const library = await officeLibraryPicker({ root, label: t('Spreadsheet from Library'), connection, kind: 'sheet' });
    const status = root.ownerDocument.createElement('p');
    status.setAttribute('role', 'status');
    let opening = false;
    const open = ({ name, input }: { name: 'om_sheet_import'; input: unknown }) => {
        if (opening || signal.aborted) return;
        opening = true;
        status.textContent = '';
        void runOfficeTool({ ...connection, signal, name, input }).then(value => {
            if (!signal.aborted) openOfficeRecord({ piece: 'spreadsheet', ref: record.parse(value).id });
        }).catch((error: unknown) => {
            opening = false;
            if (!signal.aborted) status.textContent = error instanceof Error ? error.message : String(error);
        });
    };
    const importing = officeImport({ root, source: library, label: t('Open from Library'), run: () =>
        open({ name: 'om_sheet_import', input: { reference: library.select.value } }) });
    toolbar.append(...importing, status);
    return toolbar;
}
