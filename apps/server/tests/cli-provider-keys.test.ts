/** The CLI provider-key card: sealed at rest, readable only by the helper's route. Made-up key, no vendor calls. */
import { readFileSync } from 'node:fs';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createAesGcmSecretSealer, createCredentialBroker, createCredentialKeyring, createCredentialService,
    createMemoryCredentialAudit, createMemoryCredentialLock, createMemoryOAuthClient, createSqlCredentialRepo } from '@open-marketing/credentials';
import type { CredentialSqlPort } from '@open-marketing/credentials';
import type { CallContext, ObserverEvent } from '@open-marketing/contracts';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { createIntegrations } from '../src/integrations.js';
import { createCliProviderKeyTool, handleSavedCliKeys } from '../src/cli-provider-keys.js';
import { createFrontendSessions } from '../src/inbound/frontend.js';
import { createOmTools } from '../src/om-tools.js';
import { createMemoryToolOperationStore } from '../src/tool-operations.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace', runId: 'run' };
const agent: CallContext = { ...owner, principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' } };
const envName = 'GOOGLE_GENERATIVE_AI_API_KEY';
// Joined at run time so no scanner reads the source as a real key.
const fake = ['made', 'up', 'provider', 'key', 'never', 'live'].join('-');
const call = { kind: 'cli-provider-key', target: 'opencode/google' };
const field = (name: string, label: string, secret: boolean, required: boolean) => ({ envName: name, label, secret, required });
const savableKeys = [{ providerId: 'google', envName, label: 'Fixture provider', helpUrl: 'https://fixture.example/keys' },
    { providerId: 'amazon-bedrock', envName: 'AWS_BEARER_TOKEN_BEDROCK', label: 'Fixture cloud', helpUrl: '', requiredOneOf: [['AWS_BEARER_TOKEN_BEDROCK'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']],
        fields: [field('AWS_BEARER_TOKEN_BEDROCK', 'Bedrock key', true, false), field('AWS_ACCESS_KEY_ID', 'Key ID', true, false),
            field('AWS_SECRET_ACCESS_KEY', 'Secret', true, false), field('AWS_REGION', 'Region', false, false)] }];
const runtime = ({ runtimeId }: { runtimeId: string }) => ({ runtimeId, name: runtimeId, installed: true, authStatus: 'unknown' as const, modelsSource: 'fallback' as const,
    models: [], reasoningOptions: [], supportsNativeToolAccess: true, fullAccessOnly: false, httpBridge: true, savableKeys });

async function fixture() {
    let sequence = 0;
    const clock = { now: () => 1000 }, ids = { next: () => 'id-' + ++sequence };
    const schedule = () => () => {};
    const surfaceExchanges = createSurfaceExchangeStore({ scheduler: { schedule }, clock: { nowMs: clock.now }, idGenerator: { newId: ids.next }, defaultChannel: 'mcp-ui' }, { idleTtlMs: 300000, maxLifetimeMs: 300000 });
    const native = new Database(':memory:');
    native.exec(readFileSync(new URL('../../../features/credentials/migrations/0001_credentials.sql', import.meta.url), 'utf8'));
    const queries: string[] = [];
    const db: CredentialSqlPort = { async query<Row extends Record<string, unknown>>(query: { text: string; values?: unknown[] }) {
        queries.push(query.text);
        const statement = native.prepare(query.text), values = Object.fromEntries((query.values ?? []).map((entry, index) => [String(index + 1), entry]));
        const rows = statement.reader ? statement.all(values) as Row[] : [];
        return { rows, rowCount: statement.reader ? rows.length : statement.run(values).changes };
    } };
    const keyring = createCredentialKeyring({ loadMaster: async () => ({ ok: true, value: new Uint8Array(32).fill(9) }) });
    const sealer = createAesGcmSecretSealer({ keyring, configuration: { hkdfSalt: 'fixture-cli-key-salt-v1', envVarName: 'FIXTURE_KEY', keyFilePath: '/fixture/key' }, randomBytes: ({ size }) => new Uint8Array(size).fill(++sequence) });
    const locks = createMemoryCredentialLock({}), repo = createSqlCredentialRepo({ db, clock }), audit = createMemoryCredentialAudit({});
    const events: ObserverEvent[] = [];
    const observer = { observe(event: ObserverEvent) { events.push(event); } };
    const service = createCredentialService({ repo, sealer, keyring, locks, audit, clock, oauth: createMemoryOAuthClient({}) });
    const integrations = createIntegrations({ repo, sealer, locks, audit, service, db, observer, oauthProviders: new Map(), broker: createCredentialBroker({ repo, sealer, locks, audit }) });
    const frontend = createFrontendSessions({ clock, ids, schedule, randomToken: () => 'fixture-binding', surfaceExchanges,
        authorize: () => ({ ok: true, value: undefined }), disconnected: async args => { await tools.cancel(args); } });
    const definition = createCliProviderKeyTool({ integrations, frontend, surfaceExchanges, runtimeIds: async () => ['opencode'],
        inventory: async () => ({ ok: true, value: { runtimes: [runtime({ runtimeId: 'opencode' }), runtime({ runtimeId: 'undeclared' })], launches: [] } }) });
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const operations = createMemoryToolOperationStore({});
    const tools = createOmTools({ definitions: async () => ({ ok: true, value: [definition] }), confirmations, clock, observer, store: operations, authorize: () => ({ ok: true, value: undefined }) });
    const attached = await frontend.handle({ context: owner, request: { method: 'GET', path: '/api/frontend-sessions/stream', query: { capabilities: 'page.find_elements' } } });
    const stream = attached.stream!.chunks[Symbol.asyncIterator]();
    async function next() { return JSON.parse(new TextDecoder().decode((await stream.next()).value).slice(6).trim()); }
    const attachment = await next();
    frontend.bindRun({ context: agent, runId: 'run', expiresAt: 601000, frontendSessionId: attachment.sessionId, frontendBindToken: attachment.bindToken });
    await next();
    const read = (body: { agentId: string; names: string[] }, { authorized = true, method = 'POST' as 'GET' | 'POST' } = {}) => handleSavedCliKeys({ integrations, context: owner, authorized: () => authorized,
        request: { method, path: '/api/agent/v1/cli-provider-keys', body } });
    const answer = (params: Record<string, unknown>) => frontend.handle({ context: owner, request: { method: 'POST', path: '/api/frontend-sessions/mcp-ui/tool-calls', body: { toolName: definition.name, params } } });
    return { tools, native, events, operations, next, read, answer, queries,
        async dispose() { await tools.cancel({ context: owner, runId: 'run' }); await frontend.dispose({}); await tools.dispose({}); native.close(); } };
}

it('saves the key from the card sealed, returns metadata only, and only the helper reads it back', async () => {
    const f = await fixture();
    try {
        expect(await f.tools.dispatch({ context: agent, call: { name: 'credential_save', input: call, operationId: 'operation' } }))
            .toEqual({ ok: true, value: { status: 'pending', operationId: 'operation' } });
        const frame = await f.next();
        expect(JSON.stringify(frame)).toContain('Save key');
        const exchange = JSON.stringify(frame.resource).match(/id-\d+/)![0];
        expect((await f.answer({ __exchangeId: exchange, key: ' ' + fake + '\n' })).status).toBe(202);
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' }))
            .toMatchObject({ value: { status: 'completed', output: { saved: true, agentId: 'opencode', providerId: 'google' } } }));
        const outcome = await f.next();
        const rows = f.native.prepare('SELECT * FROM om_credential_connection').all();
        expect(rows).toHaveLength(1);
        expect(JSON.stringify([frame, outcome, rows, f.events, await f.operations.loadOpen({ scope: owner.scope }),
            await f.tools.operation({ context: owner, operationId: 'operation' })])).not.toContain(fake);
        expect(await f.read({ agentId: 'opencode', names: [envName] })).toEqual({ status: 200, body: { ok: true, value: { values: { [envName]: fake } } } });
        expect(await f.read({ agentId: 'codex', names: [envName] })).toEqual({ status: 200, body: { ok: true, value: { values: {} } } });
        expect((await f.read({ agentId: 'opencode', names: [envName] }, { authorized: false })).status).toBe(401);
        expect((await f.read({ agentId: 'opencode', names: ['DATABASE_URL'] })).status).toBe(400);
        expect((await f.read({ agentId: 'opencode', names: [envName] }, { method: 'GET' })).status).toBe(400);
        expect(JSON.stringify(f.events)).not.toContain(fake);
    } finally { await f.dispose(); }
});

it('names the valid targets for an undeclared CLI and never takes a key from the model', async () => {
    const f = await fixture();
    try {
        const refused = await f.tools.dispatch({ context: agent, call: { name: 'credential_save', input: { ...call, key: fake }, operationId: 'secret' } });
        expect(refused).toMatchObject({ ok: false });
        await f.tools.dispatch({ context: agent, call: { name: 'credential_save', input: { ...call, target: 'undeclared/google' }, operationId: 'unknown' } });
        await vi.waitFor(async () => expect(JSON.stringify(await f.tools.operation({ context: owner, operationId: 'unknown' }))).toContain('opencode/google'));
        expect(f.native.prepare('SELECT * FROM om_credential_connection').all()).toEqual([]);
    } finally { await f.dispose(); }
});

const catalogNames = ({ count }: { count: number }) => Array.from({ length: count }, (_, index) => 'FIXTURE_PROVIDER_' + index + '_API_KEY');

it('saves each filled field of a provider that needs several, and leaves the empty ones out', async () => {
    const f = await fixture();
    try {
        await f.tools.dispatch({ context: agent, call: { name: 'credential_save', input: { ...call, target: 'opencode/amazon-bedrock' }, operationId: 'cloud' } });
        const exchange = JSON.stringify((await f.next()).resource).match(/id-\d+/)![0];
        expect((await f.answer({ __exchangeId: exchange, AWS_ACCESS_KEY_ID: fake + '-id', AWS_SECRET_ACCESS_KEY: fake, AWS_REGION: 'fixture-region', AWS_BEARER_TOKEN_BEDROCK: '' })).status).toBe(202);
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'cloud' })).toMatchObject({ value: { status: 'completed', output: { saved: true } } }));
        const names = ['AWS_BEARER_TOKEN_BEDROCK', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'AWS_REGION'];
        expect(await f.read({ agentId: 'opencode', names })).toEqual({ status: 200, body: { ok: true, value: { values: {
            AWS_ACCESS_KEY_ID: fake + '-id', AWS_SECRET_ACCESS_KEY: fake, AWS_REGION: 'fixture-region' } } } });
        expect(JSON.stringify(f.events)).not.toContain(fake);
    } finally { await f.dispose(); }
});

it('looks up a few hundred names with one database query', async () => {
    const f = await fixture();
    try {
        f.queries.length = 0;
        expect(await f.read({ agentId: 'opencode', names: catalogNames({ count: 318 }) })).toEqual({ status: 200, body: { ok: true, value: { values: {} } } });
        expect(f.queries).toHaveLength(1);
    } finally { await f.dispose(); }
});
