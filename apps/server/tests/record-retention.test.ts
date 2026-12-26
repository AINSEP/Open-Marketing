import Database from 'better-sqlite3';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { jobTenant } from '@open-marketing/jobs';
import { createSqlConfirmationExchange, digestArguments } from '@open-marketing/safety';
import { bindServerDatabase } from '../src/composition/database.js';
import { createDiagnosticRetention } from '../src/composition/diagnostic-retention.js';
import { loadMigrations, migrateConnectorVault } from '../src/composition/migrations.js';
import { recordRetentionDayMs } from '../src/composition/record-retention.js';
import { runMigrations } from '../src/platform/jini-compat/db/src/index.js';
import type { StoredToolOperation } from '../src/om-tool-types.js';
import { createSqlToolOperationStore } from '../src/tool-operations.js';

const root = new URL('../../../', import.meta.url);
const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'retention-fixture', traceId: 'retention-trace' };
const day = recordRetentionDayMs;
const start = 100 * day;
const old = start - 85 * day;
const tenantId = jobTenant({ context });

function success<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
}

async function fixture() {
    const native = new Database(':memory:');
    native.pragma('foreign_keys = ON');
    const database = bindServerDatabase({ native, context, observer: { observe() {} } });
    const migrations = await loadMigrations({ readSql: ({ path }) => readFile(new URL(path, root), 'utf8') });
    let now = start;
    const clock = { now: () => now };
    await migrateConnectorVault({ kernel: database.kernel, clock });
    await runMigrations({ pool: database.pool, migrations });
    let ids = 0;
    const confirmations = createSqlConfirmationExchange({ db: database.unit, clock, ids: { next: () => 'card-' + ++ids },
        recordAnswer: async () => ({ ok: true, value: undefined }) });
    const stateRoot = await mkdtemp(join(tmpdir(), 'om-record-retention-'));
    const settings = { stateRoot, now: clock.now, schedule: () => () => {},
        records: { context, unit: database.unit, confirmations } };
    const retention = await createDiagnosticRetention(settings);
    return { native, database, confirmations, retention, settings,
        advance() { now += day; },
        async close() { await retention.stop(); native.close(); await rm(stateRoot, { force: true, recursive: true }); } };
}

function addJob({ native, id, state, at = old, account }: {
    native: Database.Database; id: string; state: string; at?: number; account?: string;
}) {
    const operation = account ? 'measure.sync_metrics' : 'fixture-work';
    const body = JSON.stringify({ payload: { pluginId: 'fixture', connectionId: 'fixture', accountId: account } });
    native.prepare(`INSERT INTO job (id,tenant_id,idempotency_key,request_digest,operation,payload,state,attempts,available_at,created_at,lease_token,lease_expires_at)
        VALUES (?,?,?,'digest',?,?,?,1,?,?,?,?)`).run(id, tenantId, id, operation, body, state, at, at,
        state === 'leased' ? id : null, state === 'leased' ? at + day : null);
    native.prepare(`INSERT INTO job_attempt (job_id,sequence,tenant_id,attempt,event_type,state,observed_at)
        VALUES (?,1,?,0,'enqueue','pending',?), (?,2,?,1,'complete',?,?)`)
        .run(id, tenantId, at, id, tenantId, state, at);
}

function addRun({ native, id, status, copied = true }: { native: Database.Database; id: string; status: string; copied?: boolean }) {
    native.prepare(`INSERT INTO om_assistant_runs (run_id,owner_id,workspace_id,conversation_id,message_id,context_json,settings_json,status,expires_at)
        VALUES (?,'owner','workspace','chat','user-message',?,?,?,?)`)
        .run(id, JSON.stringify({ ...context, correlationId: id }), '{"settings":{"mode":"sandbox"}}', status, old);
    native.prepare("INSERT INTO jini_event_log_runs VALUES (?,2)").run(id);
    native.prepare("INSERT INTO jini_event_log_entries VALUES (?,1,'ended',?,?,'event')").run(id, '{"eventId":"event"}', old);
    if (!copied) native.prepare("UPDATE om_chat_turn_events SET data='{}' WHERE run_id=?").run(id);
}

function toolState({ operationId }: { operationId: string }): StoredToolOperation['state'] {
    if (operationId === 'pending') return { status: 'pending', operationId };
    if (operationId === 'unknown') return { status: 'unknown', operationId, error: { code: 'unavailable', message: 'Unknown result', retryable: false } };
    return { status: 'completed', operationId, output: { value: 7 } };
}

async function addOperations({ store, approvals }: { store: ReturnType<typeof createSqlToolOperationStore>; approvals: Awaited<ReturnType<typeof fixture>>['confirmations'] }) {
    for (const state of ['completed', 'pending', 'unknown', 'standing', 'pending-card', 'effect'] as const) {
        const args = { value: 7 };
        const digest = success({ result: digestArguments({ arguments: args }) });
        const request = { arguments: args, pluginDigest: digest, schemaFingerprint: digest, envelope: { operationId: state,
            connectionId: 'fixture', accountId: null, effects: [state === 'effect' ? 'write' : 'read'] as ('read' | 'write')[],
            argumentsDigest: digest, moneyExposure: null, requiredLimit: null } };
        const card = state === 'pending-card' ? success({ result: await approvals.present({ context, request }) }) : undefined;
        const operation: StoredToolOperation = { context, call: { name: 'fixture_read', input: args, operationId: state },
            digest, revision: digest, request, policy: state === 'effect' ? 'write' : 'read', classification: 'write',
            executing: false, expiresAt: old, card, approvalId: card?.cardId, grantChoice: state === 'standing' ? 'always_allow' : undefined,
            state: toolState({ operationId: state }) };
        success({ result: await store.save({ context, operation }) });
    }
}

function seedProtectedContent({ native }: { native: Database.Database }) {
    native.exec(`
        INSERT INTO server_post_draft (owner_id,workspace_id,draft_id,revision,updated_at,payload)
        VALUES ('owner','workspace','post',1,1,'{}');
        INSERT INTO server_media_record (owner_id,workspace_id,kind,record_key,payload)
        VALUES ('owner','workspace','media','media','{"workspaceId":"workspace"}');
        INSERT INTO contact_subject (owner_id,workspace_id,subject_id,created_at) VALUES ('owner','workspace','contact',1);
        INSERT INTO lead (owner_id,workspace_id,lead_id,subject_id,source_kind,source_ref,occurred_at,created_at,attribution,stage,revision,last_event_id)
        VALUES ('owner','workspace','lead','contact','manual','fixture',1,1,'{}','new',1,'event');
        INSERT INTO om_credential_connection (owner_id,workspace_id,connection_id,plugin_id,status,version,ciphertext,aad_digest)
        VALUES ('owner','workspace','connection','fixture','connected',1,'fixture','digest');
        INSERT INTO workspace (owner_id,workspace_id) VALUES ('owner','workspace');
        INSERT INTO om_form_definitions (id,workspace_id,name,slug,fields_json,notify_json,created_at,updated_at)
        VALUES ('definition','workspace','Fixture','fixture','[]','{}','1','1');
        INSERT INTO om_form_submissions (id,workspace_id,form_definition_id,data_json,submitted_at)
        VALUES ('submission','workspace','definition','{}','1');
        INSERT INTO om_form_publications (workspace_id,publication_id,form_definition_id,slug,version,publication_json,published_at)
        VALUES ('workspace','publication','definition','fixture',1,'{}',1);
        INSERT INTO om_form_submission_receipts (workspace_id,publication_id,attempt_id,body_digest,submission_id,job_id)
        VALUES ('workspace','publication','attempt',replace(printf('%64s',''),' ','a'),'submission','form-job');
    `);
}

it('waits for the owner, then removes eligible records and keeps protected records and replay receipts', async () => {
    const f = await fixture();
    const { native, retention } = f;
    const store = createSqlToolOperationStore({ unit: f.database.unit });
    try {
        addJob({ native, id: 'retired', state: 'denied' });
        addJob({ native, id: 'new', state: 'denied', at: start - day });
        addJob({ native, id: 'pending', state: 'pending' });
        addJob({ native, id: 'running', state: 'leased' });
        addJob({ native, id: 'unknown', state: 'reconcile' });
        addJob({ native, id: 'effect', state: 'succeeded' });
        addJob({ native, id: 'form-job', state: 'denied' });
        seedProtectedContent({ native });
        addJob({ native, id: 'earlier-fetch', state: 'succeeded', account: 'account' });
        addJob({ native, id: 'latest-fetch', state: 'succeeded', at: old + day, account: 'account' });
        addJob({ native, id: 'later-fetch', state: 'failed', at: old + 2 * day, account: 'account' });
        addJob({ native, id: 'other-account', state: 'succeeded', account: 'other' });
        native.exec(`INSERT INTO ai_chats (id,scope_id,owner_kind,owner_id,created_at,updated_at)
            VALUES ('chat','workspace','user','owner',1,1);
            INSERT INTO ai_chat_messages (id,conversation_id,role,content,position,created_at)
            VALUES ('user-message','chat','user','Saved message',0,1);
            INSERT INTO audit_entry (entry_id,owner_id,workspace_id,sequence,operation_id,kind,arguments_digest,recorded_at,payload,context_json)
            VALUES ('audit','owner','workspace',1,'effect','outcome','digest',1,'{}','{}');`);
        addRun({ native, id: 'retired-run', status: 'completed' });
        addRun({ native, id: 'unmirrored-run', status: 'completed', copied: false });
        addRun({ native, id: 'running-run', status: 'running' });
        addRun({ native, id: 'unknown-run', status: 'interrupted' });
        await addOperations({ store, approvals: f.confirmations });

        await retention.runOnce();
        expect(native.prepare('SELECT COUNT(*) AS n FROM job').get()).toEqual({ n: 11 });
        expect(success({ result: await retention.read() }).recordsApproval).toBe('pending');
        const cards = success({ result: await f.confirmations.list({ context, query: { limit: 10 } }) }).items;
        const cleanup = cards.find(card => card.operationId === 'local-record-cleanup')!;
        expect(cleanup.allowedChoices).toEqual(['allow', 'cancel']);
        success({ result: await f.confirmations.confirm({ context, response: { cardId: cleanup.cardId, operationId: cleanup.operationId,
            argumentsDigest: cleanup.argumentsDigest, choice: 'allow' }, approver: { kind: 'local_token', ownerId: 'owner', deviceId: 'device', tokenId: 'token' } }) });
        await retention.runOnce();

        expect(native.prepare('SELECT id FROM job ORDER BY id').pluck().all()).toEqual(
            ['effect', 'form-job', 'later-fetch', 'latest-fetch', 'new', 'other-account', 'pending', 'running', 'unknown']);
        expect(native.prepare('SELECT DISTINCT job_id FROM job_attempt ORDER BY job_id').pluck().all()).toEqual(
            ['effect', 'form-job', 'later-fetch', 'latest-fetch', 'new', 'other-account', 'pending', 'running', 'unknown']);
        expect(native.prepare('SELECT id FROM om_retired_job ORDER BY id').pluck().all()).toEqual(['earlier-fetch', 'retired']);
        expect(native.prepare(`INSERT INTO job (id,tenant_id,idempotency_key,request_digest,operation,payload,state,attempts,available_at,created_at)
            VALUES ('new-id',?,'retired','digest','fixture-work','{}','pending',0,1,1)`).run(tenantId).changes).toBe(0);
        expect(native.prepare('SELECT run_id FROM om_assistant_runs ORDER BY run_id').pluck().all()).toEqual(
            ['running-run', 'unknown-run', 'unmirrored-run']);
        expect(native.prepare('SELECT run_id FROM jini_event_log_runs ORDER BY run_id').pluck().all()).toEqual(
            ['running-run', 'unknown-run', 'unmirrored-run']);
        expect(native.prepare('SELECT run_id FROM jini_event_log_entries ORDER BY run_id').pluck().all()).toEqual(
            ['running-run', 'unknown-run', 'unmirrored-run']);
        expect(native.prepare('SELECT run_id FROM om_retired_run').pluck().all()).toEqual(['retired-run']);
        expect(native.prepare('SELECT COUNT(*) AS n FROM om_chat_turn_events').get()).toEqual({ n: 4 });
        expect(native.prepare('SELECT content FROM ai_chat_messages').pluck().all()).toEqual(['Saved message']);
        expect(native.prepare('SELECT entry_id FROM audit_entry').pluck().all()).toEqual(['audit']);
        expect(() => native.exec('DELETE FROM audit_entry')).toThrow();
        for (const table of ['server_post_draft', 'server_media_record', 'contact_subject', 'lead',
            'om_credential_connection', 'om_form_submission_receipts']) {
            expect(native.prepare('SELECT COUNT(*) FROM ' + table).pluck().get()).toBe(1);
        }
        expect(native.prepare('SELECT operation_id FROM server_tool_operations ORDER BY operation_id').pluck().all()).toEqual(
            ['effect', 'pending', 'pending-card', 'standing', 'unknown']);
        expect(success({ result: await store.replay({ context, operationId: 'completed' }) })).toMatchObject({
            call: { input: {} }, state: { status: 'completed', output: { value: 7 } },
        });

        addJob({ native, id: 'next-pass', state: 'denied' });
        const restarted = await createDiagnosticRetention(f.settings);
        try {
            await restarted.runOnce();
            expect(native.prepare("SELECT id FROM job WHERE id='next-pass'").get()).toBeDefined();
            success({ result: await restarted.set({ settings: { enabled: true, days: 60, recordsEnabled: false } }) });
            f.advance();
            await restarted.runOnce();
            expect(native.prepare("SELECT id FROM job WHERE id='next-pass'").get()).toBeDefined();
        } finally { await restarted.stop(); }
    } finally { await f.close(); }
});

async function allowCleanup({ confirmations }: Pick<Awaited<ReturnType<typeof fixture>>, 'confirmations'>) {
    const cards = success({ result: await confirmations.list({ context, query: { limit: 10 } }) }).items;
    const card = cards.find(item => item.operationId === 'local-record-cleanup')!;
    expect(card).toBeDefined();
    success({ result: await confirmations.confirm({ context, response: { cardId: card.cardId, operationId: card.operationId,
        argumentsDigest: card.argumentsDigest, choice: 'allow' }, approver: { kind: 'local_token', ownerId: 'owner', deviceId: 'device', tokenId: 'token' } }) });
}

function addLargeJob({ native, id, state, at, size }: { native: Database.Database; id: string; state: string; at: number; size: number }) {
    addJob({ native, id, state, at });
    native.prepare('UPDATE job SET payload=? WHERE id=?').run(JSON.stringify({ sample: 'a'.repeat(size) }), id);
}

it('measures SQLite pages and trims the oldest eligible rows only until the table fits', async () => {
    const f = await fixture();
    const { native, retention } = f;
    try {
        success({ result: await retention.set({ settings: { enabled: true, days: 60, recordsDays: 3650, recordTableLimitMb: 1 } }) });
        for (let i = 0; i < 3; i++) addLargeJob({ native, id: 'protected-' + i, state: 'pending', at: old - day, size: 240000 });
        for (let i = 0; i < 5; i++) addLargeJob({ native, id: 'retire-' + i, state: 'denied', at: old + i, size: 210000 });

        const before = success({ result: await retention.read() }).recordStorage!;
        expect(before.databaseBytes).toBe(Number(native.pragma('page_count', { simple: true })) * Number(native.pragma('page_size', { simple: true })));
        expect(before.tables?.find(table => table.name === 'job')?.bytes).toBeGreaterThan(1_000_000);
        expect(before.tables?.find(table => table.name === 'audit_entry')?.bytes).toBeGreaterThan(0);
        expect(before.tables?.find(table => table.name === 'om_chat_turn_events')?.bytes).toBeGreaterThan(0);

        await retention.runOnce();
        expect(native.prepare('SELECT COUNT(*) AS n FROM job').get()).toEqual({ n: 8 });
        await allowCleanup(f);
        await retention.runOnce();

        const after = success({ result: await retention.read() }).recordStorage!;
        expect(after.tables?.find(table => table.name === 'job')?.bytes).toBeLessThanOrEqual(1_000_000);
        expect(after.reusableBytes).toBeGreaterThan(before.reusableBytes);
        expect(after.databaseBytes).toBeGreaterThanOrEqual(before.databaseBytes);
        const retired = native.prepare('SELECT id FROM om_retired_job ORDER BY id').pluck().all();
        expect(retired.length).toBeGreaterThan(0);
        expect(retired.length).toBeLessThan(5);
        expect(retired).toEqual(Array.from({ length: retired.length }, (_entry, index) => 'retire-' + index));
        expect(native.prepare("SELECT COUNT(*) AS n FROM job WHERE state='pending'").get()).toEqual({ n: 3 });
    } finally { await f.close(); }
});

it('enforces the combined budget independently and reports when protected records already exceed it', async () => {
    const f = await fixture();
    const { native, retention } = f;
    try {
        success({ result: await retention.set({ settings: { enabled: true, days: 60, recordsDays: 3650, recordTableLimitMb: 1, recordTotalLimitMb: 1 } }) });
        for (let i = 0; i < 5; i++) addLargeJob({ native, id: 'blocked-' + i, state: 'pending', at: old, size: 220000 });
        addRun({ native, id: 'running-run', status: 'running' });
        for (let i = 2; i < 6; i++) native.prepare("INSERT INTO jini_event_log_entries VALUES ('running-run',?,'delta',?,? ,NULL)")
            .run(i, JSON.stringify({ sample: 'b'.repeat(125000) }), old);
        addLargeJob({ native, id: 'eligible', state: 'denied', at: old, size: 100000 });
        await retention.runOnce();
        await allowCleanup(f);
        await retention.runOnce();
        const blocked = success({ result: await retention.read() }).recordStorage!;
        expect(blocked.protectedTotalOverLimit).toBe(true);
        expect(blocked.protectedTablesOverLimit).toEqual(['job']);
        expect(native.prepare("SELECT id FROM job WHERE id='eligible'").get()).toBeUndefined();
        expect(native.prepare('SELECT COUNT(*) AS n FROM job').get()).toEqual({ n: 5 });
        expect(native.prepare('SELECT COUNT(*) AS n FROM jini_event_log_entries').get()).toEqual({ n: 5 });

        success({ result: await retention.set({ settings: { enabled: true, days: 60, recordTableLimitMb: 50 } }) });
        addLargeJob({ native, id: 'combined-only', state: 'denied', at: old, size: 100000 });
        f.advance();
        await retention.runOnce();
        const combined = success({ result: await retention.read() });
        expect(combined.recordTotalLimitMb).toBe(1);
        expect(combined.recordStorage?.protectedTablesOverLimit).toEqual([]);
        expect(combined.recordStorage?.protectedTotalOverLimit).toBe(true);
        expect(native.prepare("SELECT id FROM job WHERE id='combined-only'").get()).toBeUndefined();
    } finally { await f.close(); }
});
