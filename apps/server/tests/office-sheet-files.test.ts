import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindOfficeSheets, officeSheetTools, readOfficeSheet } from '../src/composition/office-sheets.js';

const context: CallContext = {
    scope: { ownerId: 'office-owner', workspaceId: 'workspace-a' },
    principal: { kind: 'owner', ownerId: 'office-owner' },
    correlationId: 'office-correlation', traceId: 'office-trace',
};
const first = '11111111-1111-4111-8111-111111111111';
const second = '22222222-2222-4222-8222-222222222222';

describe('Office spreadsheet files', () => {
    it('dates, renames, copies, trashes and restores a saved spreadsheet', async () => {
        const native = new Database(':memory:');
        try {
            const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
            const sheets = bindOfficeSheets(database, { clock: { now: () => 1_700_000_000_000 } });
            const next = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
            const tools = officeSheetTools({ sheets, library: { read: vi.fn(), save: vi.fn() }, ids: { next } });
            const call = ({ name, input }: { name: string; input: unknown }) => tools.find(tool => tool.name === name)!.invoke({ input, context });
            const list = ({ trash }: { trash: boolean }) => readOfficeSheet({ sheets, command: { id: 'sheet.list', context, value: { trash } } });

            await call({ name: 'om_sheet_create', input: { title: 'Budget' } });
            expect(await list({ trash: false })).toMatchObject({ ok: true, value: { items: [{ id: first, updatedAt: 1_700_000_000_000 }] } });
            expect(await call({ name: 'om_sheet_rename', input: { id: first, revision: 1, title: 'Budget final' } }))
                .toMatchObject({ ok: true, value: { title: 'Budget final', revision: 2 } });
            expect(await call({ name: 'om_sheet_rename', input: { id: first, revision: 1, title: 'Late' } })).toMatchObject({ ok: false });
            expect(await call({ name: 'om_sheet_duplicate', input: { id: first, revision: 2 } }))
                .toMatchObject({ ok: true, value: { id: second, title: 'Budget final copy', revision: 1 } });

            const tooLong = 'x'.repeat(121);
            expect(await call({ name: 'om_sheet_create', input: { title: tooLong } })).toMatchObject({ ok: false });
            expect(await call({ name: 'om_sheet_rename', input: { id: first, revision: 2, title: tooLong } })).toMatchObject({ ok: false });

            const trashed = await call({ name: 'om_sheet_trash', input: { id: first, revision: 2 } });
            expect(trashed).toMatchObject({ ok: true, value: { id: first, trashed: true } });
            expect(await list({ trash: false })).toMatchObject({ ok: true, value: { items: [{ id: second }] } });
            expect(await list({ trash: true })).toMatchObject({ ok: true, value: { items: [{ id: first }] } });
            const { revision } = (trashed as unknown as { value: { revision: number } }).value;
            expect(await call({ name: 'om_sheet_restore', input: { id: first, revision } }))
                .toMatchObject({ ok: true, value: { id: first, trashed: false } });
        } finally {
            native.close();
        }
    });
});

it('cuts a long name so its copy still fits the spreadsheet name limit', async () => {
    const native = new Database(':memory:');
    try {
        const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
        const sheets = bindOfficeSheets(database, { clock: { now: () => 1_700_000_000_000 } });
        const next = vi.fn().mockReturnValueOnce(first).mockReturnValueOnce(second);
        const tools = officeSheetTools({ sheets, library: { read: vi.fn(), save: vi.fn() }, ids: { next } });
        const call = ({ name, input }: { name: string; input: unknown }) => tools.find(tool => tool.name === name)!.invoke({ input, context });
        await call({ name: 'om_sheet_create', input: { title: 'x'.repeat(120) } });
        expect(await call({ name: 'om_sheet_duplicate', input: { id: first, revision: 1 } }))
            .toMatchObject({ ok: true, value: { id: second, title: 'x'.repeat(115) + ' copy' } });
    } finally {
        native.close();
    }
});
