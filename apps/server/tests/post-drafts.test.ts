import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import type { CallContext, UnitOfWork } from '@open-marketing/contracts';
import { bindPostDrafts } from '../src/composition/post-drafts.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' } } as CallContext;

function fixture() {
    const native = new Database(':memory:');
    native.exec(readFileSync(new URL('../migrations/0016_post_drafts.sql', import.meta.url), 'utf8'));
    const session = { async query<Row>({ text, values = [] }: { text: string; values?: unknown[] }) {
        const statement = native.prepare(text);
        const parameters = Object.fromEntries(values.map((value, index) => [String(index + 1), value]));
        if (statement.reader) { const rows = statement.all(parameters) as Row[]; return { rows, rowCount: rows.length }; }
        return { rows: [] as Row[], rowCount: statement.run(parameters).changes };
    } };
    const unit = { transaction: ({ work }: { work(input: { session: typeof session }): unknown }) => work({ session }) } as unknown as UnitOfWork;
    return bindPostDrafts({ unit, clock: { now: () => 1000 } });
}

it('saves a draft without a publisher and refuses an older copy', async () => {
    const drafts = fixture();
    const saved = await drafts.save({ context, operationId: 'draft-one', request: { text: 'First caption' } });
    expect(saved).toMatchObject({ ok: true, value: { draftId: 'draft-one', revision: 1, text: 'First caption' } });
    const updated = await drafts.save({ context, operationId: 'unused', request: { draftId: 'draft-one', revision: 1, text: 'Second caption' } });
    expect(updated).toMatchObject({ ok: true, value: { revision: 2, text: 'Second caption' } });
    const stale = await drafts.save({ context, operationId: 'unused', request: { draftId: 'draft-one', revision: 1, text: 'Old caption' } });
    expect(stale).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await drafts.list({ context })).toMatchObject({ ok: true, value: { items: [{ text: 'Second caption' }], cursor: null } });
});

it('deletes only the reviewed revision', async () => {
    const drafts = fixture();
    await drafts.save({ context, operationId: 'draft-one', request: { text: 'Caption' } });
    expect(await drafts.remove({ context, key: { draftId: 'draft-one', revision: 2 } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await drafts.remove({ context, key: { draftId: 'draft-one', revision: 1 } })).toMatchObject({ ok: true, value: { deleted: true } });
    expect(await drafts.list({ context })).toMatchObject({ ok: true, value: { items: [] } });
});
