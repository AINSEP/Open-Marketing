import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createSqliteChatStore, type ChatDatabase } from '@jini-ai/chat/store/sqlite';
import { createKernelSqliteEventLog, type SqliteEventLogDatabase } from '../src/composition/assistant-event-log.js';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import type { CallContext } from '@open-marketing/contracts';
import { bindAssistantEventReads } from '../src/assistant-event-reads.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { loadMigrations, migrateConnectorVault } from '../src/composition/migrations.js';
import { isNewerDatabase, runMigrations, type Migration } from '../src/platform/jini-compat/db/src/index.js';
import { removeStateRoot } from './state-root.js';

const root = new URL('../../../', import.meta.url);
const context: CallContext = {
    scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'migration-correlation',
    traceId: 'migration-trace',
};

const databases: Database.Database[] = [];
const directories: string[] = [];
let migrations: readonly Migration[];

beforeAll(async () => {
    migrations = await loadMigrations({ readSql: ({ path }) => readFile(new URL(path, root), 'utf8') });
});

afterEach(async () => {
    for (const database of databases.splice(0)) {
        if (database.open) database.close();
    }
    for (const directory of directories.splice(0)) await removeStateRoot({ path: directory });
});

function openDatabase(required: { filename: string }) {
    const native = new Database(required.filename);
    databases.push(native);
    native.pragma('foreign_keys = ON');
    const { kernel, pool } = bindServerDatabase({ native, context, observer: { observe() {} } });
    return { native, kernel, pool };
}

async function openOlderDatabase(required: { version: number }, options: { filename?: string } = {}) {
    const database = openDatabase({ filename: options.filename ?? ':memory:' });
    await migrateConnectorVault({ kernel: database.kernel, clock: { now: () => 1000 } });
    await runMigrations({ pool: database.pool, migrations: migrations.filter(({ version }) => version <= required.version) });
    return database;
}

function seedLegacyTranscript({ native }: { native: Database.Database }) {
    native.exec(`
        INSERT INTO ai_chats (id, scope_id, owner_kind, owner_id, title, title_source, created_at, updated_at)
        VALUES ('old-chat', 'workspace', 'user', 'owner', 'Legacy conversation', 'manual', 100, 200);
        INSERT INTO ai_chat_messages (id, conversation_id, role, content, position, created_at)
        VALUES ('old-message', 'old-chat', 'assistant', 'Legacy answer', 0, 200);
    `);
}

function seedLegacyRun({ native }: { native: Database.Database }) {
    seedLegacyTranscript({ native });
    native.exec(`
        INSERT INTO om_assistant_runs
            (run_id, owner_id, workspace_id, conversation_id, message_id, context_json, settings_json, status, expires_at, retained_bytes)
        VALUES ('old-run', 'owner', 'workspace', 'old-chat', 'old-message', '{}', '{}', 'completed', 900, 42);
        INSERT INTO om_assistant_events (run_id, sequence, event_id, event_json)
        VALUES ('old-run', 1, 'old-event', '{"kind":"ended"}');
        INSERT INTO om_model_usage
            (request_id, kind, run_id, owner_id, workspace_id, recorded_at, input_tokens, output_tokens, cost_usd, evidence_json)
        VALUES
            ('old-request', 'intent', 'old-run', 'owner', 'workspace', 200, NULL, NULL, NULL, '{}'),
            ('old-request', 'completion', 'old-run', 'owner', 'workspace', 210, 11, 7, 0.25, '{"provider":"fixture"}');
    `);
}

describe('server migration runner', () => {
    it('upgrades a reopened v29 database in version order and replays as a no-op', async () => {
        const directory = await mkdtemp(join(tmpdir(), 'om-migrations-'));
        directories.push(directory);
        const filename = join(directory, 'server.sqlite');
        const old = await openOlderDatabase({ version: 29 }, { filename });
        seedLegacyTranscript(old);
        old.native.close();

        const upgraded = openDatabase({ filename });
        const reversed = [...migrations].reverse();
        expect(await runMigrations({ pool: upgraded.pool, migrations: reversed })).toEqual({ appliedVersions: [30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] });
        upgraded.native.prepare("UPDATE ai_chats SET pinned_at = ? WHERE id = 'old-chat'").run(300);
        upgraded.native.close();

        const reopened = openDatabase({ filename });
        expect(await runMigrations({ pool: reopened.pool, migrations })).toEqual({ appliedVersions: [] });
        expect(reopened.native.prepare("SELECT title, pinned_at FROM ai_chats WHERE id = 'old-chat'").get())
            .toEqual({ title: 'Legacy conversation', pinned_at: 300 });
    });

    it('applies each pending version once when two upgrades overlap', async () => {
        const { native, pool } = await openOlderDatabase({ version: 29 });
        const results = await Promise.all([
            runMigrations({ pool, migrations }),
            runMigrations({ pool, migrations }),
        ]);
        expect(results).toEqual(expect.arrayContaining([{ appliedVersions: [30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] }, { appliedVersions: [] }]));
        expect(native.prepare('SELECT version FROM om_schema_migrations WHERE version >= 30 ORDER BY version').all())
            .toEqual([{ version: 30 }, { version: 31 }, { version: 32 }, { version: 33 }, { version: 34 }, { version: 35 }, { version: 36 }, { version: 37 }, { version: 38 }, { version: 39 }, { version: 40 }, { version: 41 }, { version: 42 }, { version: 43 }, { version: 44 }, { version: 45 }, { version: 46 }, { version: 47 }, { version: 48 }, { version: 49 }, { version: 50 }, { version: 51 }, { version: 52 }, { version: 53 }, { version: 54 }, { version: 55 }, { version: 56 }, { version: 57 }]);
    });

    it('rolls back a failed upgrade and retries it without losing legacy data', async () => {
        const { native, pool } = await openOlderDatabase({ version: 29 });
        seedLegacyRun({ native });
        const broken = { version: migrations.at(-1)!.version + 1, name: 'broken-upgrade', sql: 'INSERT INTO missing_upgrade_table VALUES (1);' };

        await expect(runMigrations({ pool, migrations: [...migrations, broken] })).rejects.toMatchObject({ code: 'transaction_failed' });
        expect(native.prepare('SELECT max(version) AS version FROM om_schema_migrations').get()).toEqual({ version: 29 });
        expect(() => native.prepare("DELETE FROM ai_chats WHERE id = 'old-chat'").run())
            .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));

        expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [30, 31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] });
        expect(native.prepare("SELECT pinned_at FROM ai_chats WHERE id = 'old-chat'").get()).toEqual({ pinned_at: null });
        expect(native.prepare("SELECT dedupe_key AS event_id FROM jini_event_log_entries WHERE run_id = 'old-run'").all())
            .toEqual([{ event_id: 'old-event' }]);
    });
});

describe('server migrations 30–32', () => {
    it('backfills plugin identity from credentials in the binding scope and keeps orphans', async () => {
        const { native, pool } = await openOlderDatabase({ version: 29 });
        native.exec(`
            INSERT INTO workspace VALUES ('owner', 'workspace'), ('other-owner', 'other-workspace');
            INSERT INTO workspace_connection_scope VALUES
                ('owner', 'workspace', 'shared-connection'), ('owner', 'workspace', 'orphan-connection');
            INSERT INTO workspace_account_binding VALUES
                ('kept', 'owner', 'workspace', 'shared-connection', '123'),
                ('orphan', 'owner', 'workspace', 'orphan-connection', '456');
            INSERT INTO om_credential_connection
                (owner_id, workspace_id, connection_id, plugin_id, status, version, aad_digest)
            VALUES
                ('owner', 'workspace', 'shared-connection', 'local-plugin', 'revoked', 1, 'digest'),
                ('other-owner', 'other-workspace', 'shared-connection', 'other-plugin', 'revoked', 1, 'digest'),
                ('other-owner', 'other-workspace', 'orphan-connection', 'other-plugin', 'revoked', 1, 'digest');
        `);

        await runMigrations({ pool, migrations });
        expect(native.prepare(`
            SELECT id, connection_id, external_account_id, plugin_id
            FROM workspace_account_binding WHERE owner_id = 'owner' AND workspace_id = 'workspace' ORDER BY id
        `).all()).toEqual([
            { id: 'kept', connection_id: 'shared-connection', external_account_id: '123', plugin_id: 'local-plugin' },
            { id: 'orphan', connection_id: 'orphan-connection', external_account_id: '456', plugin_id: null },
        ]);
    });

    it('allows the same external account across plugins and rejects a duplicate within one plugin', async () => {
        const { native, pool } = await openOlderDatabase({ version: 29 });
        native.exec(`
            INSERT INTO workspace VALUES ('owner', 'workspace');
            INSERT INTO workspace_connection_scope VALUES
                ('owner', 'workspace', 'connection-one'), ('owner', 'workspace', 'connection-two');
        `);
        await runMigrations({ pool, migrations });

        const insert = native.prepare(`
            INSERT INTO workspace_account_binding (id, owner_id, workspace_id, connection_id, external_account_id, plugin_id)
            VALUES (?, 'owner', 'workspace', ?, '123', ?)
        `);
        insert.run('one', 'connection-one', 'plugin-one');
        insert.run('two', 'connection-two', 'plugin-two');
        expect(() => insert.run('duplicate', 'connection-two', 'plugin-one'))
            .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_UNIQUE' }));
        expect(() => insert.run('out-of-scope', 'missing-connection', 'plugin-three'))
            .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
        expect(native.prepare("SELECT id FROM workspace_account_binding WHERE external_account_id = '123' ORDER BY id").all())
            .toEqual([{ id: 'one' }, { id: 'two' }]);
    });

    it('leaves legacy transcripts unpinned and lets their owners pin them after upgrade', async () => {
        const { native, kernel, pool } = await openOlderDatabase({ version: 30 });
        seedLegacyTranscript({ native });

        expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [31, 32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] });
        const pinnedAt = 1_796_160_000_000;
        const store = createSqliteChatStore({
            kernel: kernel as unknown as KyselyKernel<ChatDatabase>,
            scope: { scopeId: 'workspace', ownerKind: 'user', ownerId: 'owner' },
            clock: { nowMs: () => pinnedAt },
        });
        expect(await store.get({ id: 'old-chat' })).toMatchObject({
            title: 'Legacy conversation', titleSource: 'manual', createdAt: 100, updatedAt: 200,
        });
        const readPin = native.prepare("SELECT pinned_at FROM ai_chats WHERE id = 'old-chat'");
        expect(readPin.get()).toEqual({ pinned_at: null });

        expect(await store.setPinned({ id: 'old-chat', pinned: true })).toMatchObject({ pinned: true });
        expect(readPin.get()).toEqual({ pinned_at: pinnedAt });
        expect(await store.messages({ conversationId: 'old-chat' }))
            .toEqual([expect.objectContaining({ id: 'old-message', content: 'Legacy answer' })]);
    });

    it('deletes legacy transcripts while retaining run, event, and model usage evidence', async () => {
        const { native, pool } = await openOlderDatabase({ version: 31 });
        seedLegacyRun({ native });

        expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] });
        expect(native.prepare("DELETE FROM ai_chats WHERE id = 'old-chat'").run().changes).toBe(1);
        expect(native.prepare("SELECT id FROM ai_chat_messages WHERE conversation_id = 'old-chat'").all()).toEqual([]);
        expect(native.prepare(`
            SELECT conversation_id, message_id, status, expires_at, retained_bytes FROM om_assistant_runs
            WHERE run_id = 'old-run' AND owner_id = 'owner' AND workspace_id = 'workspace'
        `).get()).toEqual({
            conversation_id: 'old-chat', message_id: 'old-message', status: 'completed', expires_at: 900, retained_bytes: 42,
        });
        expect(native.prepare("SELECT cursor AS sequence, dedupe_key AS event_id, data AS event_json FROM jini_event_log_entries WHERE run_id = 'old-run'").all())
            .toEqual([{ sequence: 1, event_id: 'old-event', event_json: '{"kind":"ended"}' }]);
        expect(native.prepare(`
            SELECT kind, recorded_at, input_tokens, output_tokens, cost_usd, evidence_json
            FROM om_model_usage WHERE run_id = 'old-run' AND request_id = 'old-request' ORDER BY recorded_at
        `).all()).toEqual([
            { kind: 'intent', recorded_at: 200, input_tokens: null, output_tokens: null, cost_usd: null, evidence_json: '{}' },
            { kind: 'completion', recorded_at: 210, input_tokens: 11, output_tokens: 7, cost_usd: 0.25, evidence_json: '{"provider":"fixture"}' },
        ]);
        expect(native.pragma('foreign_key_check')).toEqual([]);
    });

    it('still refuses to delete a run referenced by model usage after the upgrade', async () => {
        const { native, pool } = await openOlderDatabase({ version: 31 });
        seedLegacyRun({ native });
        await runMigrations({ pool, migrations });

        native.prepare("DELETE FROM jini_event_log_entries WHERE run_id = 'old-run'").run();
        expect(() => native.prepare("DELETE FROM om_assistant_runs WHERE run_id = 'old-run'").run())
            .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
        expect(native.prepare("SELECT status FROM om_assistant_runs WHERE run_id = 'old-run'").get())
            .toEqual({ status: 'completed' });
    });
});

it('refuses to open a newer database with an older valid release and leaves the newer schema usable', async () => {
    const { native, pool } = await openOlderDatabase({ version: 31 });
    seedLegacyRun({ native });
    expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [32, 33, 34, 35, 36, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] });

    const olderRelease = migrations.filter(({ version }) => version <= 31);
    const refusal = runMigrations({ pool, migrations: olderRelease });
    await expect(refusal).rejects.toMatchObject({
        code: 'transaction_failed', cause: { code: 'migration_drift' },
    });
    expect(isNewerDatabase({ cause: await refusal.catch((cause: unknown) => cause) })).toBe(true);

    expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [] });
    expect(native.prepare("DELETE FROM ai_chats WHERE id = 'old-chat'").run().changes).toBe(1);
    expect(native.prepare("SELECT dedupe_key AS event_id FROM jini_event_log_entries WHERE run_id = 'old-run'").all())
        .toEqual([{ event_id: 'old-event' }]);
});

it('replays migrated assistant evidence and continues allocating durable cursors', async () => {
    const { native, kernel, pool } = await openOlderDatabase({ version: 39 });
    seedLegacyRun({ native });
    expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] });
    const log = await createKernelSqliteEventLog({
        kernel: kernel as unknown as KyselyKernel<SqliteEventLogDatabase>, clock: { nowMs: () => 500 },
    }, { schemaSetup: 'host' });

    expect(await log.replay({ runId: 'old-run', afterCursor: null })).toEqual({
        kind: 'ok', entries: [{ id: '1', event: 'ended', data: { kind: 'ended' }, recordedAt: 0 }],
    });
    expect(await log.appendWithResult({ runId: 'old-run', event: 'ended', data: { kind: 'ended' } },
        { dedupeKey: 'old-event', detectConflicts: true })).toEqual({
        kind: 'existing', entry: { id: '1', event: 'ended', data: { kind: 'ended' }, recordedAt: 0 },
    });
    expect(await log.append({ runId: 'old-run', event: 'ended', data: { kind: 'ended' } })).toEqual({
        id: '2', event: 'ended', data: { kind: 'ended' }, recordedAt: 500,
    });
    expect(native.prepare("SELECT name FROM sqlite_master WHERE name = 'om_assistant_events'").all()).toEqual([]);
});


it('runs the published vault migration once before installing the scoped connector foreign keys', async () => {
    const { native, kernel, pool } = openDatabase({ filename: ':memory:' });
    const clock = { now: () => 1000 };
    expect(await migrateConnectorVault({ kernel, clock })).toMatchObject({ applied: ['0000_secrets_vault_schema'] });
    await runMigrations({ pool, migrations });
    expect(await migrateConnectorVault({ kernel, clock })).toMatchObject({ alreadyApplied: ['0000_secrets_vault_schema'] });
    expect(native.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'secrets_vault_%' ORDER BY name").pluck().all())
        .toEqual(['secrets_vault_default', 'secrets_vault_label', 'secrets_vault_lookup', 'secrets_vault_promotion']);
    expect(native.prepare('PRAGMA foreign_key_check').all()).toEqual([]);
    expect(() => native.prepare(`INSERT INTO external_mcp_servers (workspace_id, server_id, transport, auth_mode, enabled, oauth_secret_id, version, created_at, updated_at)
        VALUES ('workspace', 'test', 'streamable_http', 'oauth', 1, 'missing', 1, 'now', 'now')`).run())
        .toThrow(expect.objectContaining({ code: 'SQLITE_CONSTRAINT_FOREIGNKEY' }));
});

it('lets erasure reword a notice written before v45, and changes none while migrating', async () => {
    const { native, pool } = await openOlderDatabase({ version: 44 });
    native.prepare(`INSERT INTO server_alert_notice (owner_id,workspace_id,notice_id,dedup_key,created_at,candidate)
        VALUES ('owner','workspace','old-notice','old-key',100,?)`).run('{"kind":"reminder","dedupKey":"old-key","title":"Call","body":"Ring back"}');
    const rows = () => native.prepare('SELECT * FROM server_alert_notice').all();
    const before = rows();
    expect(await runMigrations({ pool, migrations })).toEqual({ appliedVersions: [45, 46, 47, 48, 49, 50, 51, 52, 53, 54, 55, 56, 57] });
    expect(rows()).toEqual(before);

    const reword = "UPDATE server_alert_notice SET candidate=json_set(candidate,'$.body','Ring')";
    expect(() => native.prepare(reword).run()).toThrow('append-only');
    native.exec("INSERT INTO server_alert_redaction VALUES ('owner','workspace','old-notice')");
    expect(native.prepare(reword).run().changes).toBe(1);
    // The permit is used up by that one edit.
    expect(() => native.prepare(reword).run()).toThrow('append-only');
});

it('backfills older chat evidence twice and keeps its approval and usage after engine cleanup', async () => {
    const { native, kernel, pool } = await openOlderDatabase({ version: 31 });
    seedLegacyRun({ native });
    const card = { kind: 'tool_requested', payload: { type: 'confirmation', card: { cardId: 'old-card' } } };
    native.prepare('UPDATE om_assistant_events SET sequence=2 WHERE run_id=?').run('old-run');
    native.prepare('INSERT INTO om_assistant_events VALUES (?,1,?,?)').run('old-run', 'old-card-event', JSON.stringify(card));
    native.prepare('UPDATE om_assistant_runs SET settings_json=?').run(JSON.stringify({ settings: { mode: 'model' } }));

    await runMigrations({ pool, migrations });
    native.exec(migrations.find(({ version }) => version === 48)!.sql);
    expect(native.prepare('SELECT COUNT(*) FROM jini_event_log_entries').pluck().get()).toBe(2);
    expect(native.prepare('SELECT COUNT(*) FROM om_model_usage').pluck().get()).toBe(2);
    expect(native.prepare('SELECT COUNT(*) FROM om_assistant_runs').pluck().get()).toBe(1);
    expect(native.prepare('SELECT COUNT(*) FROM om_chat_turn_events').pluck().get()).toBe(2);

    native.exec('DELETE FROM jini_event_log_entries; DELETE FROM om_model_usage; DELETE FROM om_assistant_runs;');
    const reads = bindAssistantEventReads({ kernel });
    const turn = { ...context.scope, runId: 'old-run' };
    expect(await reads.chatTurn(turn)).toMatchObject({ mode: 'model', status: 'completed' });
    expect(await reads.approvalCardRefs({ ...context.scope, runIds: ['old-run'] })).toEqual([{ runId: 'old-run', cardId: 'old-card' }]);
    expect(await reads.usageEvidence(turn)).toMatchObject([{ input_tokens: 11, output_tokens: 7 }]);
    expect(await reads.chatTurn({ ...turn, workspaceId: 'other' })).toBeUndefined();
});

it('keeps one scoped contribution after an upgrade, aborted cleanup, restart and repeated deletion', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'om-chat-totals-'));
    directories.push(directory);
    const filename = join(directory, 'chat.sqlite');
    const { native, pool } = await openOlderDatabase({ version: 55 }, { filename });
    native.exec(`
        INSERT INTO om_assistant_runs
            (run_id,owner_id,workspace_id,conversation_id,message_id,context_json,settings_json,status,expires_at)
        VALUES ('cli','owner','workspace','chat','reply','{}','{"settings":{"mode":"cli"}}','completed',100);
        INSERT INTO jini_event_log_entries VALUES
            ('cli',1,'ended','{"payload":{"usage":{"inputTokens":9,"outputTokens":0}}}',100,'event');
        INSERT INTO om_chat_turns (run_id,owner_id,workspace_id,conversation_id,message_id,status,expires_at,mode,input_tokens)
        VALUES ('foreign','other','workspace','chat','a','completed',100,'model',99),
               ('elsewhere','owner','other','chat','b','completed',100,'model',99),
               ('busy','owner','workspace','chat','c','running',100,'model',99),
               ('saved','owner','workspace','chat','d','interrupted',100,'model',3);
    `);
    await runMigrations({ pool, migrations });
    const query = "SELECT runs,input_tokens,output_tokens FROM om_chat_usage_totals WHERE owner_id='owner' AND workspace_id='workspace' AND conversation_id='chat'";
    const expected = { runs: 2, input_tokens: 12, output_tokens: 0 };
    expect(native.prepare(query).get()).toEqual(expected);
    const cleanup = 'DELETE FROM jini_event_log_entries; DELETE FROM om_assistant_runs;';
    native.exec('BEGIN;' + cleanup);
    native.close();
    const reopened = openDatabase({ filename });
    expect(reopened.native.prepare('SELECT COUNT(*) FROM om_assistant_runs').pluck().get()).toBe(1);
    expect(await runMigrations({ pool: reopened.pool, migrations })).toEqual({ appliedVersions: [] });
    reopened.native.exec(cleanup + cleanup);
    expect(reopened.native.prepare(query).get()).toEqual(expected);
});
