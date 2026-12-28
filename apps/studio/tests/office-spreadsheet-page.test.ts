/** @vitest-environment jsdom */
import { expect, it, vi } from 'vitest';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { askPrompt, changedCells, sheetWrites, trackCaptures } from '../src/pages/office/model/office-spreadsheets.js';
import { sheetCharts } from '../src/pages/office/model/office-sheet-charts.js';

it('sends only changed cells in a large workbook and restores values when a cell is reverted in Univer', () => {
    const sheet = 'Sheet1';
    const document = { format: 'csv' as const, worksheets: [{
        name: sheet, rows: 25001, columns: 3,
        cells: [{ row: 25000, column: 1, value: '$1,245.50' }],
    }] };
    const saved = [{ sheet, row: 25000, column: 1, value: '$999.50' }, { sheet, row: 25000, column: 2, formula: '=B25001*0.05', value: 49.975 }];
    expect(changedCells({ document, saved, current: [saved[1]!] })).toEqual([{ sheet, row: 25000, column: 1, value: '$1,245.50' }]);
    expect(changedCells({ document, saved, current: [] })).toEqual([{ sheet, row: 25000, column: 1, value: '$1,245.50' },
        { sheet, row: 25000, column: 2, value: null }]);
});

it('reads the changed cells before it closes a grid that Jini captured and disposed on leave', async () => {
    const edit = { sheet: 'Spend', row: 1, column: 1, value: 40 };
    let open = true;
    const dispose = vi.fn(() => { open = false; });
    const original: Parameters<typeof trackCaptures>[0]['grid'] = {
        selection: () => ({ sheet: 'Spend', range: undefined }), reveal: () => undefined, setLocale: () => undefined, choose: () => undefined, setDark: () => undefined,
        activeSheet: () => 'Spend', editing: () => false, finishEditing: async () => undefined, dispose,
        capture: () => '{}',
        run: async () => undefined, exportWarnings: () => [], csv: () => new Uint8Array(), xlsxStylesOmitted: false,
        edits: async () => {
            await Promise.resolve();
            if (!open) throw new Error('The grid is closed.');
            return [edit];
        },
    };
    const { grid, native } = trackCaptures({ grid: original, document: { format: 'csv', worksheets: [] } });
    expect(grid.capture()).toBe('{}');
    grid.dispose({});
    expect(dispose).not.toHaveBeenCalled();
    await expect(native.captured).resolves.toEqual([edit]);
    await vi.waitFor(() => expect(dispose).toHaveBeenCalledTimes(1));
    grid.dispose({});
    expect(dispose).toHaveBeenCalledTimes(2);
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
