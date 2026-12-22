import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import type { CallContext, UnitOfWork } from '@open-marketing/contracts';
import { draftLink, draftProblem } from '../src/composition/organic-schedules.js';
import { insertSchedule, settleSchedule } from '../src/composition/organic-schedule-store.js';
import { bindPostDrafts, linkDraft, unlinkDraft } from '../src/composition/post-drafts.js';
import { fitsToolOutput } from '../src/om-tool-schema.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' } } as CallContext;

function fixture() {
    const native = new Database(':memory:');
    for (const migration of ['0010_organic_schedules', '0016_post_drafts'])
        native.exec(readFileSync(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8'));
    const session = { async query<Row>({ text, values = [] }: { text: string; values?: unknown[] }) {
        const statement = native.prepare(text);
        const parameters = Object.fromEntries(values.map((value, index) => [String(index + 1), value]));
        if (statement.reader) { const rows = statement.all(parameters) as Row[]; return { rows, rowCount: rows.length }; }
        return { rows: [] as Row[], rowCount: statement.run(parameters).changes };
    } };
    const unit = { transaction: ({ work }: { work(input: { session: typeof session }): unknown }) => work({ session }) } as unknown as UnitOfWork;
    let now = 1000;
    return { ...bindPostDrafts({ unit, clock: { now: () => now++ } }), session, unit };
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

it('pages through long drafts newest first without passing the tool output limit', async () => {
    const drafts = fixture();
    for (let index = 0; index < 10; index += 1)
        await drafts.save({ context, operationId: 'draft-' + index, request: { text: String(index).repeat(10_000) } });
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
        const page = await drafts.list({ context, ...(cursor ? { cursor } : {}) });
        if (!page.ok) throw new Error(page.error.message);
        expect(fitsToolOutput({ value: page.value })).toBe(true);
        for (const item of page.value.items) seen.push(item.draftId);
        cursor = page.value.cursor ?? undefined;
    } while (cursor);
    expect(seen).toEqual(Array.from({ length: 10 }, (_, index) => 'draft-' + (9 - index)));
});

it('holds one queued post per draft until that post is cancelled', async () => {
    const drafts = fixture();
    const { session } = drafts;
    await drafts.save({ context, operationId: 'draft-one', request: { text: 'Caption' } });
    const key = { scheduleId: 'schedule-one', revision: 1 };
    const data = { publisher: { tool: 'publish', connectionId: 'connection', accountId: 'account', arguments: { text: 'Caption' } },
        scheduledAt: 5000, timeZone: 'UTC', publisherRevision: 'one', draftId: 'draft-one' };
    await insertSchedule({ context, session, ...key, jobId: 'job', state: 'scheduled', data });
    await linkDraft({ context, session, draftId: 'draft-one', scheduleId: key.scheduleId });
    expect(await draftProblem({ context, session, draftId: 'draft-one' })).toMatchObject({ error: { code: 'conflict' } });
    await settleSchedule({ context, session, key, state: 'cancelled' });
    await unlinkDraft({ context, session, scheduleId: key.scheduleId });
    expect(await drafts.get({ context, draftId: 'draft-one' })).toEqual({ ok: true, value: expect.not.objectContaining({ scheduleId: expect.anything() }) });
    expect(await draftProblem({ context, session, draftId: 'draft-one' })).toBeUndefined();
});

/** A draft whose post got an approval card, with the card's operation reporting `status`. */
async function reviewed({ operation }: { operation: unknown }) {
    const drafts = fixture();
    const { session, unit } = drafts;
    await drafts.save({ context, operationId: 'draft-one', request: { text: 'Caption' } });
    const key = { scheduleId: 'schedule-one', revision: 1 };
    const data = { publisher: { tool: 'publish', connectionId: 'connection', accountId: 'account', arguments: { text: 'Caption' } },
        scheduledAt: 5000, timeZone: 'UTC', publisherRevision: 'one', draftId: 'draft-one' };
    await insertSchedule({ context, session, ...key, jobId: 'job', state: 'scheduled', data });
    await linkDraft({ context, session, draftId: 'draft-one', scheduleId: key.scheduleId });
    await settleSchedule({ context, session, key, state: 'awaiting_approval' });
    const deps = { unit, operation: async () => operation } as unknown as Parameters<typeof draftLink>[0]['deps'];
    const post = await draftLink({ context, deps, draftId: 'draft-one' });
    return draftProblem({ context, session, draftId: 'draft-one', reviewed: post });
}

const answered = ({ value }: { value: object }) => ({ ok: true, value });

it.each([
    ['declined', answered({ value: { status: 'cancelled' } })],
    ['failed', answered({ value: { status: 'failed' } })],
    ['published', answered({ value: { status: 'completed', output: { status: 'published' } } })],
])('frees a draft whose post was %s', async (_name, operation) => {
    expect(await reviewed({ operation })).toBeUndefined();
});

it('holds a draft while its approval card is waiting', async () => {
    expect(await reviewed({ operation: answered({ value: { status: 'pending', cardId: 'card' } }) })).toMatchObject({ error: { message: expect.stringContaining('already queued') } });
});

it.each([
    ['unknown', answered({ value: { status: 'unknown' } })],
    ['unavailable', { ok: false, error: { code: 'unavailable', message: 'gone' } }],
])('says it cannot tell whether the draft was posted when the outcome is %s', async (_name, operation) => {
    expect(await reviewed({ operation })).toMatchObject({ error: { code: 'conflict', message: expect.stringContaining('cannot tell') } });
});
