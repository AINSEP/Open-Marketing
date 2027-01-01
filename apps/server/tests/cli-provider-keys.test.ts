/** The CLI provider-key card: sealed at rest, readable only by the helper's route. Made-up key, no vendor calls. */
import { once } from 'node:events';
import { createServer } from 'node:http';
import { credentialTools } from '../src/credential-inventory.js';
import { toolFailureDetailSchema } from '@open-marketing/contracts';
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
import { handleCliKeySave, createCliProviderKeyDeleteTool, createCliProviderKeyTool, handleSavedCliKeys } from '../src/cli-provider-keys.js';
import { createFrontendSessions } from '../src/inbound/frontend.js';
import { createOmTools } from '../src/om-tools.js';
import { createMemoryToolOperationStore } from '../src/tool-operations.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace', runId: 'run' };
const agent: CallContext = { ...owner, principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' } };
const envName = 'GOOGLE_GENERATIVE_AI_API_KEY';
// Joined at run time so no scanner reads the source as a real key.
const fake = ['made', 'up', 'provider', 'key', 'never', 'live'].join('-');
const call = { kind: 'cli-provider-key', target: 'opencode/google' };
const field = ({ envName, secret = true }: { envName: string; secret?: boolean }) => ({ envName, label: envName, secret, required: false });
const savableKeys = [{ providerId: 'google', envName, label: 'Fixture provider', helpUrl: 'https://fixture.example/keys' },
    { providerId: 'amazon-bedrock', envName: 'AWS_BEARER_TOKEN_BEDROCK', label: 'Fixture cloud', helpUrl: '', requiredOneOf: [['AWS_BEARER_TOKEN_BEDROCK'], ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']],
        fields: [field({ envName: 'AWS_BEARER_TOKEN_BEDROCK' }), field({ envName: 'AWS_ACCESS_KEY_ID' }),
            field({ envName: 'AWS_SECRET_ACCESS_KEY' }), field({ envName: 'AWS_REGION', secret: false })] }];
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
    const dependencies = { integrations, frontend, surfaceExchanges, runtimeIds: async () => ['opencode'],
        inventory: async () => ({ ok: true as const, value: { runtimes: [runtime({ runtimeId: 'opencode' }), runtime({ runtimeId: 'undeclared' })], launches: [] } }) } as const;
    const definition = createCliProviderKeyTool(dependencies);
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const operations = createMemoryToolOperationStore({});
    const remove = createCliProviderKeyDeleteTool(dependencies);
    const tools = createOmTools({ definitions: async () => ({ ok: true, value: [definition, remove] }), confirmations, clock, observer, store: operations, authorize: () => ({ ok: true, value: undefined }) });
    const attached = await frontend.handle({ context: owner, request: { method: 'GET', path: '/api/frontend-sessions/stream', query: { capabilities: 'page.find_elements' } } });
    const stream = attached.stream!.chunks[Symbol.asyncIterator]();
    async function next() { return JSON.parse(new TextDecoder().decode((await stream.next()).value).slice(6).trim()); }
    const attachment = await next();
    frontend.bindRun({ context: agent, runId: 'run', expiresAt: 601000, frontendSessionId: attachment.sessionId, frontendBindToken: attachment.bindToken });
    await next();
    const read = (body: { agentId: string; names: string[] }, { authorized = true, method = 'POST' as 'GET' | 'POST' } = {}) => handleSavedCliKeys({ integrations, context: owner, authorized: () => authorized,
        request: { method, path: '/api/agent/v1/cli-provider-keys', body } });
    const answer = (params: Record<string, unknown>) => frontend.handle({ context: owner, request: { method: 'POST', path: '/api/frontend-sessions/mcp-ui/tool-calls', body: { toolName: definition.name, params } } });
    return { repo, remove, dependencies, confirmations, tools, native, events, operations, next, read, answer, queries,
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
        await expectTargetRefusal({ tools: f.tools, operationId: 'unknown', target: call.target });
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
        const input = { target: 'opencode/amazon-bedrock' };
        const name = 'om_cli_provider_key_delete';
        expect((await f.remove.invoke({ context: owner, input })).ok).toBe(false);
        expect((await f.remove.invoke({ context: agent, input })).ok).toBe(false);
        expect(f.remove.parse({ input: { ...input, key: fake } }).ok).toBe(false);
        expect(await f.tools.dispatch({ context: agent, call: { name, input, operationId: 'remove' } })).toMatchObject({ ok: true });
        const cards = await f.confirmations.list({ context: owner, query: { limit: 10 } });
        if (!cards.ok) throw new Error('Missing approval');
        const card = cards.value.items[0]!;
        expect(JSON.stringify(card)).toContain(input.target);
        expect((await f.read({ agentId: 'opencode', names })).body).toMatchObject({ value: { values: { AWS_SECRET_ACCESS_KEY: fake } } });
        expect(await f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
            response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'remove' }))
            .toMatchObject({ value: { status: 'completed', output: { deleted: true } } }));
        expect((await f.read({ agentId: 'opencode', names })).body).toEqual({ ok: true, value: { values: {} } });
        expect(JSON.stringify(card)).not.toContain(fake);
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

it('accepts a provider key only from the owner and lists known targets without the value', async () => {
    const f = await fixture();
    try {
        const save = ({ context, target }: { context: CallContext; target: string }) => handleCliKeySave({ dependencies: f.dependencies, context,
            request: { method: 'POST', path: '/api/cli-provider-keys/save', body: { target, key: fake } } });
        expect((await save({ context: agent, target: call.target })).status).toBe(403);
        const unknown = await save({ context: owner, target: 'missing/google' });
        expect(unknown.status).toBe(400);
        expect(JSON.stringify(unknown)).toContain(call.target);
        const result = await save({ context: owner, target: call.target });
        expect(result.status).toBe(200);
        expect((await f.read({ agentId: 'opencode', names: [envName] })).body).toMatchObject({ value: { values: { [envName]: fake } } });
        expect(JSON.stringify([result, unknown, f.events])).not.toContain(fake);
    } finally { await f.dispose(); }
});

it('requests an owner card even when there is no saved key', async () => {
    const f = await fixture();
    try {
        const request = { name: 'om_cli_provider_key_delete', input: { target: call.target }, operationId: 'absent' };
        const result = await f.tools.dispatch({ context: agent, call: request });
        expect(result.ok).toBe(true);
        const cards = await f.confirmations.list({ context: owner, query: { limit: 10 } });
        if (!cards.ok) throw new Error('Missing approval');
        const [card] = cards.value.items;
        expect(card.operationId).toBe('absent');
        expect(await f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
            response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'absent' }))
            .toMatchObject({ value: { status: 'completed', output: { deleted: false } } }));
        expect(f.native.prepare('SELECT count(*) AS n FROM om_credential_connection').get()).toEqual({ n: 0 });
    } finally { await f.dispose(); }
});

it('pages CLI metadata without unsealing and probes a saved key only on explicit verification', async () => {
    const f = await fixture();
    const provider = createServer((_request, response) => { response.writeHead(401); response.end(fake); });
    try {
        provider.listen(0, '127.0.0.1');
        await once(provider, 'listening');
        const address = provider.address();
        if (!address || typeof address === 'string') throw new Error('Expected loopback address');
        const probe = vi.fn(async ({ apiKey }: { apiKey: string }) => {
            const response = await fetch('http://127.0.0.1:' + address.port, { headers: { authorization: 'Bearer ' + apiKey }, redirect: 'error' });
            return { ok: response.ok, kind: 'auth_failed', status: response.status, detail: await response.text() };
        });
        const [list, verify] = credentialTools({ keys: f.dependencies, integrations: f.dependencies.integrations, repo: f.repo,
            provider: async () => undefined, probe });
        const check = () => verify!.invoke({ context: agent, input: call });
        expect(await check()).toEqual({ ok: true, value: { status: 'missing' } });
        expect(probe).not.toHaveBeenCalled();
        expect((await handleCliKeySave({ dependencies: f.dependencies, context: owner, request: {
            method: 'POST', path: '/api/cli-provider-keys/save', body: { target: call.target, key: fake },
        } })).status).toBe(200);
        const read = vi.spyOn(f.dependencies.integrations, 'hostSecrets');
        expect(await list!.invoke({ context: agent, input: { kind: call.kind, limit: 1 } })).toEqual({
            ok: true, value: { items: [{ target: call.target, status: 'saved' }], cursor: '1' } });
        expect(await list!.invoke({ context: agent, input: { kind: call.kind, cursor: '1', limit: 1 } })).toEqual({
            ok: true, value: { items: [{ target: 'opencode/amazon-bedrock', status: 'missing' }], cursor: null } });
        expect(read).not.toHaveBeenCalled();
        expect(probe).not.toHaveBeenCalled();
        expect(await check()).toEqual({ ok: true, value: { status: 'invalid' } });
        expect(probe).toHaveBeenCalledTimes(1);
        probe.mockRejectedValueOnce(new Error(fake));
        expect(await check()).toEqual({ ok: true, value: { status: 'unavailable' } });
        probe.mockResolvedValueOnce({ ok: true, kind: 'success', status: 200, detail: fake });
        expect(await check()).toEqual({ ok: true, value: { status: 'valid' } });
        expect(JSON.stringify(f.events)).not.toContain(fake);
    } finally { provider.close(); await f.dispose(); }
});

it('returns connection references only and distinguishes absent, revoked and unsupported checks', async () => {
    const f = await fixture();
    try {
        const probe = vi.fn();
        const [list, verify] = credentialTools({ keys: f.dependencies, integrations: f.dependencies.integrations, repo: f.repo,
            provider: async () => undefined, probe });
        const check = ({ connectionId }: { connectionId: string }) => verify!.invoke({ context: agent, input: { kind: 'connection', connectionId } });
        expect(await check({ connectionId: 'unknown' })).toEqual({ ok: true, value: { status: 'missing' } });
        const insert = f.native.prepare(`INSERT INTO om_credential_connection
            (owner_id, workspace_id, connection_id, plugin_id, status, version, ciphertext, aad_digest)
            VALUES ('owner','workspace',?,'fixture',?,1,?,'digest')`);
        insert.run('first', 'connected', fake);
        insert.run('second', 'reconnect_required', fake);
        insert.run('third', 'revoked', fake);
        expect(await list!.invoke({ context: agent, input: { kind: 'connection', limit: 1 } })).toEqual({
            ok: true, value: { items: [{ pluginId: 'fixture', connectionId: 'first', status: 'saved' }], cursor: 'first' } });
        expect(await check({ connectionId: 'first' })).toEqual({ ok: true, value: { status: 'unavailable' } });
        expect(await check({ connectionId: 'second' })).toEqual({ ok: true, value: { status: 'invalid' } });
        expect(await check({ connectionId: 'third' })).toEqual({ ok: true, value: { status: 'missing' } });
        expect(probe).not.toHaveBeenCalled();
    } finally { await f.dispose(); }
});

async function expectTargetRefusal({ tools, operationId, target }: { tools: ReturnType<typeof createOmTools>; operationId: string; target: string }) {
    await vi.waitFor(async () => {
        const result = await tools.operation({ context: agent, operationId });
        expect(result).toMatchObject({ value: { status: 'failed', error: { message: expect.stringContaining(target) } } });
        if (result.ok && result.value.status === 'failed') toolFailureDetailSchema.parse(result.value.error.message);
    });
}

it('reports valid targets before delete approval', async () => {
    const f = await fixture();
    try {
        const bad = await f.tools.dispatch({ context: agent, call: { name: f.remove.name, input: { target: 'missing/provider' }, operationId: 'bad' } });
        expect(bad).toMatchObject({ ok: false, error: { message: expect.stringContaining(call.target) } });
        await expectTargetRefusal({ tools: f.tools, operationId: 'bad', target: call.target });
    } finally { await f.dispose(); }
});

it.each([{ changed: true }, { changed: false }])('distinguishes a missing target from an uncertain deletion (changed=$changed)', async ({ changed }) => {
    const f = await fixture();
    try {
        const operationId = 'remove';
        const target = 'opencode/amazon-bedrock';
        await f.tools.dispatch({ context: agent, call: { name: f.remove.name, input: { target }, operationId } });
        const cards = await f.confirmations.list({ context: owner, query: { limit: 10 } });
        if (!cards.ok) throw new Error('Missing approval');
        const card = cards.value.items[0]!;
        if (changed) vi.spyOn(f.dependencies, 'runtimeIds').mockResolvedValue(['undeclared']);
        const store = f.dependencies.integrations;
        store.hostSecrets = async ({ ids }) => ({ ok: true, value: Object.fromEntries(ids.map(id => [id, fake])) });
        let writes = 0;
        store.setHostSecret = async () => ++writes === 1 ? { ok: true, value: { configured: false } }
            : { ok: false, error: { code: 'unavailable', message: 'Fixture failure', retryable: false } };
        await f.tools.answer({ context: owner, approver: { kind: 'local_token', ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
            response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
        if (changed) await expectTargetRefusal({ tools: f.tools, operationId, target: 'undeclared/google' });
        else await vi.waitFor(async () => expect(await f.tools.operation({ context: agent, operationId })).toMatchObject({ value: { status: 'unknown' } }));
        expect(writes).toBe(changed ? 0 : 2);
    } finally { await f.dispose(); }
});

it('keeps a failed provider lookup recoverable without sharing the underlying error', async () => {
    const f = await fixture();
    try {
        vi.spyOn(f.dependencies, 'runtimeIds').mockRejectedValue(new Error(fake));
        const operationId = 'inventory';
        await f.tools.dispatch({ context: agent, call: { name: 'credential_save', input: call, operationId } });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: agent, operationId }))
            .toMatchObject({ value: { status: 'failed', error: { message: expect.stringContaining('Provider list unavailable') } } }));
        expect(JSON.stringify(f.events)).not.toContain(fake);
    } finally { await f.dispose(); }
});
