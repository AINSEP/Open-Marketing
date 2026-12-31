import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it } from 'vitest';
import type { CallContext, SqlSession } from '@open-marketing/contracts';
import { draftLink, draftProblem } from '../src/composition/organic-schedules.js';
import { insertSchedule, settleSchedule } from '../src/composition/organic-schedule-store.js';
import { bindPostDrafts, linkDraft, unlinkDraft } from '../src/composition/post-drafts.js';
import { postDraftDefinitions } from '../src/om-tools/post-drafts.js';
import { fitsToolOutput } from '../src/om-tool-schema.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' } } as CallContext;

function fixture() {
    const native = new Database(':memory:');
    for (const migration of ['0010_organic_schedules', '0016_post_drafts', '0019_saved_copy'])
        native.exec(readFileSync(new URL('../migrations/' + migration + '.sql', import.meta.url), 'utf8'));
    const session: SqlSession = { async query<Row extends Record<string, unknown>>({ text, values = [] }: { text: string; values?: unknown[] }) {
        const statement = native.prepare(text);
        const parameters = Object.fromEntries(values.map((value, index) => [String(index + 1), value]));
        if (statement.reader) { const rows = statement.all(parameters) as Row[]; return { rows, rowCount: rows.length }; }
        return { rows: [] as Row[], rowCount: statement.run(parameters).changes };
    }, transaction: ({ work }) => work({ session }) };
    let now = 1000;
    return { ...bindPostDrafts({ unit: session, clock: { now: () => now++ } }), session };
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
        await drafts.save({ context, operationId: 'draft-' + index, request: { text: '界'.repeat(10_000) } });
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
    const { session } = drafts;
    await drafts.save({ context, operationId: 'draft-one', request: { text: 'Caption' } });
    const key = { scheduleId: 'schedule-one', revision: 1 };
    const data = { publisher: { tool: 'publish', connectionId: 'connection', accountId: 'account', arguments: { text: 'Caption' } },
        scheduledAt: 5000, timeZone: 'UTC', publisherRevision: 'one', draftId: 'draft-one' };
    await insertSchedule({ context, session, ...key, jobId: 'job', state: 'scheduled', data });
    await linkDraft({ context, session, draftId: 'draft-one', scheduleId: key.scheduleId });
    await settleSchedule({ context, session, key, state: 'awaiting_approval' });
    const deps = { unit: session, operation: async () => operation } as unknown as Parameters<typeof draftLink>[0]['deps'];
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

it('updates saved text by ID and pages matching text within its workspace', async () => {
    const drafts = fixture();
    const definitions = postDraftDefinitions({ postDrafts: drafts });
    const save = definitions.find(tool => tool.name === 'om_copy_save')!;
    const list = definitions.find(tool => tool.name === 'om_copy_list')!;
    const write = (input: { id: string; title: string; text: string; channel?: string }) => save.invoke({ context, input });
    const read = (input: { search?: string; limit?: number; cursor?: string } = {}) => list.invoke({ context, input });
    await drafts.save({ context, operationId: 'post-draft', request: { text: 'A saved caption' } });
    await write({ id: 'follow-up', title: 'Follow-up', text: 'Thank you for your order', channel: 'email' });
    await write({ id: 'reminder', title: 'Reminder', text: 'Your order is ready' });
    const updated = await write({ id: 'follow-up', title: 'Welcome', text: 'Thanks for your order' });
    expect(updated).toMatchObject({ ok: true, value: { id: 'follow-up', title: 'Welcome', text: 'Thanks for your order' } });
    const first = await read({ limit: 1, search: 'ORDER' });
    expect(first).toMatchObject({ ok: true, value: { items: [{ id: 'follow-up' }], cursor: expect.any(String) } });
    const { cursor } = (first as { ok: true; value: { cursor: string } }).value;
    expect(await read({ limit: 1, cursor, search: 'ORDER' })).toMatchObject({ ok: true, value: { items: [{ id: 'reminder' }], cursor: null } });
    expect(await read({ search: 'welcome' })).toMatchObject({ ok: true, value: { items: [{ id: 'follow-up' }], cursor: null } });
    const other = { ...context, scope: { ...context.scope, workspaceId: 'other-workspace' } };
    expect(await list.invoke({ context: other, input: {} })).toEqual({ ok: true, value: { items: [], cursor: null } });
    expect(await drafts.list({ context })).toMatchObject({ ok: true, value: { items: [{ draftId: 'post-draft' }], cursor: null } });
});

it('refuses a draft whose ID already belongs to saved text', async () => {
    const drafts = fixture();
    const save = postDraftDefinitions({ postDrafts: drafts }).find(tool => tool.name === 'om_copy_save')!;
    await save.invoke({ context, input: { id: 'shared-id', title: 'Welcome', text: 'Thanks for your order' } });
    expect(await drafts.save({ context, operationId: 'shared-id', request: { text: 'Caption' } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await drafts.list({ context })).toMatchObject({ ok: true, value: { items: [] } });
});

it('keeps the reviewed caption and local image together without a publishing destination', async () => {
    const drafts = fixture();
    const request = { text: 'Reviewed caption', mediaAssetIds: ['saved-image'] };
    expect(await drafts.save({ context, operationId: 'image-draft', request })).toMatchObject({ ok: true });
    expect(await drafts.list({ context })).toMatchObject({ value: { items: [
        { draftId: 'image-draft', text: 'Reviewed caption', mediaAssetIds: ['saved-image'] },
    ] } });
});

it('names the exact saved caption on the removal card and refuses review after removal', async () => {
    const definitions = postDraftDefinitions({ postDrafts: fixture() });
    const save = definitions.find(item => item.name === 'om_posts_draft_save')!;
    const remove = definitions.find(item => item.name === 'om_posts_draft_delete')!;
    const text = 'a'.repeat(81);
    expect(await save.invoke({ context, input: { text } })).toMatchObject({ error: { code: 'invalid_input' } });
    expect(await save.invoke({ context, input: { text }, operationId: 'caption' })).toMatchObject({ value: { revision: 1 } });
    const request = { context, input: { draftId: 'caption', revision: 1 } };
    expect(remove.policy).toBe('destructive');
    expect(await remove.prepareReview?.(request)).toMatchObject({ value: { reviewFacts: expect.arrayContaining([{ label: 'Name', value: text.slice(0, 80) }]) } });
    expect(await remove.invoke(request)).toMatchObject({ ok: true });
    expect(await remove.prepareReview?.(request)).toMatchObject({ ok: false });
});
