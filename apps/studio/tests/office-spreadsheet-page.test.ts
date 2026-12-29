/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import { boundedJsonSchema } from '@open-marketing/contracts';
import type { SheetGridPatch } from '@jini-ai/office/spreadsheets';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { askPrompt, sheetWrites, spreadsheetBindings } from '../src/pages/office/model/office-spreadsheets.js';
import { sheetCharts } from '../src/pages/office/model/office-sheet-charts.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

type SavePart = { id: string; revision: number; saveId: string; index: number; last: boolean; text: string };

function sheetSaveFixture({ interruptFinal = false }: { interruptFinal?: boolean } = {}) {
    const cells = Array.from({ length: 4_000 }, (_, row) => ({ row, column: 0, value: `Original ${row}` }));
    const snapshot = { ref: 'sheet-1', revision: 7, title: 'Table', workbook: { format: 'csv', worksheets: [{ name: 'Table', cells }] } };
    const parts: SavePart[] = [];
    const signal = new AbortController();
    let readRevision = snapshot.revision;
    const officeCommand: NonNullable<StudioApiPort['officeCommand']> = async ({ name, input, signal }) => {
        if (name === 'sheet.get') return { ok: true, value: { kind: 'value', value: { ...snapshot, revision: readRevision } } };
        expect(name).toBe('sheet.patch_part');
        expect(signal?.aborted).toBe(false);
        const part = boundedJsonSchema.parse(input) as SavePart;
        parts.push(part);
        if (part.last && interruptFinal) {
            interruptFinal = false;
            return { ok: false, error: { code: 'unavailable', message: 'The save response was interrupted.', retryable: true } };
        }
        return { ok: true, value: { kind: 'value', value: part.last ? { ...snapshot, revision: part.revision + 1 } : null } };
    };
    const run: NonNullable<StudioApiPort['toolOperations']>['run'] = async ({ input, schema }) => {
        boundedJsonSchema.parse(input);
        // A second writer can commit before a separate read returns the workbook.
        readRevision = 9;
        return { ok: true, value: schema.parse({ revision: 8 }) };
    };
    const api = { officeCommand, toolOperations: { run } } as StudioApiPort;
    const { runtime } = testRuntime();
    const { bindings } = spreadsheetBindings({ api, runtime, signal: signal.signal, root: document.createElement('div') });
    return { bindings, snapshot, parts, leave: () => signal.abort() };
}

function gridPatch({ cells }: Pick<SheetGridPatch['tabs'][number], 'cells'>): SheetGridPatch {
    return { op: 'sheet.grid', spans: [], tabs: [{ sheet: 'Table', cells, axes: [] }] };
}

it('sends only the edited cell from a large imported workbook and uses the saved revision', async () => {
    const { bindings, snapshot, parts } = sheetSaveFixture();
    await bindings.open(snapshot);
    const patch = gridPatch({ cells: [{ row: 3_999, column: 0, value: '{"v":"Edited"}' }] });
    await expect(bindings.patch({ ...snapshot, patch })).resolves.toMatchObject({ revision: 8 });
    expect(parts).toEqual([expect.objectContaining({ id: snapshot.ref, revision: 7, index: 0, last: true, text: JSON.stringify(patch) })]);
});

it('sends an oversized formatted paste in order even when leaving during the save', async () => {
    const { bindings, snapshot, parts, leave } = sheetSaveFixture();
    const patch = gridPatch({ cells: snapshot.workbook.worksheets[0]!.cells.map(({ row, column }) => ({
        row, column, value: JSON.stringify({ v: `Pasted ${row} 🟢` }), style: '{"bl":1}',
    })) });
    expect(boundedJsonSchema.safeParse({ id: snapshot.ref, revision: 7, patch }).success).toBe(false);
    const saved = bindings.patch({ ...snapshot, patch });
    leave();
    await expect(saved).resolves.toMatchObject({ revision: 8 });
    expect(parts.length).toBeGreaterThan(1);
    expect(parts.map(({ index }) => index)).toEqual(parts.map((_, index) => index));
    expect(parts.map(({ last }) => last)).toEqual(parts.map((_, index) => index === parts.length - 1));
    expect(new Set(parts.map(({ revision, saveId }) => `${revision}:${saveId}`)).size).toBe(1);
    expect(JSON.parse(parts.map(({ text }) => text).join(''))).toEqual(patch);
});

it('sends the original value and clears a reverted formula in the next revision even after an interrupted reply', async () => {
    const { bindings, snapshot, parts } = sheetSaveFixture({ interruptFinal: true });
    const patch = gridPatch({ cells: [{ row: 3_999, column: 0, value: '{"v":"$999.50"}' },
        { row: 3_999, column: 1, value: '{"f":"=A4000*0.05","v":49.975}' }] });
    await expect(bindings.patch({ ...snapshot, patch })).rejects.toThrow('interrupted');
    await expect(bindings.patch({ ...snapshot, patch })).resolves.toMatchObject({ revision: 8 });
    expect(parts[1]).toEqual(parts[0]);
    const revertValue = { row: 3_999, column: 0, value: '{"v":"Original 3999"}' };
    const revert = gridPatch({ cells: [revertValue] });
    await bindings.patch({ ...snapshot, revision: 8, patch: revert });
    expect(parts[2]).toMatchObject({ revision: 8, text: JSON.stringify(revert) });
    const clear = gridPatch({ cells: [{ row: 3_999, column: 1, value: null }] });
    await bindings.patch({ ...snapshot, revision: 9, patch: clear });
    expect(parts[3]).toMatchObject({ revision: 9, text: JSON.stringify(clear) });
});

it('saves a full capture after the grid is disposed on leave', async () => {
    const { bindings, snapshot, parts, leave } = sheetSaveFixture();
    let open = true;
    const grid = {
        capture: () => {
            expect(open).toBe(true);
            const cells = snapshot.workbook.worksheets[0]!.cells.map(({ value }) => ({ 0: { v: value, s: 'bold' } }));
            return JSON.stringify({ sheetOrder: ['sheet-0'], sheets: { 'sheet-0': { name: 'Table', cellData: { ...cells } } }, styles: { bold: { bl: 1 } } });
        },
        dispose: () => { open = false; },
    };
    const patch = { op: 'sheet.capture' as const, grid: grid.capture() };
    grid.dispose();
    leave();
    await expect(bindings.patch({ ...snapshot, patch })).resolves.toMatchObject({ revision: 8 });
    expect(parts.length).toBeGreaterThan(1);
    expect(JSON.parse(parts.map(({ text }) => text).join(''))).toEqual(patch);
});

it('binds the Studio spreadsheet route to the workbook piece in the Office manifest', () => {
    const path = '/spreadsheets';
    expect(officePieceRoute({ piece: 'spreadsheet', hash: '#' + path + '/campaign-spend' })).toEqual({
        piece: path.slice(1), view: 'editor', params: { ref: 'campaign-spend' },
    });
});

it('reloads after assistant calls that change a spreadsheet, not after ones that only read', () => {
    for (const name of ['om_sheet_write_cells', 'mcp__om__om_sheet_create', 'om_sheet_accept', 'om_sheet_trash', 'om_sheet_add_chart']) {
        expect(sheetWrites.test(name), name).toBe(true);
    }
    for (const name of ['om_sheet_list', 'om_sheet_read_range', 'om_sheet_inspect', 'om_sheet_query', 'om_sheet_export', 'om_doc_edit']) {
        expect(sheetWrites.test(name), name).toBe(false);
    }
});

it('writes the open spreadsheet and selection into the chat box text', () => {
    const translate: Parameters<typeof askPrompt>[0]['translate'] = { current: key => key };
    expect(askPrompt({ translate, id: 'sheet-1', title: 'Spend {range}', selection: { sheet: 'May', range: 'A1:B4' } }))
        .toBe('In the spreadsheet "Spend {range}" (ID sheet-1), sheet "May", cells A1:B4: ');
    expect(askPrompt({ translate, id: 'sheet-1', title: 'Spend' })).toBe('In the spreadsheet "Spend" (ID sheet-1): ');
});

type ChartSource = Parameters<typeof sheetCharts>[0]['source'];
const numbers = 'May: 4 · June: 6';

/** One chart card as Jini's preview passes it, with the given plugin inventory behind it. */
function sheetChart({ readInventory }: { readInventory: () => Promise<unknown> }) {
    const source = { host: { readInventory } as unknown as ChartSource['host'], siteProvider: 'plugin.echarts' };
    const mount = sheetCharts({ source, signal: new AbortController().signal, translate: { current: key => key } });
    const container = document.createElement('figure');
    const chart = { container, rows: [{ name: 'May', value: 4 }, { name: 'June', value: 6 }], style: 'bar' };
    return { mount, chart, container };
}
const settled = () => new Promise(resolve => { setTimeout(resolve, 0); });
const noPlugins = { ok: true, value: { providers: [] } };

it('lists the numbers at once while the chart plugins never arrive, and reads them only for a chart', () => {
    const readInventory = vi.fn(() => new Promise(() => {}));
    const { mount, chart, container } = sheetChart({ readInventory });
    expect(readInventory).not.toHaveBeenCalled();
    mount(chart);
    mount({ ...chart, container: document.createElement('figure') });
    expect(container.textContent).toBe(numbers);
    expect(readInventory).toHaveBeenCalledTimes(1);
});

it('draws nothing for a chart removed before the plugins arrive', async () => {
    const { mount, chart, container } = sheetChart({ readInventory: async () => noPlugins });
    mount(chart)();
    await settled();
    expect(container.querySelector('.jini-chart-host')).toBeNull();
});

it('shows a table of the numbers when no chart plugin is on', async () => {
    const { mount, chart, container } = sheetChart({ readInventory: async () => noPlugins });
    mount(chart);
    await settled();
    expect(container.querySelector('.jini-chart-host table')?.textContent).toContain('June');
    expect(container.textContent).not.toContain(numbers);
});

it('leaves the numbers as text when chart plugins cannot be read', async () => {
    const { mount, chart, container } = sheetChart({ readInventory: async () => { throw new Error('offline'); } });
    mount(chart);
    await settled();
    expect(container.textContent).toBe(numbers);
});
