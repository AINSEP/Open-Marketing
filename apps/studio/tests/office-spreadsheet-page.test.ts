import { expect, it } from 'vitest';
import { changedCells } from '../src/pages/office/model/office-spreadsheets.js';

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
