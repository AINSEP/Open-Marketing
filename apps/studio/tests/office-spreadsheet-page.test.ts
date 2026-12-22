import { expect, it, vi } from 'vitest';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { changedCells, trackCaptures } from '../src/pages/office/model/office-spreadsheets.js';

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
