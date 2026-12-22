import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { boundedJsonSchema, type CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindOfficeSheets, officeSheetTools, sheetRangePage } from '../src/composition/office-sheets.js';

const owner = ({ workspaceId }: { workspaceId: string }): CallContext => ({
    scope: { ownerId: 'office-owner', workspaceId },
    principal: { kind: 'owner', ownerId: 'office-owner' },
    correlationId: 'office-correlation', traceId: 'office-trace',
});

describe('Office Spreadsheets', () => {
    it('keeps a campaign workbook and its edits in the authenticated workspace', async () => {
        const native = new Database(':memory:');
        try {
            const context = owner({ workspaceId: 'workspace-a' });
            const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
            const service = bindOfficeSheets(database);
            const own = await service({ context });
            const other = await service({ context: owner({ workspaceId: 'workspace-b' }) });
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
        const context = owner({ workspaceId: 'workspace-a' });
        const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
        const sheets = bindOfficeSheets(database);
        const ids = { next: () => 'google-ads-report' };
        const rows = 'Campaign\tCost\tCTR\r\n' + 'Brand Search\t$1,245.50\t12.34%\r\n'.repeat(25_000);
        const library = {
            read: vi.fn(async () => ({ name: 'Google Ads Report.tsv', mimeType: 'text/tab-separated-values', bytes: Buffer.from('\ufeff' + rows, 'utf16le') })),
            save: vi.fn(),
        };
        const tools = officeSheetTools({ sheets, library, ids });
        const call = async ({ name, input }: { name: string; input: unknown }) => {
            const result = await tools.find(tool => tool.name === name)!.invoke({ input, context });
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

it('answers questions about a saved spreadsheet and saves the full result', async () => {
    const native = new Database(':memory:');
    try {
        const context = owner({ workspaceId: 'workspace-a' });
        const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
        const sheets = bindOfficeSheets(database);
        const save = vi.fn(async (_input: { file: import('@jini-ai/office/export').OfficeFile }) => ({ libraryId: 'saved', name: 'Spend.csv', reference: 'LIB:saved', path: '/api/media/saved/content' }));
        const tools = officeSheetTools({ sheets, library: { read: vi.fn(), save }, ids: { next: () => 'spend' } });
        const call = async ({ name, input }: { name: string; input: object }) => {
            const result = await tools.find(tool => tool.name === name)!.invoke({ input: { id: 'spend', ...input }, context });
            if (result.ok) expect(boundedJsonSchema.safeParse(result.value).success, name).toBe(true);
            return result;
        };
        const ref = 'spend' as import('@jini-ai/office/spreadsheets').WorkbookRef;
        const { port } = await sheets({ context });
        const created = await port.create({ ref, title: 'Spend' });
        const note = 'Reviewed with the agency. '.repeat(4);
        const values = Array.from({ length: 1000 }, (_, row) => [row % 2 ? 'Search' : 'Social', 10, note]);
        await port.edit({ ref, expectedRevision: created.revision, patch: { op: 'sheet.set_range', range: 'A1:C1001', values: [['Channel', 'Spend (USD)', 'Note'], ...values] } });
        expect(await call({ name: 'om_sheet_inspect', input: {} })).toMatchObject({ ok: true, value: { rowCount: 1000, columnCount: 3,
            columns: [{ name: 'Channel', type: 'VARCHAR' }, { name: 'Spend (USD)', type: 'DOUBLE' }, { name: 'Note', type: 'VARCHAR' }] } });
        const sql = 'SELECT Channel, SUM("Spend (USD)") AS spend FROM sheet GROUP BY Channel ORDER BY Channel';
        expect(await call({ name: 'om_sheet_query', input: { sql } })).toMatchObject({ ok: true,
            value: { columns: ['Channel', 'spend'], rows: [['Search', 5000], ['Social', 5000]], truncated: false } });
        expect(await call({ name: 'om_sheet_query', input: { sql: 'SELECT * FROM sheet' } })).toMatchObject({ ok: true,
            value: { truncated: true, message: expect.stringContaining('om_sheet_save_result') } });
        expect(await call({ name: 'om_sheet_save_result', input: { sql: 'SELECT * FROM sheet', name: 'Spend.csv' } })).toMatchObject({ ok: true, value: { reference: 'LIB:saved' } });
        const { file } = save.mock.calls[0]![0];
        expect(file.name).toBe('Spend.csv');
        expect(new TextDecoder().decode(file.bytes).trim().split('\n')).toHaveLength(1001);
        expect(await call({ name: 'om_sheet_query', input: { sql: 'DELETE FROM sheet' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    } finally {
        native.close();
    }
});

it('leaves suggested cells out of an export until the owner accepts them', async () => {
    const native = new Database(':memory:');
    try {
        const context = owner({ workspaceId: 'workspace-a' });
        const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
        const sheets = bindOfficeSheets(database);
        const save = vi.fn(async (_input: { file: import('@jini-ai/office/export').OfficeFile }) => ({ libraryId: 'saved', name: 'Budget.csv', reference: 'LIB:saved', path: '/api/media/saved/content' }));
        const tools = officeSheetTools({ sheets, library: { read: vi.fn(), save }, ids: { next: () => 'budget' } });
        const call = ({ name, input }: { name: string; input: object }) => tools.find(tool => tool.name === 'om_sheet_' + name)!.invoke({ input, context });
        const write = ({ revision, value, suggest }: { revision: number; value: number; suggest?: boolean }) =>
            call({ name: 'write_cells', input: { id: 'budget', revision, suggest, patch: { op: 'sheet.set_range', range: 'A1', values: [[value]] } } });
        const exported = async ({ revision }: { revision: number }) => {
            const reply = await call({ name: 'export', input: { id: 'budget', revision, format: 'csv' } });
            return { reply, text: new TextDecoder().decode(save.mock.lastCall![0].file.bytes) };
        };
        await call({ name: 'create', input: { title: 'Budget' } });
        await write({ revision: 1, value: 800 });
        expect(await write({ revision: 2, value: 900, suggest: true })).toMatchObject({ ok: true, value: { revision: 3, pending: 1 } });
        expect(await write({ revision: 3, value: 950 })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        const waiting = await exported({ revision: 3 });
        expect(waiting.reply).toMatchObject({ ok: true, value: { reference: 'LIB:saved', pending: 1 } });
        expect(waiting.text).toContain('800');
        expect(await call({ name: 'accept', input: { id: 'budget', revision: 3 } })).toMatchObject({ ok: true, value: { revision: 4 } });
        expect((await exported({ revision: 4 })).text).toContain('900');
    } finally {
        native.close();
    }
});
