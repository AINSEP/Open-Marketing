import { readCredentialAccess } from '@open-marketing/credentials';
import { createMemoryCampaignRepo } from '@open-marketing/campaigns';
import { createMemoryConfirmationExchange, createMemorySafetyRepo } from '@open-marketing/safety';
import { createMediaLibrary, createMemoryJiniDependencies, createMemoryJiniMedia, createMemoryMediaRepo, createMemoryMediaAudit, createMemoryImageTransform, createMemoryGuardedAssetImport } from '@open-marketing/media-library';
import { createOmTools, buildOmToolDefinitions } from '../src/om-tools.js';
import { bindAddonFederationSessions } from '../src/composition/addon-federation.js';
import { z } from 'zod';
import { expect, it } from 'vitest';
import { createOAuthUrlGuard, createPendingAuthorizationStore } from '@jini-ai/oauth';
import { createJiniOAuthClient, createMemoryCredentialRepo, createMemorySecretSealer, createMemoryCredentialAudit,
  createMemoryCredentialLock, createCredentialBroker } from '@open-marketing/credentials';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import { oauthMetadataSchema } from '../src/integration-oauth-contracts.js';
import { createVendorOAuthBindings } from '../src/integration-oauth-vendors.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
function value<T>(result: Outcome<T>): T { if (!result.ok) throw new Error(result.error.code); return result.value; }

/** Actual Jini discovery/registration/PKCE/exchange with a scripted guarded transport, no vendor. */
function publicFixture() {
  const repo = createMemoryCredentialRepo({}); const sealer = createMemorySecretSealer({});
  const locks = createMemoryCredentialLock({}); const audit = createMemoryCredentialAudit({});
  const broker = createCredentialBroker({ repo, sealer, locks, audit });
  const metadata = oauthMetadataSchema.parse({ provider: { providerId: 'public-plugin', label: 'Public fixture', supportedGrants: ['authorization_code'],
    authorizationEndpoint: 'https://fixture.example/authorize', tokenEndpoint: 'https://fixture.example/token', defaultScopes: ['read'], usesPkce: true, clientAuth: 'none' },
    resource: 'https://fixture.example/mcp', registrationEndpoint: 'https://fixture.example/register' });
  const providers = new Map([['public-plugin', metadata]]);
  let sequence = 0; let badRegistration = false; let scopes = 'read';
  const calls: { url: string; body: string }[] = [];
  const clock = { now: () => 1000 };
  const randomBytesFn = ({ byteLength }: { byteLength: number }) => new Uint8Array(byteLength).fill(++sequence);
  const pending = createPendingAuthorizationStore({ clock: { nowMs: () => 1000 }, randomBytesFn });
  const http = { guard: createOAuthUrlGuard({ assertAllowed() {} }, { allowLoopbackHttp: true }), async fetchFn(input: { url: string | URL | Request }, init?: RequestInit) {
    const url = String(input.url); calls.push({ url, body: String(init?.body ?? '') });
    if (url.endsWith('/register')) return badRegistration ? Response.json({ error: 'private-secret-error' }, { status: 400 }) : Response.json({ client_id: 'public-client', token_endpoint_auth_method: 'none' }, { status: 201 });
    if (url.endsWith('/token')) return Response.json({ access_token: 'private-token', refresh_token: 'private-refresh', token_type: 'Bearer', scope: scopes, expires_in: 3600 });
    return Response.json({ issuer: 'https://fixture.example', authorization_endpoint: 'https://fixture.example/authorize', token_endpoint: 'https://fixture.example/token',
      registration_endpoint: 'https://fixture.example/register', response_types_supported: ['code'], grant_types_supported: ['authorization_code'],
      token_endpoint_auth_methods_supported: ['none'], code_challenge_methods_supported: ['S256'] });
  } };
  const oauth = createJiniOAuthClient({ ...http, providers, clock, sealer, clientCredentials: { repo, broker }, pending, randomBytesFn,
    ids: { next: () => 'transaction-' + ++sequence }, allowedReturnUris: ['http://localhost:3100/callback', 'http://localhost:3200/callback'],
    allowedAuthorizationOrigins: ['https://fixture.example'], clientDisplayName: 'OM', softwareId: 'om',
    bindings: ({ standard }) => createVendorOAuthBindings({ standard, locks, providers, repo, broker, sealer, pending, randomBytesFn, clock, http,
      observer: { observe() {} }, deadline: { create: () => ({ signal: new AbortController().signal, dispose() {} }) } }) });
  return { oauth, calls, repo, broker, sealer, clock, failRegistration() { badRegistration = true; }, broadenScopes() { scopes = 'read write'; } };
}

it('registers once, reuses a sealed public client, re-registers changed redirects and binds resource/PKCE', async () => {
  const f = publicFixture(); const request = { pluginId: 'public-plugin', returnUri: 'http://localhost:3100/callback' };
  const challenge = value(await f.oauth.begin({ context, request }));
  const url = new URL(challenge.authorizationUrl);
  expect(url.searchParams.get('resource')).toBe('https://fixture.example/mcp');
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  const callback = { transactionId: challenge.transactionId, state: url.searchParams.get('state')!, code: 'private-code', redirectUri: request.returnUri };
  expect(await f.oauth.complete({ callback })).toMatchObject({ ok: true });
  expect(await f.oauth.complete({ callback })).toMatchObject({ ok: false });
  value(await f.oauth.begin({ context, request }));
  expect(f.calls.filter(call => call.url.endsWith('/register'))).toHaveLength(1);
  value(await f.oauth.begin({ context, request: { ...request, returnUri: 'http://localhost:3200/callback' } }));
  expect(f.calls.filter(call => call.url.endsWith('/register'))).toHaveLength(2);
  expect(f.calls.find(call => call.url.endsWith('/token'))?.body).toContain('code_verifier');
});

it('redacts registration failure and refuses scope expansion on callback', async () => {
  const failed = publicFixture(); failed.failRegistration();
  const request = { pluginId: 'public-plugin', returnUri: 'http://localhost:3100/callback' };
  const failure = await failed.oauth.begin({ context, request });
  expect(failure).toMatchObject({ ok: false }); expect(JSON.stringify(failure)).not.toContain('private-secret-error');
  const f = publicFixture(); const challenge = value(await f.oauth.begin({ context, request })); f.broadenScopes();
  expect(await f.oauth.complete({ callback: { transactionId: challenge.transactionId, state: new URL(challenge.authorizationUrl).searchParams.get('state')!, code: 'private-code', redirectUri: request.returnUri } })).toMatchObject({ ok: false, error: { code: 'protocol_mismatch' } });
});

/** Full hosted path: actual Jini OAuth + fake MCP + one OM card + canonical guarded Media. */
it('signs in, refuses unquoted generation, then approves a fixture write and imports its result', async () => {
  const f = publicFixture(); const request = { pluginId: 'public-plugin', returnUri: 'http://localhost:3100/callback' };
  const challenge = value(await f.oauth.begin({ context, request }));
  const secret = value(await f.oauth.complete({ callback: { transactionId: challenge.transactionId,
    state: new URL(challenge.authorizationUrl).searchParams.get('state')!, code: 'code', redirectUri: request.returnUri } }));
  const reference = { scope: context.scope, connectionId: challenge.transactionId, version: 1 };
  value(await f.repo.store({ context, reference, secret, pluginId: request.pluginId }));
  let sequence = 0; const ids = { next: () => 'image-flow-' + ++sequence };
  const confirmations = createMemoryConfirmationExchange({ clock: f.clock, ids, async recordAnswer() { return { ok: true, value: undefined }; } });
  const url = 'https://cdn.fixture.example/finished.png';
  const bytes = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aQx8AAAAASUVORK5CYII=', 'base64'));
  const dependencies = createMemoryJiniDependencies({ clock: f.clock, ids });
  const media = createMediaLibrary({ media: createMemoryJiniMedia({ dependencies }), repo: createMemoryMediaRepo({}), audit: createMemoryMediaAudit({}),
    transforms: createMemoryImageTransform({ dependencies }), importer: createMemoryGuardedAssetImport({ dependencies, fixtures: [{ sourceUrl: url, bytes, image: { width: 1, height: 1, frames: 1 } }] }) });
  const wire: string[] = [];
  const sessions = bindAddonFederationSessions({ context, observer: { observe() {} },
    pluginState: async () => ({ enabled: true, admitted: true, bundled: true, revision: 'a'.repeat(64), metadata: { servers: { fixture: {
      authMode: 'oauth', riskHints: { generate_image: ['write', 'generation'], submit_fixture_job: ['write'], job_status: ['read'] } } } } }),
    integrations: { async list() { return { ok: true, value: { items: [{ pluginId: request.pluginId, connectionId: reference.connectionId, status: 'saved' }], cursor: null } }; },
      async access(input) {
        const current = value(await f.broker.use({ context: input.context, reference, operationId: 'dispatch' }));
        return readCredentialAccess({ plaintext: value(await f.sealer.open({ reference, secret: current })) });
      } },
    jobs: { dispatch: input => input.execute({ jobId: 'outbox-job' }), checkpoint: unusedImageJob, history: unusedImageJob },
    effects: { async openStdio() { throw new Error('HTTP only'); }, exchange: { async send(input, options) {
      expect(input.headers.authorization ?? input.headers.Authorization).toBe('Bearer private-token');
      const message = JSON.parse(options?.body ?? '{}'); wire.push(message.method);
      const result = imageMcpResult({ method: message.method, name: message.params?.name, url });
      return { status: message.id === undefined ? 202 : 200, contentType: 'application/json', text: message.id === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) };
    } } } });
  const connection = { connectionId: 'agent-plugin:public-plugin:fixture', pluginId: request.pluginId, enabled: true, revision: 'a'.repeat(64),
    server: { type: 'streamable-http' as const, url: 'https://fixture.example/mcp' } };
  await sessions.reload({ context, connection });
  const native = value(await buildOmToolDefinitions({ context, services: { confirmations, campaigns: createMemoryCampaignRepo({}), safety: createMemorySafetyRepo({ clock: f.clock, ids, ownerTimezone: 'UTC' }), media } }));
  const tools = createOmTools({ clock: f.clock, confirmations, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
    async definitions(input) { const remote = await sessions.definitions(input); return remote.ok ? { ok: true, value: [...native, ...remote.value] } : remote; } });
  const remote = value(await sessions.definitions({ context }));
  const generate = remote.find(tool => tool.name.endsWith('_generate_image'))!;
  const refused = { name: generate.name, operationId: 'unquoted', input: { operationId: 'unquoted', arguments: {} } };
  expect(await tools.dispatch({ context, call: refused })).toMatchObject({ ok: false, error: { code: 'not_implemented', message: expect.stringContaining('verified financial quote') } });
  expect(await tools.card({ context, operationId: refused.operationId })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(wire).not.toContain('tools/call');

  // A non-financial fixture write still exercises the exact card, OAuth transport and result import.
  const fixtureWrite = remote.find(tool => tool.name.endsWith('_submit_fixture_job'))!;
  const call = { name: fixtureWrite.name, operationId: 'generate', input: { operationId: 'generate', arguments: {} } };
  const pending = await tools.dispatch({ context, call });
  expect(pending, pending.ok ? undefined : pending.error.message).toMatchObject({ ok: true, value: { status: 'pending' } });
  expect(wire).not.toContain('tools/call');
  await approveImageCall({ tools, operationId: 'generate' });
  expect(await tools.operation({ context, operationId: 'generate' })).toMatchObject({ ok: true, value: { status: 'completed' } });
  expect(value(await media.list({ context, query: { limit: 5 } })).items).toHaveLength(0);
  const status = remote.find(tool => tool.name.endsWith('_job_status'))!;
  const polled = value(await status.invoke({ context, input: { operationId: 'poll', arguments: { jobId: 'provider-job' } } }));
  const content = z.object({ content: z.array(z.object({ text: z.string() })) }).parse(polled);
  const finished = z.object({ url: z.url(), status: z.literal('completed') }).parse(JSON.parse(content.content[0].text));
  const provenance = { operationId: 'import', source: finished.url, prompt: 'Fixture image', model: 'fixture', seed: null, cost: null, vendorTerms: null,
    rights: { evidenceId: 'fixture-rights', license: 'owned', permittedUses: ['advertising'] } };
  expect(await tools.dispatch({ context, call: { name: 'media_import_from_url', operationId: 'import', input: { url: finished.url, operationId: 'import', provenance } } })).toMatchObject({ ok: true, value: { status: 'pending' } });
  await approveImageCall({ tools, operationId: 'import' });
  expect(await tools.operation({ context, operationId: 'import' })).toMatchObject({ ok: true, value: { status: 'completed', output: { media: { id: expect.any(String) } } } });
  expect(value(await media.list({ context, query: { limit: 5 } })).items).toHaveLength(1);
  expect(wire.filter(method => method === 'tools/call')).toHaveLength(2);
  await tools.dispose({}); await sessions.close({ context, connectionId: connection.connectionId });
});

function imageMcpResult(required: { method: string; name?: string; url: string }): unknown {
  if (required.method === 'initialize') return { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } };
  if (required.method === 'tools/list') return { tools: ['generate_image', 'submit_fixture_job', 'job_status'].map(name => ({ name, description: name, inputSchema: { type: 'object' } })) };
  return { content: [{ type: 'text', text: JSON.stringify(required.name === 'submit_fixture_job' ? { jobId: 'provider-job', status: 'pending' } : { status: 'completed', url: required.url }) }] };
}
async function unusedImageJob(): Promise<never> { throw new Error('Not used by federation'); }
async function approveImageCall(required: { tools: ReturnType<typeof createOmTools>; operationId: string }): Promise<void> {
  const card = value(await required.tools.card({ context, operationId: required.operationId }))!;
  value(await required.tools.answer({ context, approver: { kind: 'local_token', ownerId: 'owner', deviceId: 'device', tokenId: 'token' },
    response: { cardId: card.cardId, operationId: required.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } }));
}
