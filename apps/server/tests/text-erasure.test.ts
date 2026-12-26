/** Sixty days after an erasure the person's details also leave stored text: real SQLite and migrations, a hand-set clock. */
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { migrationManifest } from '../src/composition/migrations.js';
import { createNameScrubber, digestNames } from '../src/composition/person-digests.js';
import { createPersonMatcher } from '../src/composition/person-matcher.js';
import { bindTextErasure, textErasureDelayMs } from '../src/composition/text-erasure.js';
import { conversationScope } from '../src/conversation-disposition.js';
import { describeErasure } from '../src/om-tools/erasure-status.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'erasure', traceId: 'erasure-trace' };
const requestId = 'request';
const start = 1_792_000_000_000;
/** Readable stand-ins for the keyed digests. */
const nameDigest = ({ name }: { name: string }) => 'name:' + name;
const addressDigest = ({ kind, value }: { kind: string; value: string }) =>
    kind === 'email' ? value.toLowerCase() : value.replace(/[\s().-]/g, '');
const identity = { nameDigest, addressDigest, contactsRepo: { retainedDigests: async () => ({ ok: true, value: [
    { kind: 'email', identifierDigest: 'mark.hale@example.test', keyVersion: 'v1' },
    { kind: 'phone', identifierDigest: '+14155550100', keyVersion: 'v1' }] }) } } as unknown as Parameters<typeof bindTextErasure>[0]['identity'];

let native: Database.Database;
let now: number;
let erasure: ReturnType<typeof bindTextErasure>;

beforeEach(() => {
    now = start;
    native = new Database(':memory:');
    for (const entry of migrationManifest) native.exec(readFileSync(new URL('../../../' + entry.path, import.meta.url), 'utf8'));
    native.pragma('foreign_keys = OFF');
    const { unit } = bindServerDatabase({ native, context, observer: { observe() {} } });
    erasure = bindTextErasure({ unit, clock: { now: () => now }, identity });
});
afterEach(() => { native.close(); });

const remember = () => erasure.remember({ context, requestId, subjectId: 'subject', names: ['Mark Hale'] });
async function sweep() {
    let turns = 0;
    while (await erasure.advance({ context })) if (++turns > 200) throw new Error('The clean-up never finished');
    return turns;
}
/** One value from the only matching row. */
const read = (required: { sql: string }) => native.prepare(required.sql).pluck().get();

function chat(required: { id: string; title: string; scope?: { scopeId: string; ownerKind: string; ownerId: string } }) {
    const scope = required.scope ?? { scopeId: 'workspace', ownerKind: 'user', ownerId: 'owner' };
    native.prepare('INSERT INTO ai_chats (id,scope_id,owner_kind,owner_id,title,created_at,updated_at) VALUES (?,?,?,?,?,1,1)')
        .run(required.id, scope.scopeId, scope.ownerKind, scope.ownerId, required.title);
}
function message(required: { chatId: string; position: number; content: string; events?: unknown }) {
    native.prepare("INSERT INTO ai_chat_messages (id,conversation_id,role,content,events_json,position,created_at) VALUES (?,?,'user',?,?,?,1)")
        .run(required.chatId + '-' + required.position, required.chatId, required.content, JSON.stringify(required.events ?? []), required.position);
}
function runLog(required: { runId: string; events: readonly unknown[] }) {
    native.prepare("INSERT INTO om_assistant_runs (run_id,owner_id,workspace_id,conversation_id,message_id,context_json,settings_json,status,expires_at) VALUES (?,'owner','workspace','chat','chat-0','{}','{}','completed',1)")
        .run(required.runId);
    required.events.forEach((event, cursor) => native.prepare("INSERT INTO jini_event_log_entries (run_id,cursor,event,data,recorded_at) VALUES (?,?,'event',?,1)")
        .run(required.runId, cursor, JSON.stringify(event)));
}
const logged = ({ runId, saved }: { runId: string; saved?: boolean }) => (native.prepare(
    `SELECT data FROM ${saved ? 'om_chat_turn_events' : 'jini_event_log_entries'} WHERE run_id=? ORDER BY cursor`).pluck().all(runId) as string[])
    .map(data => JSON.parse(data) as { kind: string; payload: Record<string, unknown> });
function toolRecord(required: { id: string; status: string }) {
    native.prepare("INSERT INTO server_tool_operations (owner_id,workspace_id,operation_id,status,retention_order,payload) VALUES ('owner','workspace',?,?,1,?)")
        .run(required.id, required.status, JSON.stringify({ call: { operationId: required.id }, note: 'Mark Hale' }));
}
function approvalCard(required: { id: string; expiresAt: number }) {
    native.prepare("INSERT INTO safety_confirmations (owner_id,workspace_id,card_id,status,expires_at,payload) VALUES ('owner','workspace',?,'pending',?,?)")
        .run(required.id, required.expiresAt, JSON.stringify({ title: 'Write to Mark Hale' }));
}

it('waits sixty days from the first save, and a later save does not move the date', async () => {
    chat({ id: 'chat', title: 'Mark Hale' });
    await remember();
    now += 10 * 86_400_000;
    await remember();
    expect(await erasure.progress({ context, requestId })).toEqual({ dueAt: start + textErasureDelayMs, finishedAt: null });
    now = start + textErasureDelayMs - 1;
    expect(await erasure.advance({ context })).toBe(false);
    expect(read({ sql: 'SELECT title FROM ai_chats' })).toBe('Mark Hale');
    now += 1;
    await sweep();
    expect(read({ sql: 'SELECT title FROM ai_chats' })).toBe('[—]');
    expect(await erasure.progress({ context, requestId })).toEqual({ dueAt: start + textErasureDelayMs, finishedAt: now });
    // Nothing that could still find the person is kept.
    expect(read({ sql: 'SELECT names FROM server_text_erasure' })).toBe('[]');
});

it('keeps the name only as a digest until then', async () => {
    await remember();
    expect(JSON.parse(String(read({ sql: 'SELECT names FROM server_text_erasure' })))).toEqual([{ words: 2, digest: 'name:mark hale' }]);
});

it('cleans open, archived and deleted chats, and leaves other people and workspaces alone', async () => {
    chat({ id: 'chat', title: 'Call mark hale' });
    chat({ id: 'archived', title: 'Mark Hale', scope: conversationScope({ context, disposition: 'archived' }) });
    chat({ id: 'trashed', title: 'Mark Hale', scope: conversationScope({ context, disposition: 'trashed' }) });
    chat({ id: 'elsewhere', title: 'Mark Hale', scope: { scopeId: 'other', ownerKind: 'user', ownerId: 'owner' } });
    // More than one page of messages.
    for (let position = 0; position < 40; position++) message({ chatId: 'chat', position, content: `Line ${position}: Mark Hale and Ada King`,
        events: [{ kind: 'text', text: 'mark.hale@example.test, ada@example.test' }] });
    await remember();
    now += textErasureDelayMs;
    await sweep();
    expect(native.prepare('SELECT id,title FROM ai_chats ORDER BY id').all()).toEqual([{ id: 'archived', title: '[—]' },
        { id: 'chat', title: 'Call [—]' }, { id: 'elsewhere', title: 'Mark Hale' }, { id: 'trashed', title: '[—]' }]);
    expect(native.prepare('SELECT content FROM ai_chat_messages ORDER BY position').pluck().all())
        .toEqual(Array.from({ length: 40 }, (_, position) => `Line ${position}: [—] and Ada King`));
    expect(read({ sql: "SELECT COUNT(*) FROM ai_chat_messages WHERE events_json='[{\"kind\":\"text\",\"text\":\"[—], ada@example.test\"}]'" })).toBe(40);
});

it('finds a name split between two pieces of a streamed reply, and keeps record IDs', async () => {
    const delta = ({ text }: { text: string }) => ({ kind: 'delta', id: 'event', payload: { text } });
    runLog({ runId: 'split', events: [delta({ text: 'I wrote to Mark Ha' }), delta({ text: 'le today.' }),
        { kind: 'tool_result', payload: { operationId: 'mark-hale', text: 'Sent to Mark Hale' } }, delta({ text: 'Done.' })] });
    runLog({ runId: 'other', events: [delta({ text: 'Ada ' }), delta({ text: 'King' })] });
    const untouched = logged({ runId: 'other' });
    await remember();
    now += textErasureDelayMs;
    await sweep();
    const events = logged({ runId: 'split' });
    expect(events.map(event => event.kind)).toEqual(['delta', 'delta', 'tool_result', 'delta']);
    expect(events.map(event => event.payload.text)).toEqual(['I wrote to [—] today.', '', 'Sent to [—]', 'Done.']);
    expect(events[2].payload.operationId).toBe('mark-hale');
    expect(logged({ runId: 'split', saved: true })).toEqual(events);
    expect(logged({ runId: 'other' })).toEqual(untouched);
});

it('cleans drafts and reports; a draft addressed to the person loses its recipient', async () => {
    const draft = ({ id, recipient }: { id: string; recipient: string }) => native.prepare("INSERT INTO server_email_draft VALUES ('owner','workspace',?,1,?)")
        .run(id, JSON.stringify({ draftId: id, recipient, subject: 'Hello Mark Hale', body: 'Hi\nMark Hale' }));
    draft({ id: 'theirs', recipient: 'Mark.Hale@example.test' });
    draft({ id: 'another', recipient: 'ada@example.test' });
    native.prepare("INSERT INTO server_post_draft(owner_id,workspace_id,draft_id,revision,updated_at,schedule_id,payload) VALUES ('owner','workspace','post',1,1,NULL,?)").run(JSON.stringify({ text: 'Thanks Mark Hale' }));
    native.prepare("INSERT INTO server_saved_report VALUES ('owner','workspace','report',1,?,1)").run(JSON.stringify({ title: 'Calls to (415) 555-0100' }));
    await remember();
    now += textErasureDelayMs;
    await sweep();
    expect((native.prepare('SELECT payload FROM server_email_draft ORDER BY draft_id').pluck().all() as string[]).map(text => JSON.parse(text))).toEqual([
        { draftId: 'another', recipient: 'ada@example.test', subject: 'Hello [—]', body: 'Hi\n[—]' },
        { draftId: 'theirs', recipient: null, subject: 'Hello [—]', body: 'Hi\n[—]' }]);
    expect(read({ sql: 'SELECT payload FROM server_post_draft' })).toBe('{"text":"Thanks [—]"}');
    expect(read({ sql: 'SELECT payload FROM server_saved_report' })).toBe('{"title":"Calls to [—]"}');
});

it('leaves a tool still running and a card that can still be answered as they are', async () => {
    toolRecord({ id: 'ended', status: 'completed' });
    toolRecord({ id: 'running', status: 'dispatching' });
    approvalCard({ id: 'expired', expiresAt: start });
    approvalCard({ id: 'open', expiresAt: start + 2 * textErasureDelayMs });
    await remember();
    now += textErasureDelayMs;
    await sweep();
    expect(native.prepare("SELECT operation_id, json_extract(payload,'$.note') AS note FROM server_tool_operations ORDER BY operation_id").all())
        .toEqual([{ operation_id: 'ended', note: '[—]' }, { operation_id: 'running', note: 'Mark Hale' }]);
    expect(native.prepare("SELECT card_id, json_extract(payload,'$.title') AS title FROM safety_confirmations ORDER BY card_id").all())
        .toEqual([{ card_id: 'expired', title: 'Write to [—]' }, { card_id: 'open', title: 'Write to Mark Hale' }]);
});

it('carries on where it stopped when a page fails', async () => {
    chat({ id: 'chat', title: 'Mark Hale' });
    for (let position = 0; position < 20; position++) message({ chatId: 'chat', position, content: 'Mark Hale' });
    await remember();
    now += textErasureDelayMs;
    native.exec("CREATE TRIGGER fail_page BEFORE UPDATE ON ai_chat_messages WHEN OLD.position=18 BEGIN SELECT RAISE(ABORT,'fixture failure'); END");
    await expect(sweep()).rejects.toThrow();
    expect(read({ sql: "SELECT COUNT(*) FROM ai_chat_messages WHERE content='[—]'" })).toBe(18);
    native.exec('DROP TRIGGER fail_page');
    await sweep();
    expect(read({ sql: "SELECT COUNT(*) FROM ai_chat_messages WHERE content='[—]'" })).toBe(20);
});

it('matches a name by digest whatever its case, spacing or line break, and not inside longer words', () => {
    const saved = digestNames({ names: ['Mark Hale', "Anne-Marie O'Neil", 'Mark'], nameDigest });
    expect(saved).toEqual([{ words: 2, digest: 'name:mark hale' }, { words: 4, digest: 'name:anne marie o neil' }]);
    const scrub = createNameScrubber({ saved, nameDigest });
    expect(scrub({ text: 'MARK  HALE, mark_hale; Mark\nHale. Anne-Marie O’Neil!' })).toBe('[—], [—]; [—]. [—]!');
    const others = 'Mark the date. Mark Haley, Denmark Hale, Mark, Hale and Anne-Marie';
    expect(scrub({ text: others })).toBe(others);
});

it('finds a former address inside quotes, brackets and markdown, and reads a long unbroken text quickly', () => {
    const matcher = createPersonMatcher({ emails: [], phones: [], names: [], retired: ({ value }) => value.toLowerCase() === 'a@b.test' });
    expect(matcher.scrub({ text: "**a@b.test** `a@b.test` [a@b.test] 'a@b.test' ?email=a@b.test" })).toBe("**[—]** `[—]` [[—]] '[—]' ?email=[—]");
    expect(matcher.scrub({ text: 'aa@b.test a@b.test.uk' })).toBe('aa@b.test a@b.test.uk');
    const encoded = 'x'.repeat(200_000);
    expect(matcher.scrub({ text: encoded + ' a@b.test' })).toBe(encoded + ' [—]');
});

it('says when chats and drafts are cleaned', () => {
    const request = { status: 'complete', phase: 'attest', participants: [] } as unknown as Parameters<typeof describeErasure>[0]['request'];
    const dueAt = Date.parse('2027-03-01T10:00:00Z');
    expect(describeErasure({ request, laterText: { dueAt, finishedAt: null } }).state).toContain('activity records from 2027-03-01.');
    expect(describeErasure({ request, laterText: { dueAt, finishedAt: dueAt } }).state).toContain('They are also removed from assistant chats');
});
