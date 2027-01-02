/** Connection cards use fixture values only; no vendor calls or live credentials. */
import { toolFailureDetailSchema } from '@open-marketing/contracts';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { createSurfaceExchangeStore } from '@jini-ai/daemon/surface-exchanges';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { handleIntegrationRequest } from '../src/inbound/integrations.js';
import { handleOwnerRequest } from '../src/inbound/owner.js';
import { createMemorySafetyRepo, createMemoryConfirmationExchange } from '@open-marketing/safety';
import { connectCredentialToken, createAesGcmSecretSealer, createCredentialBroker, createCredentialKeyring, createCredentialService,
    createMemoryCredentialAudit, createMemoryCredentialLock, createMemoryOAuthClient, createSqlCredentialRepo } from '@open-marketing/credentials';
import type { CredentialSqlPort } from '@open-marketing/credentials';
import type { CallContext, CredentialCard, ObserverEvent } from '@open-marketing/contracts';
import { createIntegrations } from '../src/integrations.js';
import { createIntegrationConnectionCard, createTokenPaste, connectionCardForm } from '../src/integration-connection-card.js';
import { parseCredentialCardManifest } from '../src/integration-credential-cards.js';
import { hostOverlaySchema, projectHostManifest } from '../src/composition/agent-plugin-overlay.js';
import { createFrontendSessions } from '../src/inbound/frontend.js';
import { createOmTools } from '../src/om-tools.js';
import { createMemoryToolOperationStore } from '../src/tool-operations.js';

const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace', runId: 'run' };
const agent: CallContext = { ...owner, principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' } };
const card: CredentialCard = { pluginId: 'fixture-plugin', target: 'fixture-token', saveTarget: 'fixture-plugin', actionSupported: true,
    title: 'Connect fixture', label: 'Fixture', category: 'Fixture', intro: 'Save a fixture token.', usedFor: [], helpUrl: 'https://fixture.example/help',
    helpLabel: 'Help', baseUrl: 'https://fixture.example', saveKind: 'api-key', secretFields: [{ name: 'token', label: 'Token', required: true }] };
const input = { pluginId: card.pluginId, target: card.target };
const fakeToken = 'fixture-only-token-never-live';

async function fixture(required: { unreadable?: boolean; attach?: boolean; saveKind?: CredentialCard['saveKind']; card?: CredentialCard } = {}) {
    let sequence = 0; let now = 1000;
    const timers = new Set<{ delayMs: number; callback(): void }>();
    const schedule = (timer: { delayMs: number; callback(): void }) => { timers.add(timer); return () => { timers.delete(timer); }; };
    const clock = { now: () => now }, ids = { next: () => 'id-' + ++sequence };
    const store = createSurfaceExchangeStore({ scheduler: { schedule }, clock: { nowMs: clock.now }, idGenerator: { newId: ids.next }, defaultChannel: 'mcp-ui' }, { idleTtlMs: 300000, maxLifetimeMs: 300000 });
    const native = new Database(':memory:');
    native.exec(readFileSync(new URL('../../../features/credentials/migrations/0001_credentials.sql', import.meta.url), 'utf8'));
    const db: CredentialSqlPort = { async query<Row extends Record<string, unknown>>(query: { text: string; values?: unknown[] }) {
        const statement = native.prepare(query.text), values = Object.fromEntries((query.values ?? []).map((entry, index) => [String(index + 1), entry]));
        const rows = statement.reader ? statement.all(values) as Row[] : [];
        return { rows, rowCount: statement.reader ? rows.length : statement.run(values).changes };
    } };
    const keyring = createCredentialKeyring({ loadMaster: async () => ({ ok: true, value: new Uint8Array(32).fill(9) }) });
    const sealer = createAesGcmSecretSealer({ keyring, configuration: { hkdfSalt: 'fixture-connection-salt-v1', envVarName: 'FIXTURE_KEY', keyFilePath: '/fixture/key' }, randomBytes: ({ size }) => new Uint8Array(size).fill(++sequence) });
    const locks = createMemoryCredentialLock({}), repo = createSqlCredentialRepo({ db, clock }), audit = createMemoryCredentialAudit({});
    const events: ObserverEvent[] = [];
    const observer = { observe(event: ObserverEvent) { events.push(event); } };
    const service = createCredentialService({ repo, sealer, keyring, locks, audit, clock, oauth: createMemoryOAuthClient({}) });
    const declared = required.card ?? (required.saveKind === 'oauth-client' ? { ...card, saveKind: required.saveKind, fields: [{ name: 'clientId', label: 'Client ID', type: 'string' as const, required: true }], secretFields: [{ name: 'clientSecret', label: 'Client secret', required: true }] } : { ...card, saveKind: required.saveKind ?? card.saveKind });
    if (!required.card && required.saveKind === 'plugin-secret') declared.secretFields = [{ name: 'token', label: 'Token', required: true }, { name: 'extra', label: 'Extra secret', required: true }];
    const readCredentialCards = async () => required.unreadable
        ? { ok: false as const, error: { code: 'unavailable' as const, message: fakeToken, retryable: false } }
        : ({ ok: true as const, value: { pluginId: declared.pluginId, credentialCards: [declared], credentialAssets: {} } });
    const integrations = createIntegrations({ repo, sealer, locks, audit, service, db, observer, readCredentialCards, oauthProviders: new Map(), broker: createCredentialBroker({ repo, sealer, locks, audit }) });
    const enabled: unknown[] = [];
    const frontend = createFrontendSessions({ clock, ids, schedule, randomToken: () => 'fixture-binding', surfaceExchanges: store,
        authorize: () => ({ ok: true, value: undefined }), disconnected: async args => { await tools.cancel(args); } });
    const definition = createIntegrationConnectionCard({ ids, integrations, frontend, surfaceExchanges: store, readCredentialCards,
        addons: { async setEnabled(args) { enabled.push(args); return { ok: true, value: { kind: 'agent-plugin', id: args.request.id, name: 'Fixture', description: '', version: '1', enabled: true, bundled: true, revision: 'a'.repeat(64), installedAt: 1000, updatedAt: 1000 } }; } } });
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const operations = createMemoryToolOperationStore({});
    const tools = createOmTools({ definitions: async () => ({ ok: true, value: [definition] }), confirmations, clock, observer, store: operations, authorize: () => ({ ok: true, value: undefined }) });
    let stream: AsyncIterator<Uint8Array> | undefined;
    async function next() {
        const frame = await stream!.next();
        return JSON.parse(new TextDecoder().decode(frame.value).slice(6).trim());
    }
    if (required.attach !== false) {
        const attached = await frontend.handle({ context: owner, request: { method: 'GET', path: '/api/frontend-sessions/stream', query: { capabilities: 'page.find_elements' } } });
        stream = attached.stream!.chunks[Symbol.asyncIterator]();
        const attachment = await next();
        expect(frontend.bindRun({ context: agent, conversationId: 'first', runId: 'run', expiresAt: 601000, frontendSessionId: attachment.sessionId, frontendBindToken: attachment.bindToken })).toMatchObject({ ok: true });
        await next();
    }
    const answer = (params: Record<string, unknown>, context = owner) => frontend.handle({ context, request: { method: 'POST', path: '/api/frontend-sessions/mcp-ui/tool-calls', body: { toolName: definition.name, params } } });
    async function start(request: { pluginId: string; target: string } = input) {
        const controller = new AbortController();
        const result = await tools.dispatch({ context: agent, call: { name: definition.name, input: request, operationId: 'operation' }, signal: controller.signal });
        controller.abort(); // Agent HTTP request ends; the human wait must survive.
        expect(result).toEqual({ ok: true, value: { status: 'pending', operationId: 'operation' } });
        expect(await tools.card({ context: owner, operationId: 'operation' })).toEqual({ ok: true, value: null });
        return next();
    }
    return { tools, frontend, confirmations, clock, ids, native, events, enabled, integrations, operations, timers, next, start, answer, readCredentialCards, audit,
        credentialStore: { repo, sealer, locks, audit },
        expire() { now += 300001; for (const timer of [...timers]) if (timer.delayMs === 300000) timer.callback(); },
        async dispose() { await tools.cancel({ context: owner, runId: 'run' }); await frontend.dispose({}); await tools.dispose({}); native.close(); } };
}
function exchangeId(required: { frame: { resource: unknown } }): string {
    const match = JSON.stringify(required.frame.resource).match(/id-\d+/g);
    if (!match) throw new Error('Expected exchange id');
    return match[0];
}
/** The installed Workspace declaration read exactly as the server reads it: registry payload plus host overlay. */
function workspaceCards(): CredentialCard[] {
    const resolve = createRequire(import.meta.url).resolve;
    const manifest = JSON.parse(readFileSync(resolve('@jini-ai/agent-plugins/google-workspace'), 'utf8'));
    const overlay = hostOverlaySchema.parse(JSON.parse(readFileSync(new URL('../../../content/agent-plugins/google-workspace/host-overlay.json', import.meta.url), 'utf8')));
    const projected = projectHostManifest({ manifest, overlay });
    const { credentialCards: [signIn, client] } = manifest.extensions.jini ?? manifest.extensions.tovu;
    const { fields, ownedApiLabel, ...clientMetadata } = client;
    expect(fields).toBeDefined();
    expect(ownedApiLabel).toBeDefined();
    expect(projected).toMatchObject({ extensions: { 'io.github.ainsep.openmarketing': {
        credentialCards: [
            { ...signIn, helpUrl: overlay.cardUrls?.[signIn.target]?.helpUrl, permissions: [signIn.permissions.slice(0, 120)] },
            { ...clientMetadata, saveKind: 'oauth-client', baseUrl: overlay.cardUrls?.[client.target]?.baseUrl,
                ...overlay.cardFields?.[client.target] },
        ],
    } } });
    const parsed = parseCredentialCardManifest({ raw: JSON.stringify(projected), pluginId: 'google-workspace' });
    if (!parsed.ok) throw new Error('Workspace credential declarations did not parse');
    return parsed.value.credentialCards;
}
it('saves the Workspace OAuth client card built from its real manifest', async () => {
    const cards = workspaceCards();
    expect(cards.map(({ saveKind }) => saveKind).sort()).toEqual(['oauth', 'oauth-client']);
    const client = cards.find(({ saveKind }) => saveKind === 'oauth-client')!;
    const f = await fixture({ card: client });
    try {
        const frame = await f.start({ pluginId: client.pluginId, target: client.target });
        expect(frame.type).toBe('mcp-ui');
        expect(JSON.stringify(frame)).toContain('Save and enable plugin');
        expect((await f.answer({ __exchangeId: exchangeId({ frame }), clientId: 'fixture-client-id', clientSecret: fakeToken })).status).toBe(202);
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({ value: { status: 'completed', output: { status: 'saved, unverified', connectionId: 'oauth-client.google-workspace' } } }));
        expect(f.enabled).toEqual([{ context: owner, request: { kind: 'agent-plugin', id: 'google-workspace', enabled: true } }]);
        expect(await f.credentialStore.repo.get({ context: owner, connectionId: 'oauth-client.google-workspace' })).toMatchObject({
            ok: true, value: { pluginId: 'google-workspace', connectionId: 'oauth-client.google-workspace', status: 'connected' },
        });
    } finally { await f.dispose(); }
});
it('binds a second conversation during a pending form without redirecting its answer', async () => {
    const f = await fixture();
    try {
        const frame = await f.start();
        const second = { ...owner, runId: 'second-run' };
        expect(f.frontend.bindRun({ context: second, runId: second.runId, conversationId: 'second', expiresAt: 601000,
            frontendSessionId: frame.frontendSessionId, frontendBindToken: 'fixture-binding' })).toEqual({ ok: true, value: undefined });
        expect(await f.next()).toMatchObject({ type: 'bound', runId: second.runId });
        expect((await f.answer({ __exchangeId: exchangeId({ frame }), token: fakeToken })).status).toBe(202);
        expect(await f.next()).toMatchObject({ type: 'mcp-ui', runId: 'run' });
    } finally { await f.dispose(); }
});
it('saves sealed, enables the plugin, returns metadata only and keeps the request detached', async () => {
    const f = await fixture();
    try {
        const frame = await f.start();
        expect(frame.type).toBe('mcp-ui');
        expect(JSON.stringify(frame)).toContain('Save and enable plugin');
        expect((await f.answer({ __exchangeId: exchangeId({ frame }), token: fakeToken })).status).toBe(202);
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({ value: { status: 'completed', output: { status: 'saved, unverified', connectionId: card.target } } }));
        expect(f.enabled).toHaveLength(1);
        expect(await f.integrations.access({ context: { ...owner, principal: { kind: 'service', serviceId: 'fixture' } }, pluginId: card.pluginId, connectionId: card.target })).toMatchObject({ value: { accessToken: fakeToken } });
        const outcome = await f.next();
        const snapshot = await f.operations.loadOpen({ scope: owner.scope });
        expect(JSON.stringify([frame, outcome, snapshot, f.events, f.native.prepare('SELECT * FROM om_credential_connection').all()])).not.toContain(fakeToken);
    } finally { await f.dispose(); }
});
it.each([false, true])('requires an explicit exchange id and refuses typed answers (id=%s)', async withId => {
    const f = await fixture();
    try {
        const frame = await f.start();
        expect((await f.answer({ ...(withId ? { __exchangeId: exchangeId({ frame }) } : {}), __typedAnswer: 'x', token: 'attacker' })).status).toBe(400);
        expect((await f.answer({ token: 'attacker' })).status).toBe(400);
        expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({ value: { status: 'pending' } });
        expect(f.native.prepare('SELECT * FROM om_credential_connection').all()).toEqual([]);
        expect((await f.answer({ __exchangeId: exchangeId({ frame }), __dismissed: true })).status).toBe(202);
    } finally { await f.dispose(); }
});
it('refuses a different owner and agent answers, then allows the owner to cancel', async () => {
    const f = await fixture();
    try {
        const frame = await f.start(), params = { __exchangeId: exchangeId({ frame }), token: fakeToken };
        expect((await f.answer(params, { ...owner, scope: { ...owner.scope, ownerId: 'other' }, principal: { kind: 'owner', ownerId: 'other' } })).status).toBe(403);
        expect((await f.answer(params, agent)).status).toBe(403);
        expect((await f.answer({ __exchangeId: exchangeId({ frame }), __dismissed: true })).status).toBe(202);
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({ value: { status: 'completed', output: { status: 'cancelled' } } }));
        expect(f.enabled).toEqual([]);
    } finally { await f.dispose(); }
});
it('binds a card callback to the MCP UI channel independently of the store default', async () => {
    const schedule = () => () => {};
    const clock = { now: () => 1000 };
    let sequence = 0;
    const ids = { next: () => 'channel-fixture-' + ++sequence };
    const store = createSurfaceExchangeStore({ scheduler: { schedule }, clock: { nowMs: clock.now }, idGenerator: { newId: ids.next }, defaultChannel: 'a2ui' });
    const frontend = createFrontendSessions({ clock, ids, schedule, surfaceExchanges: store, randomToken: () => 'fixture-binding',
        authorize: () => ({ ok: true, value: undefined }), async disconnected() {} });
    const binding = { toolId: 'fixture-tool', principalId: owner.scope.ownerId };
    const otherChannel = store.open({ binding, async emit() {} });
    const mcpUi = store.open({ binding: { ...binding, channel: 'mcp-ui' }, async emit() {} });
    const answer = ({ id }: { id: string }) => frontend.handle({ context: owner, request: { method: 'POST',
        path: '/api/frontend-sessions/mcp-ui/tool-calls', body: { toolName: binding.toolId, params: { __exchangeId: id } } } });
    try {
        expect(await answer(otherChannel)).toEqual({ status: 403, body: { error: 'Card is unavailable for this owner and tool' } });
        expect(await answer(mcpUi)).toEqual({ status: 202, body: { delivered: true } });
    } finally { otherChannel.close({}); mcpUi.close({}); await frontend.dispose({}); }
});
it.each(['expiry', 'abort'] as const)('settles on %s without saving', async reason => {
    const f = await fixture();
    try {
        await f.start();
        if (reason === 'expiry') f.expire();
        else await f.tools.cancel({ context: owner, runId: 'run' });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).not.toMatchObject({ value: { status: 'pending' } }));
        expect(f.enabled).toEqual([]);
        expect(f.native.prepare('SELECT * FROM om_credential_connection').all()).toEqual([]);
    } finally { await f.dispose(); }
});
it('fails closed without a frontend and refuses secret-bearing model input', async () => {
    const f = await fixture({ attach: false });
    try {
        expect(await f.tools.dispatch({ context: agent, call: { name: 'integrations_request_connection', input: { ...input, token: fakeToken }, operationId: 'invalid' } })).toMatchObject({ ok: false });
        await f.tools.dispatch({ context: agent, call: { name: 'integrations_request_connection', input, operationId: 'operation' } });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).not.toMatchObject({ value: { status: 'pending' } }));
        expect(f.enabled).toEqual([]);
    } finally { await f.dispose(); }
});
it('maps declared integer and password fields without defaults', () => {
    const form = connectionCardForm({ card: { ...card, saveKind: 'app-credentials', fields: [{ name: 'expiresAt', label: 'Expiry', type: 'integer' }] } });
    expect(form.fields).toMatchObject([{ kind: 'number', step: 1, integer: true }, { kind: 'string', secret: true }]);
    expect(form.fields.every(field => !('value' in field))).toBe(true);
});
it('keeps an attached stream alive while a later run binding is still live', async () => {
    const f = await fixture();
    try {
        f.expire();
        // The attachment is five minutes old, but this run still has five minutes left.
        expect(f.frontend.actionContext({ context: owner, runId: 'run', frontendSessionId: 'id-1' })).toMatchObject({ ok: true });
    } finally { await f.dispose(); }
});
it('stores declared app credentials as structured sealed values', async () => {
    const f = await fixture({ saveKind: 'app-credentials' });
    try {
        const frame = await f.start();
        expect((await f.answer({ __exchangeId: exchangeId({ frame }), token: fakeToken })).status).toBe(202);
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({ value: { output: { status: 'saved, unverified' } } }));
        expect(await f.integrations.access({ context: { ...owner, principal: { kind: 'service', serviceId: 'fixture' } }, pluginId: card.pluginId, connectionId: card.target })).toMatchObject({ value: { accessToken: JSON.stringify({ token: fakeToken }) } });
    } finally { await f.dispose(); }
});

it('redacts direct owner run prompts before dispatch', async () => {
    const f = await fixture({ attach: false });
    const prompts: string[] = [];
    const token = 'sk-proj-' + 'aB9xY7'.repeat(12);
    try {
        const response = await handleOwnerRequest({ context: owner, request: { method: 'POST', path: '/api/runs', body: { prompt: 'My API key: ' + token } },
            services: { campaigns: createMemoryCampaignRepo({}), confirmations: f.confirmations,
                safety: createMemorySafetyRepo({ clock: f.clock, ids: f.ids, ownerTimezone: 'UTC' }),
                runs: { async start(input) { prompts.push(input.prompt); return { ok: true, value: { runId: 'run', status: 'pending', expiresAt: 301000 } }; },
                    async cancel() { return { ok: true, value: { runId: 'run', status: 'cancelled' } }; },
                    async events() { return { ok: true, value: { runId: 'run', status: 'running', events: [] } }; } } } });
        expect(response.status).toBe(200);
        expect(prompts).toHaveLength(1);
        expect(JSON.stringify([prompts, response, f.events])).not.toContain(token);
    } finally { await f.dispose(); }
});

it('keeps readable prefixed IDs in direct owner run prompts but still removes keys', async () => {
    const f = await fixture({ attach: false });
    const prompts: string[] = [];
    const id = 'neutral-campaign-' + '0123456789abcdef'.repeat(2) + '01234567', key = 'sk-proj-' + 'aB9xY7qZ'.repeat(6);
    try {
        const services = { campaigns: createMemoryCampaignRepo({}), confirmations: f.confirmations,
            safety: createMemorySafetyRepo({ clock: f.clock, ids: f.ids, ownerTimezone: 'UTC' }),
            runs: { async start(input: { prompt: string }) { prompts.push(input.prompt); return { ok: true as const, value: { runId: 'run', status: 'pending' as const, expiresAt: 301000 } }; },
                async cancel() { return { ok: true as const, value: { runId: 'run', status: 'cancelled' as const } }; },
                async events() { return { ok: true as const, value: { runId: 'run', status: 'running' as const, events: [] } }; } } };
        await handleOwnerRequest({ context: owner, request: { method: 'POST', path: '/api/runs', body: { prompt: 'Open ' + id + ' with ' + key } }, services });
        await handleOwnerRequest({ context: owner, request: { method: 'POST', path: '/api/runs', body: { prompt: 'api_key=' + id } }, services });
        expect(prompts[0]).toContain(id); expect(prompts[0]).not.toContain(key);
        expect(prompts[1]).not.toContain(id);
    } finally { await f.dispose(); }
});
it('saves an OAuth client through its existing purpose-bound sealed ingress', async () => {
    const f = await fixture({ saveKind: 'oauth-client' });
    try {
        const frame = await f.start();
        expect((await f.answer({ __exchangeId: exchangeId({ frame }), clientId: 'fixture-client', clientSecret: fakeToken })).status).toBe(202);
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({ value: { output: { status: 'saved, unverified', connectionId: 'oauth-client.' + card.pluginId } } }));
        expect(f.native.prepare('SELECT connection_id FROM om_credential_connection').all()).toEqual([{ connection_id: 'oauth-client.' + card.pluginId }]);
        expect(f.enabled).toHaveLength(1);
        expect(JSON.stringify([await f.operations.loadOpen({ scope: owner.scope }), f.events, f.native.prepare('SELECT * FROM om_credential_connection').all()])).not.toContain(fakeToken);
    } finally { await f.dispose(); }
});

function pasteFixture(required: { fixture: Awaited<ReturnType<typeof fixture>>; ambiguous?: boolean; fail?: boolean }) {
    const f = required.fixture;
    const tokenCard = { ...card, tokenPattern: '^fixture[A-Za-z0-9]{60,}$' };
    return createTokenPaste({ ids: f.ids, integrations: required.fail ? { ...f.integrations, async connect() { throw new Error('fixture' + 'A'.repeat(60)); } } : f.integrations,
        readCredentialCards: async () => ({ ok: true, value: { pluginId: card.pluginId, credentialAssets: {},
            credentialCards: required.ambiguous ? [tokenCard, { ...tokenCard, target: 'another-token' }] : [tokenCard] } }),
        addons: { async list() { return { ok: true, value: { items: [{ kind: 'agent-plugin', id: card.pluginId, name: 'Fixture', description: '', version: '1', enabled: false, revision: 'revision' }], cursor: null } }; },
            async setEnabled(args) { f.enabled.push(args); return { ok: true, value: { kind: 'agent-plugin', id: card.pluginId, name: 'Fixture', description: '', version: '1', enabled: true, revision: 'revision' } }; } } });
}
it('owner token paste seals once, enables and removes the token without emitting it', async () => {
    const f = await fixture({ attach: false }), token = 'fixture' + 'A'.repeat(60);
    try {
        const tokenPaste = pasteFixture({ fixture: f });
        const result = await handleIntegrationRequest({ context: owner, integrations: f.integrations, services: { tokenPaste },
            request: { method: 'POST', path: '/api/addons/v1/integrations/token-paste', body: { text: 'Check\n' + token + ' please' } } });
        expect(result).toMatchObject({ status: 200, headers: { 'cache-control': 'no-store' }, body: { value: { status: 'saved', pluginId: card.pluginId, title: card.title, target: card.target, text: 'Check\n please' } } });
        expect(f.enabled).toHaveLength(1);
        expect(await f.integrations.access({ context: { ...owner, principal: { kind: 'service', serviceId: 'fixture' } }, pluginId: card.pluginId, connectionId: card.target })).toMatchObject({ value: { accessToken: token } });
        expect(JSON.stringify([result, f.events, f.audit.entries({}), await f.operations.loadOpen({ scope: owner.scope }), f.native.prepare('SELECT * FROM om_credential_connection').all()])).not.toContain(token);
    } finally { await f.dispose(); }
});
it('token paste rejects non-owners before lazy body access and never saves ambiguous or unmatched text', async () => {
    const f = await fixture({ attach: false }), text = 'fixture' + 'A'.repeat(60), readBody = vi.fn();
    try {
        const tokenPaste = pasteFixture({ fixture: f, ambiguous: true });
        for (const context of [agent, { ...owner, principal: { kind: 'owner' as const, ownerId: 'other' } }]) {
            expect(await handleIntegrationRequest({ context, integrations: f.integrations, services: { tokenPaste }, request: { method: 'POST', path: '/api/addons/v1/integrations/token-paste', readBody } })).toMatchObject({ status: 403 });
        }
        expect(readBody).not.toHaveBeenCalled();
        expect(await tokenPaste({ context: owner, request: { text } })).toEqual({ ok: true, value: { status: 'ambiguous' } });
        expect(await tokenPaste({ context: owner, request: { text: 'unrecognized-token' } })).toEqual({ ok: true, value: { status: 'no-match' } });
        expect(await pasteFixture({ fixture: f })({ context: owner, request: { text: text + ' fixture' + 'B'.repeat(60) } })).toEqual({ ok: true, value: { status: 'ambiguous' } });
        expect(await pasteFixture({ fixture: f })({ context: owner, request: { text: text + ' ' + text } })).toEqual({ ok: true, value: { status: 'ambiguous' } });
        expect(f.enabled).toEqual([]); expect(f.native.prepare('SELECT * FROM om_credential_connection').all()).toEqual([]);
    } finally { await f.dispose(); }
});
it('token paste skips a plugin whose cards cannot be read and still checks the others', async () => {
    const f = await fixture({ attach: false }), token = 'fixture' + 'A'.repeat(60);
    const plugin = ({ id }: { id: string }) => ({ kind: 'agent-plugin' as const, id, name: id, description: '', version: '1', enabled: true, revision: 'revision' });
    const tokenPaste = createTokenPaste({ ids: f.ids, integrations: f.integrations,
        readCredentialCards: async ({ pluginId }) => pluginId === 'broken-plugin'
            ? { ok: false, error: { code: 'invalid_input', message: 'Invalid cards', retryable: false } }
            : { ok: true, value: { pluginId, credentialAssets: {}, credentialCards: [{ ...card, tokenPattern: '^fixture[A-Za-z0-9]{60,}$' }] } },
        addons: { async list() { return { ok: true, value: { items: [plugin({ id: 'broken-plugin' }), plugin({ id: card.pluginId })], cursor: null } }; },
            async setEnabled(args) { f.enabled.push(args); return { ok: true, value: plugin({ id: card.pluginId }) }; } } });
    try {
        expect(await tokenPaste({ context: owner, request: { text: 'Read /Users/someone/Documents/reports/2026/december/summary.md' } })).toEqual({ ok: true, value: { status: 'no-match' } });
        expect(f.enabled).toEqual([]);
        expect(await tokenPaste({ context: owner, request: { text: token } })).toMatchObject({ ok: true, value: { status: 'saved', pluginId: card.pluginId } });
    } finally { await f.dispose(); }
});
it('token paste refuses oversized input and redacts save and body-reader errors', async () => {
    const f = await fixture({ attach: false }), token = 'fixture' + 'A'.repeat(60);
    try {
        const tokenPaste = pasteFixture({ fixture: f, fail: true });
        const results = [await tokenPaste({ context: owner, request: { text: token } }), await tokenPaste({ context: owner, request: { text: 'x'.repeat(65537) } }),
            await handleIntegrationRequest({ context: owner, integrations: f.integrations, services: { tokenPaste }, request: { method: 'POST', path: '/api/addons/v1/integrations/token-paste', async readBody() { throw new Error(token); } } })];
        expect(results).toMatchObject([{ ok: false }, { ok: false }, { status: 400 }]);
        expect(JSON.stringify([results, f.events])).not.toContain(token); expect(f.enabled).toEqual([]);
    } finally { await f.dispose(); }
});

it('saves a token copied across wrapped lines and never echoes any piece of it', async () => {
    for (const split of ['\n', '\r\n', ' \n  ', ' ']) {
        const f = await fixture({ attach: false }), token = 'fixture' + 'Ab3'.repeat(24), head = token.slice(0, 30), tail = token.slice(30);
        try {
            const result = await pasteFixture({ fixture: f })({ context: owner, request: { text: head + split + tail } });
            expect(result).toMatchObject({ ok: true, value: { status: 'saved', text: '' } });
            expect(f.enabled).toHaveLength(1);
            expect(await f.integrations.access({ context: { ...owner, principal: { kind: 'service', serviceId: 'fixture' } }, pluginId: card.pluginId, connectionId: card.target })).toMatchObject({ value: { accessToken: token } });
            expect(JSON.stringify([result, f.events, f.audit.entries({})])).not.toContain(head);
            expect(JSON.stringify([result, f.events, f.audit.entries({})])).not.toContain(tail);
        } finally { await f.dispose(); }
    }
});
it('keeps the words around a wrapped token and drops only the token', async () => {
    const f = await fixture({ attach: false }), token = 'fixture' + 'Ab3'.repeat(24);
    try {
        const result = await pasteFixture({ fixture: f })({ context: owner, request: { text: 'please check this\n' + token.slice(0, 30) + '\n' + token.slice(30) + '\nthanks a lot' } });
        expect(result).toMatchObject({ ok: true, value: { status: 'saved', text: 'please check this\n\nthanks a lot' } });
    } finally { await f.dispose(); }
});
it('never joins prose into a token, and never saves half of a cut token', async () => {
    const f = await fixture({ attach: false }), token = 'fixture' + 'Ab3'.repeat(24);
    try {
        const paste = pasteFixture({ fixture: f });
        const prose = 'fixture ' + 'word '.repeat(20);
        expect(await paste({ context: owner, request: { text: prose } })).toEqual({ ok: true, value: { status: 'no-match' } });
        expect(await paste({ context: owner, request: { text: token.slice(0, 30) + '\nplus-some!text\n' + token.slice(30) } })).toEqual({ ok: true, value: { status: 'no-match' } });
        expect(await paste({ context: owner, request: { text: token + '\n' + 'Cd4'.repeat(8) } })).toEqual({ ok: true, value: { status: 'ambiguous' } });
        expect(f.enabled).toEqual([]);
    } finally { await f.dispose(); }
});
it('still saves a whole-word token that has a word after it', async () => {
    const f = await fixture({ attach: false }), token = 'fixture' + 'A'.repeat(60);
    try {
        expect(await pasteFixture({ fixture: f })({ context: owner, request: { text: token + ' please' } })).toMatchObject({ ok: true, value: { status: 'saved', text: 'please' } });
    } finally { await f.dispose(); }
});
it('recognizes a token surrounded by punctuation without retaining it in the response or audit', async () => {
    const f = await fixture({ attach: false }), token = 'fixture' + 'A'.repeat(60);
    try {
        const result = await pasteFixture({ fixture: f })({ context: owner, request: { text: '(' + token + ')' } });
        expect(result).toMatchObject({ ok: true, value: { status: 'saved', text: '()' } });
        expect(f.enabled).toHaveLength(1);
        expect(JSON.stringify([result, f.events, f.audit.entries({})])).not.toContain(token);
    } finally { await f.dispose(); }
});

it('steers app setup to the token card when the plugin declares one', async () => {
    const credentialCards = [{ ...card, target: 'fixture-client', saveKind: 'oauth-client' }, { ...card, target: 'fixture-token', saveKind: 'api-key' }];
    const dependencies = { readCredentialCards: async () => ({ ok: true, value: { pluginId: card.pluginId, credentialCards, credentialAssets: {} } }) };
    const definition = createIntegrationConnectionCard(dependencies as unknown as Parameters<typeof createIntegrationConnectionCard>[0]);
    const refused = await definition.invoke({ context: owner, input: { pluginId: card.pluginId, target: 'fixture-client' } } as unknown as Parameters<typeof definition.invoke>[0]);
    expect(refused).toMatchObject({ ok: false, error: { message: expect.stringContaining('target fixture-token') } });
});

it('reconnects the same target with fresh authority and replaces subsequent saves', async () => {
    const f = await fixture({ attach: false });
    try {
        const paste = pasteFixture({ fixture: f });
        await paste({ context: owner, request: { text: 'fixture' + 'A'.repeat(60) } });
        await f.integrations.disconnect({ context: owner, request: { connectionId: card.target } });
        expect(await paste({ context: owner, request: { text: 'fixture' + 'A'.repeat(60) } })).toMatchObject({ ok: true, value: { status: 'saved' } });
        const rows = f.native.prepare('SELECT connection_id, status FROM om_credential_connection ORDER BY connection_id').all();
        expect(rows).toHaveLength(2);
        expect(rows).toContainEqual({ connection_id: card.target, status: 'revoked' });
        expect(await paste({ context: owner, request: { text: 'fixture' + 'A'.repeat(60) } })).toMatchObject({ ok: true, value: { status: 'saved' } });
        expect(f.native.prepare('SELECT version FROM om_credential_connection WHERE status=\'connected\'').get()).toEqual({ version: 2 });
        expect(f.native.prepare('SELECT COUNT(*) AS n FROM om_credential_connection').get()).toEqual({ n: 2 });
        expect(await f.integrations.access({ context: { ...owner, principal: { kind: 'service', serviceId: 'fixture' } }, pluginId: card.pluginId, connectionId: card.target })).toMatchObject({ ok: false });
    } finally { await f.dispose(); }
});

for (const [code, reason] of [['conflict', 'connection changed'], ['forbidden', 'permission'], ['invalid_input', 'missing or invalid'], ['unavailable', 'storage is unavailable'], ['cancelled', 'cancelled']] as const) it('shows a safe card failure reason for ' + code, async () => {
 const f = await fixture();
 f.integrations.connect = async () => ({ ok: false, error: { code, message: fakeToken, retryable: false } });
 try {
  const frame = await f.start();
  await f.answer({ __exchangeId: exchangeId({ frame }), token: fakeToken });
  await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({ value: { status: 'completed', output: { status: 'failed' } } }));
  const outcome = await f.next();
  expect(JSON.stringify(outcome)).toContain(reason);
  expect(JSON.stringify([outcome, await f.tools.operation({ context: owner, operationId: 'operation' }), f.events])).not.toContain(fakeToken);
 } finally { await f.dispose(); }
});

it('refuses a foreign plugin at the same card target', async () => {
 const f = await fixture({ attach: false });
 try {
  expect(await connectCredentialToken({ ...f.credentialStore, context: owner, pluginId: 'foreign-plugin', connectionId: card.target, plaintext: 'foreign-fixture' })).toMatchObject({ ok: true });
  expect(await pasteFixture({ fixture: f })({ context: owner, request: { text: 'fixture' + 'A'.repeat(60) } })).toMatchObject({ ok: false });
  expect(f.native.prepare('SELECT plugin_id, status FROM om_credential_connection').all()).toEqual([{ plugin_id: 'foreign-plugin', status: 'connected' }]);
 } finally { await f.dispose(); }
});

it.each([true, false])('saves only a complete declared plugin secret map (%s)', async complete => {
    const f = await fixture({ saveKind: 'plugin-secret' });
    try {
        const frame = await f.start();
        expect(JSON.stringify(frame)).toContain('Save secret');
        expect(JSON.stringify(frame)).not.toContain('Save and enable plugin');
        expect(JSON.stringify(frame)).toContain('password');
        const extra = 'fixture-extra-secret';
        await f.answer({ __exchangeId: exchangeId({ frame }), token: fakeToken, ...(complete ? { extra } : {}) });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: owner, operationId: 'operation' })).toMatchObject({
            value: { status: 'completed', output: { status: complete ? 'saved' : 'blank' } },
        }));
        const operation = await f.tools.operation({ context: owner, operationId: 'operation' });
        expect(await f.integrations.pluginSecretStatus({ context: owner, pluginId: card.pluginId })).toMatchObject({ value: { configured: complete } });
        expect(f.enabled).toEqual([]);
        expect(JSON.stringify([operation, f.events, await f.next()])).not.toMatch(/fixture-only-token|fixture-extra-secret|connectionId/);
    } finally { await f.dispose(); }
});

it('offers a declared connection target and opens it on retry in the same run', async () => {
    const f = await fixture({ saveKind: 'oauth-client' });
    try {
        await f.tools.dispatch({ context: agent, call: { name: 'integrations_request_connection', input: { ...input, target: 'wrong' }, operationId: 'wrong' } });
        await vi.waitFor(async () => {
            const result = await f.tools.operation({ context: agent, operationId: 'wrong' });
            expect(result).toMatchObject({ value: { status: 'failed', error: { message: expect.stringContaining('Call this tool again with target: ' + card.target) } } });
            if (result.ok && result.value.status === 'failed') toolFailureDetailSchema.parse(result.value.error.message);
        });
        expect(exchangeId({ frame: await f.start() })).toBeTruthy();
    } finally { await f.dispose(); }
});

it('reports an unreadable target list without exposing the storage error', async () => {
    const f = await fixture({ unreadable: true, attach: false });
    try {
        const operationId = 'unreadable';
        await f.tools.dispatch({ context: agent, call: { name: 'integrations_request_connection', input, operationId } });
        await vi.waitFor(async () => expect(await f.tools.operation({ context: agent, operationId }))
            .toMatchObject({ value: { status: 'failed', error: { message: expect.stringContaining('Connection targets unavailable') } } }));
        expect(JSON.stringify(f.events)).not.toContain(fakeToken);
    } finally { await f.dispose(); }
});
