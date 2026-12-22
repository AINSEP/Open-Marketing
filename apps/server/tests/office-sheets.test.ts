import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { boundedJsonSchema, type CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindOfficeSheets, officeSheetTools, sheetRangePage } from '../src/composition/office-sheets.js';

const context = ({ workspaceId }: { workspaceId: string }): CallContext => ({
    scope: { ownerId: 'office-owner', workspaceId },
    principal: { kind: 'owner', ownerId: 'office-owner' },
    correlationId: 'office-correlation', traceId: 'office-trace',
});

describe('Office Spreadsheets', () => {
    it('keeps a campaign workbook and its edits in the authenticated workspace', async () => {
        const native = new Database(':memory:');
        try {
            const owner = context({ workspaceId: 'workspace-a' });
            const database = bindServerDatabase({ native, context: owner, observer: { observe: vi.fn() } });
            const service = bindOfficeSheets(database);
            const own = await service({ context: owner });
            const other = await service({ context: context({ workspaceId: 'workspace-b' }) });
            const ref = 'campaign-spend' as import('@jini-ai/office/spreadsheets').WorkbookRef;
            const created = await own.port.create({ ref, title: 'Campaign spend' });
            const patch = { op: 'sheet.set_range' as const, range: 'A1:B2', values: [['Spend (USD)', 'Tax'], [1200, { formula: '=A2*0.05' }]] };
            const edit = { ref, expectedRevision: created.revision, patch };
            expect(await other.list({})).toEqual({ items: [] });
            await expect(other.port.open({ ref })).rejects.toThrow('The spreadsheet does not exist');
            await expect(other.port.edit(edit)).rejects.toThrow();
            const updated = await own.port.edit(edit);
            expect(updated.revision).toBe(2);
            const result = await own.readRange({ ref, range: 'A1:B2' });
            expect(result.values).toEqual([['Spend (USD)', 'Tax'], [1200, { formula: '=A2*0.05', value: null }]]);
            const csv = await own.port.export({ ref, format: 'csv', expectedRevision: 2 });
            expect(csv).toMatchObject({ name: 'Campaign spend.csv', mimeType: 'text/csv' });
            expect(new TextDecoder().decode(csv.bytes)).toContain('Spend (USD),Tax');
            const xlsx = await own.port.export({ ref, format: 'xlsx', expectedRevision: 2 });
            expect(xlsx).toMatchObject({ name: 'Campaign spend.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const imported = await own.port.importFile({ ref: 'campaign-copy' as typeof ref, file: xlsx });
            expect((await own.readRange({ ref: imported.ref, range: 'A1:B2' })).values).toEqual(result.values);
        } finally {
            native.close();
        }
    });

    it('paginates a large A1 range with exact continuation coordinates', () => {
        expect(sheetRangePage({ range: 'A1:D50000', offset: 0 })).toEqual({ range: 'A1:D64', cells: 256, total: 200000 });
        expect(sheetRangePage({ range: 'A1:D50000', offset: 256 })).toEqual({ range: 'A65:D128', cells: 256, total: 200000 });
        expect(sheetRangePage({ range: 'AA10:ZZ11', offset: 1 })).toEqual({ range: 'AB10:JW10', cells: 256, total: 1352 });
    });
});

it('imports a large UTF-16 tab-separated campaign export through the Library tool', async () => {
    const native = new Database(':memory:');
    try {
        const owner = context({ workspaceId: 'workspace-a' });
        const database = bindServerDatabase({ native, context: owner, observer: { observe: vi.fn() } });
        const sheets = bindOfficeSheets(database);
        const ids = { next: () => 'google-ads-report' };
        const rows = 'Campaign\tCost\tCTR\r\n' + 'Brand Search\t$1,245.50\t12.34%\r\n'.repeat(25_000);
        const library = {
            read: vi.fn(async () => ({ name: 'Google Ads Report.tsv', mimeType: 'text/tab-separated-values', bytes: Buffer.from('\ufeff' + rows, 'utf16le') })),
            save: vi.fn(),
        };
        const tools = officeSheetTools({ sheets, library, ids });
        const call = async ({ name, input }: { name: string; input: unknown }) => {
            const result = await tools.find(tool => tool.name === name)!.invoke({ input, context: owner });
            if (result.ok) expect(boundedJsonSchema.safeParse(result.value).success, name).toBe(true);
            return result;
        };
        expect(await call({ name: 'om_sheet_import', input: { reference: 'LIB:google-ads-upload' } })).toMatchObject({
            ok: true, value: { id: 'google-ads-report', revision: 1 },
        });
        expect(await call({ name: 'om_sheet_list', input: {} })).toMatchObject({ ok: true });
        expect(await call({ name: 'om_sheet_read_range', input: { id: 'google-ads-report', range: 'A25001:C25001' } })).toMatchObject({
            ok: true, value: { values: [['Brand Search', '$1,245.50', '12.34%']] },
        });
    } finally {
        native.close();
    }
});
