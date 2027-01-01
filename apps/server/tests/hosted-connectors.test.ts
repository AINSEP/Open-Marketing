import { migrateConnectorVault } from '../src/composition/migrations.js';
import { createMemoryConfirmationExchange } from '@open-marketing/safety';
import { createOmTools } from '../src/om-tools.js';
import { connectorCatalogDefinitions, connectorFailure } from '../src/om-tools/connectors.js';
import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { createOAuthUrlGuard } from '@jini-ai/oauth';
import type { ConnectorListing } from '@jini-ai/connectors/ports';
import { expect, it, vi } from 'vitest';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindAddonFederationSessions } from '../src/composition/addon-federation.js';
import { bindHostedConnectorFederation, bindHostedConnectors } from '../src/composition/hosted-connectors.js';
import { beginConnectorBrowserSignIn, completeConnectorBrowserSignIn } from '../src/inbound/connectors.js';

const endpoint = 'https://fixture.example';
const listing: ConnectorListing = { id: 'org.example/mail', name: 'org.example/mail', publisher: 'org.example',
    title: 'Fixture mail', description: '', transport: 'remote', remoteUrl: endpoint + '/mcp', version: '1.0.0',
    auth: 'oauth', requiredHeaders: [], verifiedPublisher: true, source: 'registry' };
const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' }, correlationId: 'trace', traceId: 'trace' };

it('stores a hosted connector, uses Jini DCR and signs in through a browser-bound callback', async () => {
    const native = new Database(':memory:');
    try {
        native.pragma('foreign_keys = ON');
        const observer = { observe: vi.fn() };
        const { kernel } = bindServerDatabase({ native, context, observer });
        await migrateConnectorVault({ kernel, clock: { now: () => 1000 } });
        native.exec(readFileSync(new URL('../migrations/0015_hosted_connectors.sql', import.meta.url), 'utf8'));
        const fetchFn = vi.fn(async ({ url }: { url: URL | Request | string }, _init?: RequestInit) => {
            const path = new URL(String(url)).pathname;
            if (path.startsWith('/.well-known/oauth-protected-resource')) return Response.json({ resource: listing.remoteUrl, authorization_servers: [endpoint] });
            if (path === '/.well-known/oauth-authorization-server') return Response.json({
                issuer: endpoint, authorization_endpoint: endpoint + '/authorize', token_endpoint: endpoint + '/token',
                registration_endpoint: endpoint + '/register', response_types_supported: ['code'], grant_types_supported: ['authorization_code', 'refresh_token'],
                token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'],
            });
            if (path === '/register') return Response.json({ client_id: 'fixture-client', token_endpoint_auth_method: 'none' }, { status: 201 });
            if (path === '/token') return Response.json({ access_token: 'fixture-token', token_type: 'Bearer', expires_in: 3600 });
            throw new Error('Unexpected fixture endpoint: ' + path);
        });
        const hosted = bindHostedConnectors({ kernel, workspaceId: 'workspace', principalId: 'owner', clock: { now: () => 1000 }, observer,
            origin: () => 'http://127.0.0.1:4100', loadKey: async () => new Uint8Array(32).fill(42),
            http: { fetchFn, guard: createOAuthUrlGuard({ assertAllowed() {} }, { allowLoopbackHttp: true }) } });
        const start = await hosted.installer.connect({ listing });
        expect(start.status).toBe('needs_auth');
        if (start.status !== 'needs_auth' || !start.authUrl) throw new Error('Expected a hosted sign-in URL');
        const binding = 'a'.repeat(64);
        const hop = await beginConnectorBrowserSignIn({ hosted, randomToken: () => binding, request: { method: 'GET', path: new URL(start.authUrl).pathname } });
        expect(hop.status).toBe(303);
        const authorize = new URL(hop.headers!.location);
        expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
        const callbackRequest = { method: 'GET' as const, path: new URL(hosted.callback({ serverId: start.serverId })).pathname,
            query: { state: authorize.searchParams.get('state')!, code: 'fixture-code' } };
        expect((await completeConnectorBrowserSignIn({ hosted, request: callbackRequest, context, observer })).status).toBe(400);
        const browserRequest = { ...callbackRequest, headers: { cookie: 'om_mcp_oauth=' + binding } };
        const invalid = await completeConnectorBrowserSignIn({ hosted, request: { ...browserRequest, query: { ...browserRequest.query, state: 'invalid' } }, context, observer });
        expect(invalid).toMatchObject({ status: 400, body: expect.stringMatching(/^OAUTH_INVALID_STATE: /), contentType: 'text/plain; charset=utf-8' });
        expect(observer.observe).toHaveBeenCalledWith(expect.objectContaining({ operation: 'connector.oauth.callback', outcome: 'OAUTH_INVALID_STATE' }));
        const retry = await beginConnectorBrowserSignIn({ hosted, randomToken: () => 'b'.repeat(64),
            request: { method: 'GET', path: new URL(start.authUrl).pathname } });
        expect(retry.status).toBe(303);
        const retryCookie = retry.headers!['set-cookie'].split(';', 1)[0];
        const oldTab = { ...browserRequest, headers: { cookie: retryCookie } };
        const stale = await completeConnectorBrowserSignIn({ hosted, request: oldTab, context, observer });
        expect(stale.status).toBe(400);
        expect(stale.headers?.['set-cookie']).toBeUndefined();
        const retryState = new URL(retry.headers!.location).searchParams.get('state')!;
        const callback = await completeConnectorBrowserSignIn({ hosted,
            request: { ...oldTab, query: { ...oldTab.query, state: retryState } }, context, observer });
        expect(callback.status).toBe(303);
        expect(callback.headers?.['set-cookie']).toContain('Max-Age=0');
        expect(await hosted.oauth.tokenResolver.resolveAccessToken({ serverId: start.serverId })).toBe('fixture-token');
        expect(await hosted.installer.list()).toMatchObject([{ id: start.serverId, status: 'connected' }]);
        await hosted.admit({ serverId: start.serverId, names: ['list_emails', 'draft_email', 'send_email'] });
        expect((await hosted.repo.findByServerId({ workspaceId: 'workspace', serverId: start.serverId }))?.allowedToolNames)
            .toBe('["list_emails","draft_email","send_email"]');
        await verifyFederation({ hosted, observer });
        expect(fetchFn.mock.calls.filter(([{ url }]) => String(url).endsWith('/register'))).toHaveLength(1);
        await hosted.installer.disconnect(start.serverId);
        expect(await hosted.installer.list()).toEqual([]);
        await verifyOwnerApproval({ hosted, observer });
    } finally { native.close(); }
});


it('asks a catalog server that does not say how to sign in', async () => {
    const native = new Database(':memory:');
    try {
        native.pragma('foreign_keys = ON');
        const observer = { observe: vi.fn() };
        const { kernel } = bindServerDatabase({ native, context, observer });
        await migrateConnectorVault({ kernel, clock: { now: () => 1000 } });
        native.exec(readFileSync(new URL('../migrations/0015_hosted_connectors.sql', import.meta.url), 'utf8'));
        const fetchFn = vi.fn(async (_input: { url: URL | Request | string }, _init?: RequestInit) => new Response(null, { status: 200,
            headers: { 'content-type': 'application/json' } }));
        fetchFn.mockImplementationOnce(async () => Response.json({ jsonrpc: '2.0', id: 1,
            result: { protocolVersion: '2025-06-18', capabilities: {}, serverInfo: { name: 'fixture', version: '1' } } }));
        const hosted = bindHostedConnectors({ kernel, workspaceId: 'workspace', principalId: 'owner', clock: { now: () => 1000 }, observer,
            origin: () => 'http://127.0.0.1:4100', loadKey: async () => new Uint8Array(32).fill(42),
            http: { fetchFn, guard: createOAuthUrlGuard({ assertAllowed() {} }, { allowLoopbackHttp: true }) } });
        const added = await hosted.installer.connect({ listing: { ...listing, auth: 'unknown' } });
        expect(added.status).toBe('connected');
        expect(fetchFn).toHaveBeenCalledWith({ url: listing.remoteUrl }, expect.objectContaining({ method: 'POST' }));
    } finally { native.close(); }
});

async function verifyOwnerApproval({ hosted, observer }: { hosted: ReturnType<typeof bindHostedConnectors>; observer: { observe(): void } }) {
    const clock = { now: () => 1000 };
    let sequence = 0;
    const ids = { next: () => 'connector-operation-' + ++sequence };
    const confirmations = createMemoryConfirmationExchange({ clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
    const agent = { ...context, runId: 'agent-run', principal: { kind: 'agent' as const, runId: 'agent-run', agentInstanceId: 'agent' } };
    const deliverAuthUrl = vi.fn(async () => undefined);
    let current = listing;
    const definitions = connectorCatalogDefinitions({ hosted, deliverAuthUrl, catalog: {
        list: async () => ({ listings: [listing], dropped: 0, nextCursor: null, stale: false }), find: async () => current,
    } });
    const tools = createOmTools({ clock, observer, confirmations, authorize: () => ({ ok: true, value: undefined }),
        definitions: async () => ({ ok: true, value: definitions }) });
    try {
        const stale = { operationId: 'stale', name: 'connect_connector', input: { id: listing.id } };
        await tools.dispatch({ context: agent, call: stale });
        const review = await tools.card({ context, operationId: stale.operationId });
        if (!review.ok || !review.value) throw new Error('Missing connector approval card');
        current = { ...listing, version: '2.0.0' };
        await tools.answer({ context, approver: { kind: 'local_token', ownerId: 'owner', deviceId: 'fixture', tokenId: 'fixture' },
            response: { cardId: review.value.cardId, operationId: stale.operationId, argumentsDigest: review.value.argumentsDigest, choice: 'allow' } });
        await vi.waitFor(async () => expect(await tools.operation({ context, operationId: stale.operationId }))
            .toMatchObject({ value: { status: 'failed', error: { message: expect.stringContaining('CONNECTOR_APPROVAL_STALE') } } }));
        current = listing;
        const operationId = 'install-mail';
        const request = await tools.dispatch({ context: agent, call: { operationId, name: 'connect_connector', input: { id: listing.id } } });
        expect(request).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(await hosted.installer.list()).toEqual([]);
        const card = await tools.card({ context, operationId });
        if (!card.ok || !card.value) throw new Error('Missing connector approval card');
        expect(await tools.answer({ context, approver: { kind: 'local_token', ownerId: 'owner', deviceId: 'fixture', tokenId: 'fixture' },
            response: { cardId: card.value.cardId, operationId, argumentsDigest: card.value.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        await vi.waitFor(async () => expect(await tools.operation({ context, operationId })).toMatchObject({ ok: true, value: { status: 'completed', output: { status: 'needs_auth' } } }));
        expect(deliverAuthUrl).toHaveBeenCalledWith(expect.objectContaining({ authUrl: expect.stringContaining('/api/connectors/oauth/start/') }));
        expect(JSON.stringify(await tools.operation({ context, operationId }))).not.toContain('/api/connectors/oauth/start/');
    } finally { await tools.dispose({}); }
}


async function verifyFederation({ hosted, observer }: { hosted: ReturnType<typeof bindHostedConnectors>; observer: { observe(): void } }) {
    let roster: ReturnType<typeof bindHostedConnectorFederation>;
    const sent = vi.fn();
    const exchange = { async send(input: { method: string; headers: Record<string, string> }, optional?: { body?: string }) {
        expect(input.headers.authorization ?? input.headers.Authorization).toBe('Bearer fixture-token');
        if (input.method === 'DELETE') return { status: 204, contentType: '', text: '' };
        const request = JSON.parse(optional?.body ?? '{}');
        if (request.id === undefined) return { status: 202, contentType: '', text: '' };
        if (request.method === 'tools/call') sent(request.params.name);
        const result = fixtureToolResult({ method: request.method });
        return { status: 200, contentType: 'application/json', text: JSON.stringify({ jsonrpc: '2.0', id: request.id, result }) };
    } };
    const sessions = bindAddonFederationSessions({ context, observer, hosted: () => roster, hostedExchange: exchange,
        integrations: { async access() { throw new Error('Hosted connectors use Jini credentials'); } },
        effects: { exchange, async openStdio() { throw new Error('Fixture connector requires HTTP'); } },
        jobs: { dispatch: input => input.execute({ jobId: 'fixture-job' }), async checkpoint() { throw new Error('Unexpected checkpoint'); }, async history() { throw new Error('Unexpected history'); } },
    });
    roster = bindHostedConnectorFederation({ hosted, federation: sessions, context });
    await roster.refresh({});
    const catalog = await sessions.definitions({ context });
    if (!catalog.ok) throw new Error(catalog.error.message);
    expect(catalog.value.map(tool => tool.effects)).toEqual([['read'], ['write'], ['send'], ['send']]);
    const read = catalog.value[0];
    expect(await read.invoke({ context, input: { operationId: 'list-mail', arguments: { limit: 5 } } }))
        .toMatchObject({ ok: true, value: { content: [{ type: 'text', text: 'Five emails' }] } });
    await verifySendApproval({ definitions: catalog.value, sent });
}

function fixtureToolResult({ method }: { method: string }) {
    switch (method) {
        case 'initialize': return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
        case 'tools/list': return { tools: [
            { name: 'list_emails', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
            { name: 'draft_email', inputSchema: { type: 'object' } },
            { name: 'send_email', inputSchema: { type: 'object' } },
            { name: 'send_draft_email', inputSchema: { type: 'object' } },
        ] };
        case 'tools/call': return { content: [{ type: 'text', text: 'Five emails' }] };
        default: throw new Error('Unexpected MCP fixture request');
    }
}


async function verifySendApproval({ definitions, sent }: { definitions: readonly import('../src/om-tool-types.js').OmToolDefinition[]; sent: ReturnType<typeof vi.fn> }) {
    const clock = { now: () => 1000 };
    let sequence = 0;
    const confirmations = createMemoryConfirmationExchange({ clock, ids: { next: () => 'send-review-' + ++sequence },
        async recordAnswer() { return { ok: true, value: undefined }; } });
    const tools = createOmTools({ clock, confirmations, observer: { observe() {} },
        authorize: () => ({ ok: true, value: undefined }), definitions: async () => ({ ok: true, value: definitions }) });
    try {
        const draft = { operationId: 'draft-mail', name: definitions[1].name, input: { operationId: 'draft-mail', arguments: {} } };
        const send = { operationId: 'send-draft', name: definitions[3].name, input: { operationId: 'send-draft', arguments: {} } };
        // The assistant saves a draft without a card; a send still waits for the owner.
        const agent = { ...context, runId: 'agent-run', principal: { kind: 'agent' as const, runId: 'agent-run', agentInstanceId: 'agent' } };
        expect(await tools.dispatch({ context: agent, call: draft })).toMatchObject({ ok: true, value: { status: 'completed' } });
        expect(await tools.card({ context, operationId: draft.operationId })).toEqual({ ok: true, value: null });
        expect(await tools.dispatch({ context: agent, call: send })).toMatchObject({ ok: true, value: { status: 'pending' } });
        expect(sent.mock.calls.map(([name]) => name)).toEqual(['list_emails', 'draft_email']);
        const card = await tools.card({ context, operationId: send.operationId });
        expect(card).toMatchObject({ ok: true, value: { allowedChoices: ['allow', 'cancel'], arguments: { tool: send.name } } });
        if (!card.ok || !card.value) throw new Error('Missing send approval card');
        expect(await tools.answer({ context, approver: { kind: 'local_token', ownerId: 'owner', deviceId: 'fixture', tokenId: 'fixture' },
            response: { cardId: card.value.cardId, operationId: send.operationId, argumentsDigest: card.value.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
        expect(sent.mock.calls.map(([name]) => name)).toEqual(['list_emails', 'draft_email', 'send_draft_email']);
    } finally { await tools.dispose({}); }
}


it('preserves coded connector errors and redacts sensitive text in uncoded failures', () => {
    const coded = Object.assign(new Error('Connector approval is required.'), { code: 'CONNECTOR_APPROVAL_REQUIRED' });
    expect(connectorFailure({ error: coded }).error.message).toBe('CONNECTOR_APPROVAL_REQUIRED: Connector approval is required.');
    const adapterError = Object.assign(new Error('Provider failed for owner@example.com.'), { code: 'ADAPTER_FAILURE' });
    const message = connectorFailure({ error: adapterError }).error.message;
    expect(message).toContain('CONNECTOR_SERVICE_ERROR: Provider failed');
    expect(message).not.toContain('owner@example.com');
});
