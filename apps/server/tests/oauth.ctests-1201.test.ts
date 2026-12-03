import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { createOAuthUrlGuard } from '@jini-ai/oauth';
import { oauthChallengeSchema } from '@open-marketing/contracts';
import type { CallContext } from '@open-marketing/contracts';
import { expect, it, onTestFinished, vi } from 'vitest';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindServerIntegrations } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { handleIntegrationRequest, handleOAuthBrowserCallback } from '../src/inbound/integrations.js';
import { parseCredentialCardManifest } from '../src/integration-credential-cards.js';
import { oauthCallbackPath, oauthMetadataSchema } from '../src/integration-oauth-contracts.js';
import type { OmTools } from '../src/om-tool-types.js';
import type { HttpRequest } from '../src/ports.js';
import { credentialClearFixture } from './credential-clear-fixture.js';

const pluginId = 'google-ads';
const client = { clientId: 'fixture-client', clientSecret: 'fixture-client-secret' };
const basePath = '/api/addons/v1/integrations';
const redirectUri = 'http://127.0.0.1:43120' + oauthCallbackPath;
const owner: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'fixture-correlation', traceId: 'fixture-trace' };
const foreign: CallContext = { ...owner, scope: { ...owner.scope, workspaceId: 'other-workspace' } };
const service: CallContext = { ...owner, principal: { kind: 'service', serviceId: 'model-broker' } };
const pluginRoot = new URL('../../../content/agent-plugins/google-ads/', import.meta.url);
const manifest = readFileSync(new URL('plugin.json', pluginRoot), 'utf8');
const metadata = oauthMetadataSchema.parse(JSON.parse(readFileSync(new URL('io.github.ainsep.openmarketing/oauth.json', pluginRoot), 'utf8')));

/** The same Google Ads metadata, card fixtures and injected I/O as the integration suite. */
function fixture() {
    const native = new Database(':memory:');
    onTestFinished(() => { native.close(); });
    native.exec(readFileSync(new URL('../../../features/credentials/migrations/0001_credentials.sql', import.meta.url), 'utf8'));
    const observer = { observe() {} };
    const { workspace: db } = bindServerDatabase({ native, observer, context: owner });
    let now = 1000;
    let sequence = 0;
    const fetchFn = vi.fn(async () => Response.json({ access_token: 'fixture-access', refresh_token: 'fixture-refresh', expires_in: 3600, token_type: 'Bearer' }));
    const io = {
        ...createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), studioRoot: '/fixture', ready() {} }),
        randomToken: () => (++sequence).toString(16).padStart(2, '0').repeat(32),
        loadCredentialMaster: async () => ({ ok: true as const, value: new Uint8Array(32).fill(3) }),
        oauth: { guard: createOAuthUrlGuard({ assertAllowed() {} }, { allowLoopbackHttp: true }), fetchFn },
    };
    const clock = { now: () => now };
    const ids = { next: () => 'oauth-' + ++sequence };
    const integrations = bindServerIntegrations({ db, observer, io, clock, ids,
        stateRoot: '/fixture', redirectUri: () => redirectUri, providers: new Map([[pluginId, metadata]]),
        readCredentialCards: async input => parseCredentialCardManifest({ pluginId: input.pluginId, raw: manifest }) });
    const http = (request: HttpRequest, optional?: { context?: CallContext; tools?: Pick<OmTools, 'dispatch'> }) =>
        handleIntegrationRequest({ request, context: optional?.context ?? owner, integrations, services: { tools: optional?.tools } });
    const start = () => integrations.startOAuth({ context: owner, request: { pluginId } });
    return {
        integrations, http, start, fetchFn, clock, ids, observer,
        setTime(input: { now: number }) { now = input.now; },
        setClient(input: { client: unknown }, optional?: { tools: Pick<OmTools, 'dispatch'>; operationId: string }) {
            return http({ method: 'POST', path: basePath + '/oauth/client', body: { pluginId, client: input.client },
                headers: optional && { 'idempotency-key': optional.operationId } }, optional);
        },
        status(query: NonNullable<HttpRequest['query']>, context: CallContext = owner) {
            return http({ method: 'GET', path: basePath + '/oauth/status', query }, { context });
        },
        callback(query: NonNullable<HttpRequest['query']>) {
            return handleOAuthBrowserCallback({ context: owner, integrations, request: { method: 'GET', path: oauthCallbackPath, query } });
        },
        async begin() {
            const result = await start();
            expect(result).toMatchObject({ ok: true });
            const challenge = oauthChallengeSchema.parse(result.ok ? result.value : undefined);
            const state = new URL(challenge.authorizationUrl).searchParams.get('state')!;
            return { ...challenge, query: { state, code: 'fixture-code' } };
        },
    };
}

async function configuredFixture() {
    const f = fixture();
    expect(await f.setClient({ client })).toMatchObject({ status: 200, body: { value: { configured: true } } });
    return f;
}

it('refuses to start without client settings before contacting the provider', async () => {
    const f = fixture();
    expect(await f.start()).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await f.status({ pluginId })).toMatchObject({ status: 200, body: { value: { configured: false, connections: [] } } });
    expect(f.fetchFn).not.toHaveBeenCalled();
});

it('issues distinct browser states for two pending sign-ins', async () => {
    const f = await configuredFixture();
    const first = await f.begin();
    const second = await f.begin();
    const url = new URL(first.authorizationUrl);
    expect(url.searchParams.get('redirect_uri')).toBe(redirectUri);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(first.authorizationUrl).not.toContain(client.clientSecret);
    expect(first.query.state).toBeTruthy();
    expect(second.query.state).toBeTruthy();
    expect(first.query.state).not.toBe(second.query.state);
    expect(first.transactionId).not.toBe(second.transactionId);
    expect(await f.status({ transactionId: first.transactionId })).toMatchObject({ body: { value: { status: 'pending' } } });
    expect(await f.status({ transactionId: second.transactionId })).toMatchObject({ body: { value: { status: 'pending' } } });
});

it('refuses a mismatched state and leaves the original sign-in usable', async () => {
    const f = await configuredFixture();
    const { query, transactionId } = await f.begin();
    expect(await f.callback({ ...query, state: 'unissued-fixture-state' })).toMatchObject({ status: 400 });
    expect(f.fetchFn).not.toHaveBeenCalled();
    expect(await f.status({ transactionId })).toMatchObject({ body: { value: { status: 'pending' } } });

    expect(await f.callback(query)).toMatchObject({ status: 200 });
    expect(await f.status({ transactionId })).toMatchObject({ status: 200, body: { value: { status: 'complete',
        connection: { connectionId: transactionId, pluginId, status: 'saved' } } } });
    expect(f.fetchFn).toHaveBeenCalledTimes(1);
});

it('refuses a callback with both a code and an error without consuming the state', async () => {
    const f = await configuredFixture();
    const { query } = await f.begin();
    expect(await f.callback({ ...query, error: 'access_denied' })).toMatchObject({ status: 400 });
    expect(f.fetchFn).not.toHaveBeenCalled();
    expect(await f.callback(query)).toMatchObject({ status: 200 });
});

it('consumes a provider denial without exposing its description or exchanging a code', async () => {
    const f = await configuredFixture();
    const { query, transactionId } = await f.begin();
    const description = 'fixture-private-description';
    const response = await f.callback({ state: query.state, error: 'access_denied', error_description: description });
    expect(response).toMatchObject({ status: 400, headers: { 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' } });
    expect(response.body).not.toContain(description);
    expect(await f.status({ transactionId })).toMatchObject({ body: { value: { status: 'expired' } } });
    expect(await f.callback(query)).toMatchObject({ status: 400 });
    expect(f.fetchFn).not.toHaveBeenCalled();
});

it('expires a pending sign-in at its advertised deadline before any exchange', async () => {
    const f = await configuredFixture();
    const { query, transactionId, expiresAt } = await f.begin();
    f.setTime({ now: expiresAt });
    expect(await f.status({ transactionId })).toMatchObject({ body: { value: { status: 'expired' } } });
    expect(await f.callback(query)).toMatchObject({ status: 400 });
    expect(f.fetchFn).not.toHaveBeenCalled();
});

it('refuses a duplicate callback while the original exchange is pending', async () => {
    const f = await configuredFixture();
    const { query, transactionId } = await f.begin();
    const reply = Promise.withResolvers<Response>();
    f.fetchFn.mockImplementationOnce(() => reply.promise);
    const original = f.callback(query);
    try {
        await vi.waitFor(() => expect(f.fetchFn).toHaveBeenCalledTimes(1));
        expect(await f.callback(query)).toMatchObject({ status: 400 });
        expect(await f.status({ transactionId })).toMatchObject({ body: { value: { status: 'pending' } } });
    } finally {
        reply.resolve(Response.json({ access_token: 'fixture-access', expires_in: 3600, token_type: 'Bearer' }));
        await original;
    }
    expect(await original).toMatchObject({ status: 200 });
    expect(f.fetchFn).toHaveBeenCalledTimes(1);
});

it('replaces and clears client settings without exposing either secret', async () => {
    const f = await configuredFixture();
    const replacement = { clientId: 'replacement-client', clientSecret: 'replacement-secret' };
    const update = await f.setClient({ client: replacement });
    expect(update).toMatchObject({ status: 200, body: { value: { configured: true, clientId: replacement.clientId } } });
    const status = await f.status({ pluginId });
    expect(status).toMatchObject({ status: 200, body: { value: { configured: true, clientId: replacement.clientId, connections: [] } } });
    expect(JSON.stringify([update.body, status.body])).not.toMatch(/fixture-client-secret|replacement-secret/);
    expect(new URL((await f.begin()).authorizationUrl).searchParams.get('client_id')).toBe(replacement.clientId);

    const { tools, approveClear } = credentialClearFixture({ ...f, context: owner });
    const operationId = 'clear-oauth-client';
    expect(await f.setClient({ client: null }, { tools, operationId })).toMatchObject({ status: 200, body: { value: { status: 'pending', operationId } } });
    expect(await f.status({ pluginId })).toMatchObject({ body: { value: { configured: true, clientId: replacement.clientId } } });
    await approveClear({ name: 'integrations_oauth_client_clear', input: { pluginId }, operationId });
    expect(await f.status({ pluginId })).toMatchObject({ body: { value: { configured: false } } });
    expect(await f.start()).toMatchObject({ ok: false });
});

it('refuses invalid client settings and keeps the previous client usable', async () => {
    const f = await configuredFixture();
    expect(await f.setClient({ client: { clientId: '', clientSecret: 'invalid-update-secret' } })).toMatchObject({ status: 400 });
    expect(await f.status({ pluginId })).toMatchObject({ body: { value: { configured: true, clientId: client.clientId } } });
    expect(new URL((await f.begin()).authorizationUrl).searchParams.get('client_id')).toBe(client.clientId);
});

it('conceals pending and completed transactions from another workspace', async () => {
    const f = await configuredFixture();
    const { query, transactionId } = await f.begin();
    const unknown = await f.status({ transactionId: 'unknown-transaction' }, foreign);
    expect(unknown).toMatchObject({ status: 200, body: { ok: true, value: { status: 'expired' } } });
    expect(await f.status({ transactionId }, foreign)).toEqual(unknown);
    expect(await f.callback(query)).toMatchObject({ status: 200 });
    expect(await f.status({ transactionId }, foreign)).toEqual(unknown);
    expect(await f.status({ transactionId }, service)).toMatchObject({ status: 403 });
});

it('reconnects with a new connection after a provider rejects token refresh', async () => {
    const f = await configuredFixture();
    const first = await f.begin();
    expect(await f.callback(first.query)).toMatchObject({ status: 200 });
    f.setTime({ now: 3_601_000 });
    f.fetchFn.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    expect(await f.integrations.access({ context: service, pluginId, connectionId: first.transactionId })).toMatchObject({ ok: false });
    expect(await f.status({ transactionId: first.transactionId })).toMatchObject({ body: { value: { connection: { status: 'reconnect_required' } } } });

    const second = await f.begin();
    expect(second.transactionId).not.toBe(first.transactionId);
    expect(await f.callback(second.query)).toMatchObject({ status: 200 });
    expect(await f.status({ pluginId })).toMatchObject({ body: { value: { connections: expect.arrayContaining([
        { connectionId: first.transactionId, pluginId, status: 'reconnect_required' },
        { connectionId: second.transactionId, pluginId, status: 'saved' },
    ]) } } });
    expect(await f.integrations.access({ context: service, pluginId, connectionId: second.transactionId })).toMatchObject({ ok: true, value: { accessToken: 'fixture-access' } });
});
