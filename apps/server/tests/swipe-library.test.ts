import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { type CallContext, type Outcome, type ToolCall } from '@open-marketing/contracts';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { createMemoryConfirmationExchange, createMemorySafetyRepo } from '@open-marketing/safety';
import { swipeEntryLimit } from '@open-marketing/workspaces';
import { bindSwipeLibrary } from '../src/composition/swipe-library.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { buildOmToolDefinitions, createOmTools } from '../src/om-tools.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
const agent: CallContext = { ...owner, runId: 'run', principal: { kind: 'agent', runId: 'run', agentInstanceId: 'fixture-agent' } };
const approver = { kind: 'local_token' as const, ownerId: 'owner', deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
const sourceLink = 'https://example.invalid/idea';
const input = { title: 'Short heading', sourceLink, note: 'Try a shorter heading above the form.', tags: ['Forms'] };

function fixture({ bytes }: { bytes?: Buffer } = {}) {
    const native = new Database(bytes ?? ':memory:');
    if (!bytes) native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    const clock = { now: () => 1000 };
    let sequence = 0;
    const ids = { next: () => 'swipe-fixture-' + ++sequence };
    const observer = { observe() {} };
    const { unit } = bindServerDatabase({ native, context: owner, observer });
    const swipeLibrary = bindSwipeLibrary({ db: native, unit, observer });
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const services = { campaigns: createMemoryCampaignRepo({}), safety: createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' }),
        confirmations, swipeLibrary };
    const tools = createOmTools({ clock, observer, confirmations, authorize: () => ({ ok: true, value: undefined }),
        definitions: selection => buildOmToolDefinitions({ ...selection, services }) });
    return { native, swipeLibrary, tools, call: ({ context = agent, ...call }: ToolCall & { context?: CallContext }) => tools.dispatch({ context, call }),
        async close() { await tools.dispose({}); native.close(); } };
}

function value<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.code);
    return result.value;
}

it('saves only the supplied fields and searches its workspace after the store restarts', async () => {
    const f = fixture();
    let saved: Buffer;
    try {
        expect(await f.call({ name: 'om_swipe_add', input, operationId: 'entry' })).toMatchObject({
            value: { status: 'completed', output: { id: 'entry', ...input } },
        });
        saved = f.native.serialize();
    } finally { await f.close(); }
    const reopened = fixture({ bytes: saved });
    try {
        expect(await reopened.call({ name: 'om_swipe_search', input: { query: 'SHORTER', tag: 'forms' }, operationId: 'search' })).toMatchObject({
            value: { status: 'completed', output: { items: [{ id: 'entry', ...input }] } },
        });
        const other = { ...agent, scope: { ...agent.scope, workspaceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } };
        expect(await reopened.call({ name: 'om_swipe_search', input: {}, operationId: 'search', context: other })).toMatchObject({
            value: { status: 'completed', output: { items: [] } },
        });
        expect(await reopened.call({ name: 'om_swipe_remove', input: { id: 'entry' }, operationId: 'foreign-delete', context: other }))
            .toMatchObject({ ok: false, error: { code: 'unavailable' } });
    } finally { await reopened.close(); }
});

it('waits for an exact owner card before removing an entry', async () => {
    const f = fixture();
    try {
        value({ result: await f.call({ name: 'om_swipe_add', input, operationId: 'entry' }) });
        const operationId = 'remove-entry';
        const call = { name: 'om_swipe_remove', input: { id: 'entry' }, operationId };
        expect(await f.call(call)).toMatchObject({ value: { status: 'pending' } });
        const card = value({ result: await f.tools.card({ context: owner, operationId }) })!;
        expect(card).toMatchObject({ arguments: { tool: call.name, input: call.input }, allowedChoices: ['allow', 'cancel'],
            reviewTitle: 'Remove', reviewFacts: [{ label: 'Name', value: input.title }, { label: 'Source', value: 'example.invalid' }] });
        expect(await f.swipeLibrary.get({ context: owner, id: 'entry' })).toMatchObject({ ok: true });
        value({ result: await f.tools.answer({ context: owner, approver, response: {
            cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        } }) });
        await expect.poll(() => f.tools.operation({ context: owner, operationId })).toMatchObject({
            value: { status: 'completed', output: { id: 'entry', deleted: true } },
        });
        expect(await f.swipeLibrary.search({ context: owner, value: {} })).toEqual({ ok: true, value: { items: [] } });
    } finally { await f.close(); }
});

it('serializes adds at the entry limit and rejects oversized snapshots', async () => {
    const f = fixture();
    try {
        const add = ({ operationId, note = 'Note' }: { operationId: string; note?: string }) =>
            f.swipeLibrary.add({ context: agent, operationId, value: { ...input, note } });
        const results = await Promise.all(Array.from({ length: swipeEntryLimit + 1 }, (_, index) => add({ operationId: 'entry-' + index })));
        expect(results.filter(result => result.ok)).toHaveLength(swipeEntryLimit);
        expect(results.filter(result => !result.ok)).toEqual([
            { ok: false, error: { code: 'limit_exceeded', message: expect.any(String), retryable: false } },
        ]);
        expect(await f.call({ name: 'om_swipe_add', operationId: 'overflow', input }))
            .toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
        expect(await f.tools.operation({ context: owner, operationId: 'overflow' }))
            .toMatchObject({ value: { status: 'failed', error: { code: 'limit_exceeded' } } });
        expect(await add({ operationId: 'entry-0' })).toMatchObject({ ok: true });
        expect(await add({ operationId: 'entry-0', note: 'Changed' })).toMatchObject({ ok: false, error: { code: 'conflict' } });
        expect(await f.call({ name: 'om_swipe_add', input: { ...input, sourceLink: 'not a link' }, operationId: 'bad' }))
            .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        const second = { ...agent, scope: { ...owner.scope, workspaceId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' } };
        const note = 'ø'.repeat(1000);
        expect(await f.swipeLibrary.add({ context: second, operationId: 'large-one', value: { ...input, note } })).toMatchObject({ ok: true });
        expect(await f.swipeLibrary.add({ context: second, operationId: 'large-two', value: { ...input, note } }))
            .toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
        expect(value({ result: await f.swipeLibrary.search({ context: second, value: {} }) }).items).toHaveLength(1);
    } finally { await f.close(); }
});

it('keeps a replacement with the same ID when an older removal is approved', async () => {
    const f = fixture();
    try {
        const id = 'reused';
        const add = { context: agent, operationId: id, value: input };
        value({ result: await f.swipeLibrary.add(add) });
        const operationId = 'old-review';
        value({ result: await f.call({ name: 'om_swipe_remove', input: { id }, operationId }) });
        const card = value({ result: await f.tools.card({ context: owner, operationId }) })!;
        const entryDigest = (card.arguments as Record<string, unknown>).entryDigest;
        value({ result: await f.swipeLibrary.remove({ context: owner, id, entryDigest }) });
        const replacement = { ...input, note: 'Updated note' };
        value({ result: await f.swipeLibrary.add({ ...add, value: replacement }) });
        value({ result: await f.tools.answer({ context: owner, approver, response: {
            cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
        } }) });
        await expect.poll(() => f.tools.operation({ context: owner, operationId })).toMatchObject({
            value: { status: 'failed', error: { code: 'conflict' } },
        });
        expect(await f.swipeLibrary.get({ context: owner, id })).toMatchObject({ ok: true, value: replacement });
    } finally { await f.close(); }
});
