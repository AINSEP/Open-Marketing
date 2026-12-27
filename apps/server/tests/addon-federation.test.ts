/** Server composition fixtures, separate from the HTTP-only CLI boundary. */
import { expect, it, vi } from 'vitest';
import { ResponseLimitExceededError } from '@jini-ai/platform/fetch-with-timeout';
import { parseRemoteTools } from '../src/composition/addon-mcp-descriptors.js';
import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { createOmTools } from '../src/om-tools.js';
import { handleOmRequest } from '../src/inbound/om.js';
import { createMemoryConfirmationExchange, createMemorySafetyAudit, createMemorySafetyRepo } from '@open-marketing/safety';
import type { Asset } from '@open-marketing/media-library';
import { createFederationGenerationHost, type FederationGenerationHost } from '../src/composition/addon-federation-generation.js';
import type { Outcome } from '@open-marketing/contracts';
import type { CallContext } from '@open-marketing/contracts';
import { createNodeBootIo, readAddonYaml } from '../src/composition/serve.js';
import { bindServerAddons, createNodeAddonEffects } from '../src/composition/addons.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindAddonFederationSessions } from '../src/composition/addon-federation.js';
import { createNodeFederationEffects } from '../src/composition/addon-federation-node.js';
import { createNodeHttpListener } from '../src/inbound/http.js';
import { hostOverlaySchema, projectHostManifest } from '../src/composition/agent-plugin-overlay.js';
import { digestArguments } from '@open-marketing/federation';
import type { AddonFederationEffects } from '../src/composition/addon-federation.js';
import type { ExternalMcpConnection } from '../src/external-mcp.js';
import type { Integrations } from '../src/integrations.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { StdioServerParameters } from '@modelcontextprotocol/sdk/client/stdio.js';
import { removeStateRoot } from './state-root.js';
import { isUnsentRefusal } from '../src/om-tools/unsent-refusal.js';

/** Use the shipped registry manifest and OM overlay with a synthetic OAuth inventory and bounded HTTP. */
async function higgsfieldFixture(options: { generation?: boolean; extraTools?: number } = {}) {
  const f = federationFixture();
  const manifest = JSON.parse(await fs.readFile(new URL('../node_modules/@jini-ai/agent-plugins/higgsfield-media/plugin.json', import.meta.url), 'utf8'));
  const overlay = hostOverlaySchema.parse(JSON.parse(await fs.readFile(new URL('../../../content/agent-plugin-overlays/higgsfield-media.json', import.meta.url), 'utf8')));
  const connection = { ...f.connection, pluginId: 'higgsfield-media', connectionId: 'hosted:higgsfield', credentialConnectionId: undefined,
    server: { type: 'streamable-http' as const, url: 'https://fixture.invalid/mcp' } };
  const agent: CallContext = { ...f.context, principal: { kind: 'agent', agentInstanceId: 'fixture-agent', runId: 'fixture-run' }, runId: 'fixture-run', traceId: 'agent-trace' };
  const imageArgs = { type: 'object', required: ['params'], properties: { params: { type: 'object', required: ['prompt'],
    properties: { prompt: { type: 'string' }, count: { type: 'integer' }, use_unlim: { type: 'boolean' } }, additionalProperties: false } }, additionalProperties: false,
    allOf: [{ type: 'object', properties: { params: { type: 'object', properties: { prompt: { type: 'string', minLength: 1 } } } } }] };
  const definitions = [{ name: 'generate_image', inputSchema: imageArgs }, { name: 'generate_video', inputSchema: { type: 'object' } },
    { name: 'job_status', annotations: { readOnlyHint: true }, inputSchema: { type: 'object', properties: { jobId: { type: 'string' } }, required: ['jobId'] } },
    { name: 'estimate_image_cost', inputSchema: imageArgs },
    // The live hosted catalog lists hundreds of tools beyond the plugin's declared set.
    ...Array.from({ length: options.extraTools ?? 0 }, (_, index) => ({ name: 'undeclared_' + index, inputSchema: { type: 'object' } }))];
  const uri = 'https://fixture-cdn.invalid/image.png?signature=fixture';
  const terminal = { content: [{ type: 'text', text: 'Job succeeded' }, { type: 'resource_link', name: 'Image', uri, mimeType: 'image/png' }] };
  const calls: { tool: string; arguments: unknown }[] = [];
  const controls = { saved: 'initial-credential', constraint: true, fixtureWrite: false,
    reply: undefined as ((input: { signal?: AbortSignal | null }) => Response | Promise<Response>) | undefined,
    result: undefined as ((input: { tool: string; arguments: Record<string, unknown> }) => unknown) | undefined };
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    const frame = JSON.parse(String(init?.body));
    if (frame.method === 'tools/call') {
      calls.push({ tool: frame.params.name, arguments: frame.params.arguments });
      if (controls.reply) return controls.reply({ signal: init?.signal });
    }
    const result = frame.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : frame.method === 'tools/list' ? { tools: definitions } : (frame.method === 'tools/call' ? controls.result?.({ tool: frame.params.name, arguments: frame.params.arguments }) : undefined) ?? terminal;
    return frame.id === undefined ? new Response(null, { status: 202 }) : Response.json({ jsonrpc: '2.0', id: frame.id, result });
  });
  const list = vi.fn<Integrations['list']>(async ({ context }) => context.principal.kind === 'service' ? { ok: true, value: { cursor: null, items: [
    ...(controls.saved ? [{ pluginId: connection.pluginId, connectionId: controls.saved, status: 'saved' as const }] : []),
    { pluginId: 'unrelated-plugin', connectionId: 'unrelated', status: 'saved' },
  ] } } : { ok: false, error: { code: 'forbidden', message: 'Fixture denied direct lookup', retryable: false } });
  const access = vi.fn<Integrations['access']>(async ({ connectionId }) => ({ ok: true, value: { accessToken: 'fixture-' + connectionId } }));
  const observer = { observe() {} };
  let generation: FederationGenerationHost | undefined;
  const sessions = bindAddonFederationSessions({ generation: () => generation, context: f.context, effects: createNodeFederationEffects({ fetch, stdio() { throw new Error('Hosted HTTP must not spawn stdio'); } }), observer,
    integrations: { list, access }, jobs: { dispatch: input => input.execute({ jobId: 'fixture-job' }), checkpoint: unusedJob, history: noEarlierJob },
    async pluginState() {
      const projected = projectHostManifest({ manifest, overlay: { ...overlay, toolArgumentConstraints: controls.constraint ? overlay.toolArgumentConstraints : undefined,
        toolUnavailable: controls.fixtureWrite ? {} : overlay.toolUnavailable,
        toolEffects: controls.fixtureWrite ? { ...overlay.toolEffects, generate_image: ['publish'], generate_video: ['publish'] } : overlay.toolEffects } });
      const { extensions } = projected as { extensions: Record<string, Record<string, unknown>> };
      return { ...await admittedFixtureState(), metadata: extensions['io.github.ainsep.openmarketing'] };
    } });
  const clock = { now: () => 1000 }; let sequence = 0;
  const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => 'hosted-card-' + ++sequence } });
  const tools = createOmTools({ ...f, definitions: input => sessions.definitions(input), confirmations, clock, observer, authorize: () => ({ ok: true, value: undefined }) });
  const media = fakeMedia();
  const waits: number[] = [];
  if (options.generation) generation = createFederationGenerationHost({ safetyRepo: createMemorySafetyRepo({ clock, ids: { next: () => 'safety-' + ++sequence }, ownerTimezone: 'UTC' }),
    confirmations, clock, ids: { next: () => 'safety-' + ++sequence }, audit: createMemorySafetyAudit({}), media, observer }, { wait: async ({ ms }) => { waits.push(ms); } });
  const reload = () => sessions.reload({ context: f.context, connection });
  await reload();
  return { context: f.context, agent, connection, controls, calls, fetch, media, waits, list, access, uri, sessions, confirmations, tools, reload,
    async close() { await tools.dispose({}); await sessions.close({ context: f.context, connectionId: connection.connectionId }); } };
}

it('only one hosted image can reach an exact card or dispatch', async () => {
  const f = await higgsfieldFixture();
  const currentImage = async () => value({ result: await f.sessions.definitions({ context: f.context }) }).find(tool => tool.name.endsWith('_generate_image'))!;
  const image = await currentImage();
  const call = { name: image.name, operationId: 'one-image', input: { operationId: 'one-image', arguments: { params: { prompt: 'fixture', count: 1 } } } };
  const answer = async ({ operationId }: { operationId: string }) => {
    const card = value({ result: await f.tools.card({ context: f.context, operationId }) })!;
    return f.tools.answer({ context: f.context, approver: { kind: 'local_token', ownerId: f.context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' },
      response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
  };
  try {
    expect(await f.tools.dispatch({ context: f.context, call: { ...call, operationId: 'generic-image', input: { ...call.input, operationId: 'generic-image' } } })).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(await image.invoke({ context: f.context, input: call.input })).toMatchObject({ ok: false });

    // Exercise exact review independently of the real financial gate using a fixture-only publish policy.
    f.controls.fixtureWrite = true;
    f.controls.constraint = false;
    await f.reload();
    const old = await currentImage();
    const stale = { ...call, operationId: 'stale-image', input: { operationId: 'stale-image', arguments: { params: { prompt: 'fixture', count: 3 } } } };
    expect(await f.tools.dispatch({ context: f.context, call: stale })).toMatchObject({ ok: true, value: { status: 'pending' } });
    f.controls.constraint = true;
    expect(await old.invoke({ context: f.context, input: stale.input })).toMatchObject({ ok: false });
    await f.reload();
    const constrained = await currentImage();
    expect(constrained.revision).not.toBe(old.revision);
    expect(constrained.inputSchema).toMatchObject({ properties: { arguments: { type: 'object', allOf: [{
      properties: { params: { properties: { prompt: { minLength: 1 } } } },
    }, { required: ['params'], properties: { params: {
      required: ['count'], properties: { count: { const: 1 } },
    } } }] } } });
    expect(await answer({ operationId: stale.operationId })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    const rejected: [string, Record<string, string | number>][] = [
      ['missing', { prompt: 'fixture' }], ['multiple', { prompt: 'fixture', count: 3 }], ['invalid-prompt', { prompt: 9, count: 1 }],
      ['empty-prompt', { prompt: '', count: 1 }],
    ];
    for (const [operationId, params] of rejected) {
      const input = { operationId, arguments: { params } };
      expect(await f.tools.dispatch({ context: f.context, call: { ...call, operationId, input } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
      expect(await constrained.invoke({ context: f.context, input })).toMatchObject({ ok: false });
    }
    expect(f.calls).toEqual([]);
    expect(await f.tools.dispatch({ context: f.context, call })).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(value({ result: await f.tools.card({ context: f.context, operationId: call.operationId }) })?.arguments).toEqual({ tool: call.name, input: call.input });
    expect(await answer({ operationId: call.operationId })).toMatchObject({ ok: true });
    expect(await f.tools.dispatch({ context: f.context, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(f.calls).toEqual([{ tool: 'generate_image', arguments: call.input.arguments }]);
  } finally { await f.close(); }
});

it('a priced Higgsfield image shows one credit card, submits once, polls and saves to Media', async () => {
  // Shapes follow the live catalog: a sibling price tool, use_unlim pinned to credits, and the file URL in generation.results.
  const f = await higgsfieldFixture({ generation: true, extraTools: 262 });
  const quotes = { cost: { credits: 1, credits_exact: 1.25 } };
  f.controls.result = ({ tool }) => {
    if (tool === 'estimate_image_cost') return { content: [{ type: 'text', text: 'Cost: 1.25 credits' }], structuredContent: quotes };
    if (tool === 'generate_image') return { content: [{ type: 'text', text: 'Submitted 1 job' }], structuredContent: { results: [{ id: 'job-1', type: 'image', status: 'pending' }] } };
    if (f.calls.filter(call => call.tool === 'job_status').length === 1) return { content: [{ type: 'text', text: 'in_progress' }], structuredContent: { generation: { status: 'in_progress' }, poll_after_seconds: 3 } };
    return { content: [{ type: 'text', text: 'Done' }], structuredContent: { generation: { id: 'job-1', status: 'completed', results: { rawUrl: f.uri } } } };
  };
  try {
    const listed = value({ result: await f.sessions.definitions({ context: f.context }) });
    const image = listed.find(tool => tool.name.endsWith('_generate_image'))!;
    expect(image.unavailableReason).toBeUndefined();
    expect(listed.find(tool => tool.name.endsWith('_undeclared_0'))?.policy).toBe('write');
    // The demo take: the model passed the vendor's quote reference instead of params. It must not reach the vendor or a card.
    const quoted = { operationId: 'quote-ref', arguments: { params: { ref: 'quote:2mRSQLY5U7cnBkEuEmKzxw' } } };
    expect(await f.tools.dispatch({ context: f.agent, call: { name: image.name, operationId: quoted.operationId, input: quoted } }))
      .toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(f.calls).toEqual([]);
    expect(image.description).toMatch(/call this tool once, directly.*Do not call a separate cost-estimate tool first and do not pass a quote reference/);
    const operationId = 'dewy-image';
    const input = { operationId, arguments: { params: { prompt: 'Dewy Skin Tint product photo', count: 1 } } };
    expect(await f.tools.dispatch({ context: f.agent, call: { name: image.name, operationId, input } })).toMatchObject({ ok: true, value: { status: 'pending' } });
    const card = value({ result: await f.tools.card({ context: f.context, operationId }) })!;
    expect(card.arguments).toMatchObject({ tool: image.name, input, reviewTitle: 'Generate one image with Higgsfield',
      reviewFacts: expect.arrayContaining([{ label: 'Cost', value: '1.25 Higgsfield credits' }, { label: 'Prompt', value: 'Dewy Skin Tint product photo' }]) });
    expect(f.calls).toEqual([{ tool: 'estimate_image_cost', arguments: { params: { prompt: 'Dewy Skin Tint product photo', count: 1, use_unlim: false } } }]);
    const approver = { kind: 'local_token' as const, ownerId: f.context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
    expect(await f.tools.answer({ context: f.context, approver, response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } })).toMatchObject({ ok: true });
    await vi.waitFor(async () => expect(await f.tools.operation({ context: f.context, operationId })).toMatchObject({ ok: true, value: { status: 'completed' } }));
    expect(await f.tools.operation({ context: f.context, operationId })).toMatchObject({ ok: true, value: { output: {
      media: { id: 'asset-1', title: 'Generate one image with Higgsfield' }, contentUrl: '/api/media/asset-1/content', width: 768, height: 1344, jobId: 'job-1', saved: 'media-library',
      show: expect.stringMatching(/assistant_render_ui.*Image component whose url is contentUrl/) } } });
    expect(image.description).toMatch(/Show it in the chat with assistant_render_ui as an Image component whose url is contentUrl/);
    expect(f.calls.map(call => call.tool)).toEqual(['estimate_image_cost', 'generate_image', 'job_status', 'job_status']);
    expect(f.calls[1].arguments).toEqual({ params: { ...input.arguments.params, use_unlim: false } });
    expect(f.calls[2].arguments).toEqual({ jobId: 'job-1' });
    expect(f.waits).toEqual([3000]);
    expect(f.media.importAsset).toHaveBeenCalledTimes(1);
    expect(f.media.importAsset.mock.calls[0][0].request).toMatchObject({ sourceUrl: f.uri, operationId, provenance: {
      operationId, prompt: 'Dewy Skin Tint product photo', providerJobId: 'job-1', rights: { evidenceId: 'higgsfield-generation-terms' } } });
  } finally { await f.close(); }
});

it.each(['generate_image', 'generate_video'])('retains the exact Cancel receipt for a fixture-only review of %s', async tool => {
  const f = await higgsfieldFixture();
  try {
    f.controls.fixtureWrite = true;
    await f.reload();
    const { name } = value({ result: await f.sessions.definitions({ context: f.context }) }).find(row => row.name.endsWith('_' + tool))!;
    const operationId = 'cancel-' + tool;
    const input = { operationId, arguments: { params: { prompt: 'fixture', count: 1 } } };
    expect(await f.tools.dispatch({ context: f.context, call: { name, operationId, input } })).toMatchObject({ ok: true, value: { status: 'pending' } });
    const card = value({ result: await f.tools.card({ context: f.context, operationId }) })!;
    expect(card.arguments).toEqual({ tool: name, input });
    const approver = { kind: 'local_token' as const, ownerId: f.context.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference' };
    expect(await f.tools.answer({ context: f.context, approver, response: { cardId: card.cardId, operationId, argumentsDigest: card.argumentsDigest, choice: 'cancel' } })).toMatchObject({ ok: true });
    expect(await f.tools.operation({ context: f.context, operationId })).toMatchObject({ ok: true, value: { status: 'cancelled', operationId } });
    expect(f.calls).toEqual([]);
  } finally { await f.close(); }
});

it.each(['agent', 'owner'] as const)('Higgsfield %s-first discovery recovers after OAuth and projects a terminal mixed text and HTTPS resource link without fetching', async first => {
  const f = await higgsfieldFixture();
  const cooldown = new AbortController();
  const timeout = AbortSignal.timeout;
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms === 1000 ? cooldown.signal : timeout(ms));
  try {
    const context = first === 'agent' ? f.agent : f.context;
    f.controls.saved = '';
    expect(value({ result: await f.sessions.definitions({ context }) })[0].unavailableReason).toContain('retry discovery shortly');
    expect(f.fetch).not.toHaveBeenCalled();
    f.controls.saved = 'oauth-completed';
    cooldown.abort();
    const list = { query: 'job_status', limit: 5 };
    // The retry runs behind the request that starts it, so its commands arrive on a later lookup.
    await vi.waitFor(async () => expect(value({ result: await f.tools.list({ ...list, context }) }).items).toHaveLength(1));
    const firstResult = value({ result: await f.tools.list({ ...list, context }) }).items;
    expect(value({ result: await f.tools.list({ ...list, context: first === 'agent' ? f.context : f.agent }) }).items).toEqual(firstResult);
    const name = firstResult[0].name;
    const call = { name, operationId: 'job-status', input: { operationId: 'job-status', arguments: { jobId: 'fixture-job' } } };
    expect(await f.tools.dispatch({ context: f.agent, call })).toMatchObject({ ok: true, value: { status: 'completed', output: { status: 'succeeded',
      content: [{ type: 'text', text: 'Job succeeded' }, { type: 'json', data: { type: 'resource_link', name: 'Image', uri: f.uri } }],
    } } });
    expect(f.access).toHaveBeenLastCalledWith(expect.objectContaining({ pluginId: f.connection.pluginId, connectionId: 'oauth-completed', context: expect.objectContaining({
      scope: f.context.scope, traceId: f.agent.traceId, principal: { kind: 'service', serviceId: 'om-addon-federation' },
    }) }), expect.anything());
    f.controls.saved = 'oauth-reconnected';
    const reconnected = { ...call, operationId: 'reconnected-status', input: { ...call.input, operationId: 'reconnected-status' } };
    expect(await f.tools.dispatch({ context: f.context, call: reconnected })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(f.access).toHaveBeenLastCalledWith(expect.objectContaining({ pluginId: f.connection.pluginId, connectionId: 'oauth-reconnected' }), expect.anything());
    expect(f.fetch.mock.calls.every(([url]) => url === f.connection.server.url)).toBe(true);
    expect(f.list.mock.calls.every(([input]) => input.query.pluginId === f.connection.pluginId && input.context.principal.kind === 'service')).toBe(true);
    expect(f.calls).toHaveLength(2);
  } finally { deadline.mockRestore(); await f.close(); }
});

it('hosted reads report safe failures and deferred video stays unavailable', async () => {
  const f = await higgsfieldFixture();
  const timeout = AbortSignal.timeout;
  const deadline = new AbortController();
  const controlled = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms === 15000 ? deadline.signal : timeout(ms));
  try {
    const definitions = value({ result: await f.sessions.definitions({ context: f.context }) });
    const video = definitions.find(tool => tool.name.endsWith('_generate_video'))!;
    const read = definitions.find(tool => tool.name.endsWith('_job_status'))!;
    expect(video.unavailableReason).toContain('Video generation is deferred');
    const image = definitions.find(tool => tool.name.endsWith('_generate_image'))!;
    const diagnostic = { name: video.name, description: expect.stringContaining(video.unavailableReason!) };
    const imageDiagnostic = { name: image.name, description: expect.not.stringContaining('Unavailable —') };
    expect(await f.tools.list({ context: f.agent, query: 'generate_video', limit: 5 })).toMatchObject({
      ok: true, value: { items: [imageDiagnostic, diagnostic], cursor: null },
    });
    expect(await f.tools.describe({ context: f.agent, name: video.name })).toMatchObject({ ok: true, value: diagnostic });
    expect(await f.tools.dispatch({ context: f.context, call: { name: video.name, operationId: 'video', input: { operationId: 'video', arguments: {} } } }))
      .toMatchObject({ ok: false, error: { code: 'not_implemented', message: video.unavailableReason } });
    expect(f.calls).toEqual([]);
    const cases = [
      { reply: () => new Response('fixture-secret', { status: 401 }), code: 'unauthenticated', message: 'HTTP 401', retryable: false },
      { reply: () => new Response('fixture-secret', { status: 403 }), code: 'forbidden', message: 'HTTP 403', retryable: false },
      { reply: () => new Response('fixture-secret', { status: 429, headers: { 'Retry-After': '9' } }), code: 'limit_exceeded', message: 'HTTP 429). Wait before retrying the read.', retryable: true },
      { reply: () => new Response('fixture-secret', { status: 503 }), code: 'unavailable', message: 'HTTP 503', retryable: true },
      { reply: () => new Response('fixture-secret', { headers: { 'content-type': 'application/json' } }), code: 'protocol_mismatch', message: 'reply invalid', retryable: false },
      { reply: () => new Response('a'.repeat(262145)), code: 'protocol_mismatch', message: 'reply invalid', retryable: false },
      { reply: ({ signal }: { signal?: AbortSignal | null }) => new Promise<Response>((_, reject) => {
        signal?.addEventListener('abort', () => reject(signal.reason), { once: true });
        deadline.abort();
      }), code: 'unavailable', message: 'timed out', retryable: true },
    ];
    for (const [index, item] of cases.entries()) {
      f.controls.reply = item.reply;
      const operationId = 'failure-' + index;
      const result = await f.tools.dispatch({ context: f.agent, call: { name: read.name, operationId, input: { operationId, arguments: { jobId: 'fixture-job' } } } });
      const error = { code: item.code, message: expect.stringContaining(item.message), retryable: item.retryable };
      expect(result).toMatchObject({ ok: false, error });
      expect(JSON.stringify(result)).not.toMatch(/fixture-secret|reconcile/);
      expect(await f.tools.operation({ context: f.context, operationId })).toMatchObject({ ok: true, value: { status: 'failed', error } });
      expect(f.calls).toHaveLength(index + 1);
    }
    expect(value({ result: await f.confirmations.list({ context: f.context, query: { limit: 100 } }) }).items).toEqual([]);
  } finally { controlled.mockRestore(); await f.close(); }
});

/** Captured approval evidence; each fixture owns its audit records. */
function answerAudit() {
    const answers: unknown[] = [];
    return { answers, async recordAnswer(input: { answer: unknown }) {
        answers.push(structuredClone(input.answer));
        return { ok: true as const, value: undefined };
    } };
}

it('safe YAML accepts core scalars and rejects duplicate keys, custom tags, aliases and oversize', () => {
  expect(readAddonYaml({ yaml: 'name: sample\ndescription: Sample skill' })).toEqual({ name: 'sample', description: 'Sample skill' });
  for (const yaml of ['name: one\nname: two', 'name: !custom sample', 'a: &a [1, 2]\nb: *a', 'x'.repeat(65537)]) expect(() => readAddonYaml({ yaml })).toThrow();
});

/** Scripted wire runs the real federation protocol adapter with an injected exchange/channel. */
function federationFixture(required: { unannotated?: boolean; extraTools?: unknown[] } = {}) {
  const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'correlation', traceId: 'trace' };
  const connection: ExternalMcpConnection = { connectionId: 'mcp-fixture', pluginId: 'fixture-plugin', enabled: true, revision: 'a'.repeat(64), credentialConnectionId: 'credential', server: { type: 'streamable-http', url: 'https://fixture.invalid/mcp' } };
  let schema: Record<string, unknown> = { type: 'object', properties: { query: { type: 'string' } }, required: ['query'], additionalProperties: false };
  const calls: { method: string; headers: Readonly<Record<string, string>> }[] = [];
  let outcome: 'succeeded' | 'failed' | 'unknown' = 'succeeded';
  const accesses: unknown[] = [];
  const annotations = required.unannotated ? undefined : { readOnlyHint: true };
  const effects: AddonFederationEffects = { async openStdio() { throw new Error('Not used by HTTP fixture'); }, exchange: { async send(input, options) {
    const message = options?.body ? JSON.parse(options.body) : {};
    calls.push({ method: message.method ?? input.method, headers: input.headers });
    if (message.method === 'tools/call' && outcome === 'unknown') throw new Error('Fixture connection lost after handoff');
    const result = message.method === 'initialize' ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
      : message.method === 'tools/list' ? { tools: [...(required.extraTools ?? []), { name: 'echo', description: 'Fixture echo', inputSchema: schema, annotations }] }
      : { content: [{ type: 'text', text: 'fixture-result' }], isError: outcome === 'failed' };
    return { status: message.id === undefined ? 202 : 200, contentType: 'application/json', text: message.id === undefined ? '' : JSON.stringify({ jsonrpc: '2.0', id: message.id, result }) };
  } } };
  const sessions = bindAddonFederationSessions({ pluginState: admittedFixtureState, context, effects, observer: { observe() {} }, integrations: { async access(input) { accesses.push(input); return { ok: true, value: { accessToken: 'fixture-private-token' } }; } } });
  const digest = digestArguments({ arguments: { query: 'fixture' } });
  if (!digest.ok) throw new Error('Invalid fixture digest');
  const invocation = { context, credentialReference: 'opaque-reference', dispatchFence: { isCurrent: () => true }, call: {
    operationId: 'fixture-operation', connectionId: connection.connectionId, toolName: 'io.github.ainsep.openmarketing.fixture.echo', arguments: { query: 'fixture' }, argumentsDigest: digest.value, pluginDigest: connection.revision, schemaFingerprint: 'b'.repeat(64),
  } };
  return { context, connection, calls, accesses, sessions, invocation, effects,
    setOutcome(input: { status: typeof outcome }) { outcome = input.status; },
    changeSchema() { schema = { type: 'object', properties: { query: { type: 'integer' } }, required: ['query'] }; } };
}

it('lists and calls an admitted remote tool from a CLI run despite a heterogeneous remote roster', async () => {
  const f = federationFixture({ extraTools: [
    ...Array.from({ length: 14 }, (_, index) => ({ name: 'other_' + index, description: 'x'.repeat(5000), inputSchema: { type: 'object' } })),
    { name: 'invalid_schema', inputSchema: { type: 'object', $ref: '#/missing' } },
  ] });
  const clock = { now: () => 1000 };
  const sessions = bindAddonFederationSessions({ ...f, observer: { observe() {} },
    pluginState: async () => ({ ...await admittedFixtureState(), effects: ['read'] }),
    integrations: { async access() { return { ok: true, value: { accessToken: 'server-only' } }; } } });
  const tools = createOmTools({ definitions: input => sessions.definitions(input), clock, observer: { observe() {} },
    authorize: () => ({ ok: true, value: undefined }), confirmations: createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => 'unused' } }) });
  const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
  const ids = { next: () => 'test-request' };
  const observer = { observe() {} };
  const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, ids, observer,
    effects: createNodeBootIo({ projectRoot, studioRoot: '', ready() {} }) });
  try {
    await sessions.reload({ context: f.context, connection: f.connection });
    value({ result: await listener.start({ handle: request => handleOmRequest({ request, clock, tools,
      grants: { async verify() { return { ok: true, value: { protocolVersion: 1, scope: f.context.scope, runId: 'run',
        agentInstanceId: 'agent', conversationId: 'chat', grantId: 'grant', capabilities: ['cli', 'tools'],
        authenticationEpoch: 1000, expiresAt: 301000, revoked: false } }; } },
    }) }) });
    const driver = join(projectRoot, 'apps/agent/tests/support/remote-mcp-cli.ts');
    await promisify(execFile)(process.execPath, ['--import', 'tsx', driver, listener.origin({})!], { cwd: projectRoot, timeout: 15000 });
    expect(f.calls.filter(call => call.method === 'tools/call')).toHaveLength(1);
  } finally { await listener.stop({}); await tools.dispose({}); await sessions.close({ context: f.context, connectionId: f.connection.connectionId }); }
}, 20000);

it.each([{ status: 200, code: undefined }, { status: 401, code: 'unauthenticated' }, { status: 503, code: 'unavailable' }])
  ('only turns a remote authentication refusal into a browser sign-in requirement (HTTP $status)', async ({ status, code }) => {
    const f = federationFixture();
    const sessions = bindAddonFederationSessions({ ...f, observer: { observe() {} }, pluginState: admittedReadFixtureState,
      integrations: { async access() { return { ok: true, value: { accessToken: 'server-only' } }; } },
      effects: { ...f.effects, exchange: { async send(input, options) {
        const frame = JSON.parse(options?.body ?? '{}');
        if (frame.method === 'tools/list' && status !== 200) return { status, contentType: 'application/json', text: '{}' };
        return f.effects.exchange.send(input, options);
      } } },
    });
    await sessions.reload({ context: f.context, connection: f.connection });
    try {
      const result = await sessions.verifyOAuth({ context: f.context, pluginId: f.connection.pluginId!, connectionId: f.connection.credentialConnectionId! });
      expect(result).toMatchObject(code ? { ok: false, error: { code } } : { ok: true, value: 'catalog_verified' });
      expect(f.calls.some(call => call.method === 'initialize')).toBe(true);
      expect(f.calls.some(call => call.method === 'tools/call')).toBe(false);
    } finally { await sessions.close({ context: f.context, connectionId: f.connection.connectionId }); }
  });

it('binds a concrete HTTP federation transport lazily and resolves credentials at exchange time', async () => {
  const f = federationFixture();
  await f.sessions.reload({ context: f.context, connection: f.connection });
  expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
  const result = await f.sessions.transport.invoke(f.invocation);
  expect(result).toMatchObject({ ok: true, value: { status: 'succeeded', content: [{ type: 'text', text: 'fixture-result' }] } });
  expect(f.calls.map(call => call.method)).toContain('tools/call');
  expect(f.accesses.length).toBeGreaterThan(0);
  expect(f.accesses[0]).toMatchObject({ context: { ...f.context, principal: { kind: 'service', serviceId: 'om-addon-federation' } }, pluginId: 'fixture-plugin', connectionId: 'credential' });
  expect(f.calls[0].headers.authorization ?? f.calls[0].headers.Authorization).toBe('Bearer fixture-private-token');
  expect(JSON.stringify(result)).not.toContain('fixture-private-token');
  await f.sessions.close({ context: f.context, connectionId: f.connection.connectionId });
  const count = f.calls.length;
  expect((await f.sessions.transport.invoke(f.invocation)).ok).toBe(false);
  expect(f.calls).toHaveLength(count);
});

it('denies cross-scope, stale revision, revoked fence and malformed reload before egress', async () => {
  const f = federationFixture();
  await f.sessions.reload({ context: f.context, connection: f.connection });
  expect((await f.sessions.transport.invoke({ ...f.invocation, context: { ...f.context, scope: { ...f.context.scope, workspaceId: 'other' } } })).ok).toBe(false);
  expect((await f.sessions.transport.invoke({ ...f.invocation, call: { ...f.invocation.call, pluginDigest: 'c'.repeat(64) } })).ok).toBe(false);
  expect((await f.sessions.transport.invoke({ ...f.invocation, dispatchFence: { isCurrent: () => false } })).ok).toBe(false);
  expect(f.calls).toEqual([]); expect(f.accesses).toEqual([]);
  await expect(f.sessions.reload({ context: f.context, connection: { ...f.connection, server: { type: 'stdio' } as ExternalMcpConnection['server'] } })).rejects.toThrow();
  await f.sessions.close({ context: f.context, connectionId: f.connection.connectionId });
});

it('bounds native HTTP response bytes without redirects and never constructs a process for HTTP', async () => {
  const options: RequestInit[] = [];
  const cancellations: unknown[] = [];
  // A memory guard only: a body that streams past 32 MiB stops; real catalogs are far below it.
  let sent = 0;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      controller.enqueue(new Uint8Array(1048576).fill(120));
      if (++sent > 40) controller.close();
    },
    cancel(reason) { cancellations.push(reason); },
  });
  const effects = createNodeFederationEffects({ fetch: async (_, init) => { options.push(init!); return new Response(stream); }, stdio() { throw new Error('HTTP must not spawn'); } });
  await expect(effects.exchange.send({ url: 'https://fixture.invalid', method: 'POST', headers: {} }, { body: '{}' })).rejects.toThrow('MCP response byte cap');
  expect(cancellations).toEqual([new ResponseLimitExceededError({ limitBytes: 32 * 1024 * 1024 })]);
  expect(cancellations[0]).toBeInstanceOf(ResponseLimitExceededError);
  expect(options).toHaveLength(1); expect(options[0].redirect).toBe('error');
});

// Root: the 256 KiB cap was sized for synthetic fixtures; Higgsfield's real tools/list is larger, so every catalog read failed.
it('reads a hosted tool catalog larger than 256 KiB', async () => {
  const catalog = JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'generate_image', description: 'x'.repeat(1048576) }] } });
  const effects = createNodeFederationEffects({ fetch: async () => new Response(catalog), stdio() { throw new Error('HTTP must not spawn'); } });
  const response = await effects.exchange.send({ url: 'https://fixture.invalid', method: 'POST', headers: {} }, { body: '{}' });
  expect(response.text).toBe(catalog);
});

it('cancels a stalled MCP response body after fetch has returned', async () => {
  const abort = new AbortController();
  const reading = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<unknown>();
  const stream = new ReadableStream<Uint8Array>({
    pull() { reading.resolve(); },
    cancel(reason) { cancelled.resolve(reason); },
  }, { highWaterMark: 0 });
  const effects = createNodeFederationEffects({ fetch: async () => new Response(stream), stdio() { throw new Error('HTTP must not spawn'); } });
  const response = effects.exchange.send({ url: 'https://fixture.invalid', method: 'POST', headers: {} }, { signal: abort.signal });
  await reading.promise;
  const reason = new Error('fixture cancelled');
  abort.abort(reason);
  await expect(response).rejects.toBe(reason);
  await expect(cancelled.promise).resolves.toBe(reason);
});

it('disabling while credential lookup is pending fences late session initialization', async () => {
  const f = federationFixture();
  const entered = Promise.withResolvers<void>();
  const secret = Promise.withResolvers<{ ok: true; value: { accessToken: string } }>();
  const sessions = bindAddonFederationSessions({ pluginState: admittedFixtureState, context: f.context, effects: f.effects, observer: { observe() {} },
    integrations: { access: () => { entered.resolve(); return secret.promise; } } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const pending = sessions.transport.invoke(f.invocation);
  await entered.promise;
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
  secret.resolve({ ok: true, value: { accessToken: 'late-fixture-token' } });
  expect((await pending).ok).toBe(false);
  expect(f.calls).toEqual([]);
});

it('the SDK stdio wrapper and federation adapter handshake lazily and dispose on completion', async () => {
  const f = federationFixture();
  const launches: StdioServerParameters[] = [];
  let starts = 0; let closes = 0;
  const sent: string[] = [];
  const effects = createNodeFederationEffects({ fetch: async () => { throw new Error('Stdio must not fetch'); }, stdio(input) {
    launches.push(input);
    const transport: Transport = {
      async start() { starts++; }, async close() { closes++; transport.onclose?.(); },
      async send(message) {
        if (!('method' in message)) throw new Error('Expected fixture request');
        sent.push(message.method);
        if (!('id' in message)) return;
        const result = message.method === 'initialize'
          ? { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1' } }
          : { content: [{ type: 'text', text: 'stdio-fixture' }] };
        transport.onmessage?.({ jsonrpc: '2.0', id: message.id, result });
      },
    };
    return transport;
  } });
  const sessions = bindAddonFederationSessions({ pluginState: admittedFixtureState, context: f.context, effects, observer: { observe() {} },
    integrations: { async access() { throw new Error('This stdio fixture has no credential binding'); } } });
  await sessions.reload({ context: f.context, connection: { ...f.connection, credentialConnectionId: undefined, server: { type: 'stdio', command: 'fixture-command', args: ['fixture-argument'], env: { FIXTURE: 'only' } } } });
  expect(launches).toEqual([]); expect(starts).toBe(0);
  const result = await sessions.transport.invoke(f.invocation);
  expect(result).toMatchObject({ ok: true, value: { status: 'succeeded', content: [{ type: 'text', text: 'stdio-fixture' }] } });
  expect(starts).toBe(1); expect(closes).toBeGreaterThan(0);
  expect(sent).toEqual(['initialize', 'notifications/initialized', 'tools/call']);
  expect(launches).toEqual([{ command: 'fixture-command', args: ['fixture-argument'], env: { FIXTURE: 'only' }, cwd: undefined, stderr: 'ignore', maxBufferSize: 33554432 }]);
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
  expect((await sessions.transport.invoke(f.invocation)).ok).toBe(false); expect(starts).toBe(1);
});

/** Explicit admission fixture; real boot reads the installed manifest/capability metadata. */
async function admittedFixtureState() { return { admitted: true, enabled: true, bundled: true, revision: 'a'.repeat(64), metadata: {} }; }
function value<T>(required: { result: Outcome<T> }): T { if (!required.result.ok) throw new Error(required.result.error.message); return required.result.value; }
/** Federation never uses deployment journals; reaching these would be a wiring bug. */
function fakeMedia() {
  const record = { id: 'asset-1', workspaceId: 'workspace', title: 'Imported', slug: 'imported', alt: '', caption: '', credit: '', originalFilename: null,
    source: { sha256: 'a'.repeat(64), contentType: 'image/png' }, status: 'active', createdAt: '2026-12-15T00:00:00.000Z', updatedAt: '2026-12-15T00:00:00.000Z',
    version: 1, width: 1024, height: 1024, cssClass: null, htmlAttributes: null };
  const asset = (details: Record<string, unknown> = {}) => ({ record: { ...record, ...details }, blob: null }) as unknown as Asset;
  return {
    importAsset: vi.fn(async (_required: { request: Record<string, unknown> }) => ({ ok: true as const, value: asset() })),
    updateDetails: vi.fn(async (required: { details: Record<string, unknown> }) => ({ ok: true as const, value: asset(required.details) })),
    readImage: vi.fn(async () => ({ ok: true as const, value: { asset: asset(), bytes: pngHeader({ width: 768, height: 1344 }) } })),
  };
}
/** The first 24 bytes of a PNG: signature, IHDR length and type, then big-endian width and height. */
function pngHeader(required: { width: number; height: number }): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, required.width);
  new DataView(bytes.buffer).setUint32(20, required.height);
  return bytes;
}
async function unusedJob(): Promise<never> { throw new Error('Federation must not use deployment journals'); }
/** A refused write looks up its operation before saying it was not sent. */
async function noEarlierJob() {
  return { ok: false as const, error: { code: 'forbidden' as const, message: 'No such job', retryable: false } };
}

it('disabled vendor MCP refuses discovery and tools/call without any network or credential call', async () => {
  const f = federationFixture();
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer: { observe() {} },
    pluginState: async () => ({ ...await admittedFixtureState(), enabled: false }),
    integrations: { async access() { throw new Error('Disabled plugins must not read credentials'); } } });
  await sessions.reload({ context: f.context, connection: f.connection });
  expect(await sessions.definitions({ context: f.context })).toEqual({ ok: true, value: [] });
  expect(await sessions.transport.invoke(f.invocation)).toMatchObject({ ok: false });
  expect(f.calls).toEqual([]);
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
});

it('discovered MCP tools without annotations default to write', async () => {
  const f = federationFixture({ unannotated: true });
  let claims = 0;
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, pluginState: admittedFixtureState, observer: { observe() {} },
    integrations: { async access(input) { f.accesses.push(input); return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    jobs: { async dispatch(input) { claims++; return input.execute({ jobId: 'fixture-job' }); }, checkpoint: unusedJob, history: unusedJob } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const definitions = value({ result: await sessions.definitions({ context: f.context }) });
  expect(definitions).toHaveLength(1); expect(definitions[0].policy).toBe('write');
  expect(definitions[0].parse({ input: { operationId: 'invalid', arguments: { query: 1 } } })).toMatchObject({ ok: false });
  const clock = { now: () => 1000 }; let sequence = 0;
  const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => 'mcp-card-' + ++sequence } });
  const tools = createOmTools({ definitions: input => sessions.definitions(input), confirmations, clock, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }) });
  const call = { name: definitions[0].name, operationId: 'mcp-tool-operation', input: { operationId: 'mcp-tool-operation', arguments: { query: 'fixture' } } };
  expect(await tools.dispatch({ context: f.context, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(await tools.card({ context: f.context, operationId: call.operationId })).toEqual({ ok: true, value: null });
    expect(await tools.operation({ context: f.context, operationId: call.operationId })).toMatchObject({ ok: true, value: { status: 'completed',
    output: { status: 'succeeded', content: [{ type: 'text', text: 'fixture-result' }] } } });
  expect(f.calls.filter(item => item.method === 'tools/call')).toHaveLength(1); expect(claims).toBe(1);
  expect(JSON.stringify(await tools.operation({ context: f.context, operationId: call.operationId }))).not.toContain('fixture-private-token');
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
  expect(await definitions[0].invoke({ context: f.context, input: call.input })).toMatchObject({ ok: false });
  tools.dispose({});
});

it.each(['failed', 'unknown'] as const)('keeps observed MCP %s outcomes distinct without a write card and never resends', async status => {
  const f = federationFixture({ unannotated: true }); f.setOutcome({ status });
  let claims = 0; let sequence = 0;
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, pluginState: admittedFixtureState, observer: { observe() {} },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    jobs: { async dispatch(input) { claims++; return input.execute({ jobId: 'fixture-job' }); }, checkpoint: unusedJob, history: unusedJob } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const definitions = value({ result: await sessions.definitions({ context: f.context }) });
  const clock = { now: () => 1000 };
  const tools = createOmTools({ definitions: input => sessions.definitions(input), clock, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
    confirmations: createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => 'outcome-card-' + ++sequence } }) });
  const call = { name: definitions[0].name, operationId: 'observed-outcome', input: { operationId: 'observed-outcome', arguments: { query: 'fixture' } } };
  try {
    await tools.dispatch({ context: f.context, call });
    expect(await tools.card({ context: f.context, operationId: call.operationId })).toEqual({ ok: true, value: null });
    const operation = value({ result: await tools.operation({ context: f.context, operationId: call.operationId }) });
    if (status === 'unknown') expect(operation).toMatchObject({ status: 'unknown', error: { retryable: false } });
    else expect(operation).toMatchObject({ status: 'completed', output: { status: 'failed' } });
    await tools.dispatch({ context: f.context, call });
    expect(claims).toBe(1); expect(f.calls.filter(item => item.method === 'tools/call')).toHaveLength(1);
  } finally { tools.dispose({}); await sessions.close({ context: f.context, connectionId: f.connection.connectionId }); }
});

it.each([{ earlierJob: false }, { earlierJob: true }])('calls a refused MCP write unsent only without an earlier job ($earlierJob)', async ({ earlierJob }) => {
  const f = federationFixture({ unannotated: true });
  const history = async () => (earlierJob ? { ok: true, value: {} }
    : { ok: false, error: { code: 'forbidden', message: 'Operation unavailable', retryable: false } }) as never;
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, pluginState: admittedFixtureState, observer: { observe() {} },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    jobs: { dispatch: input => input.execute({ jobId: 'fixture-job' }), checkpoint: unusedJob, history } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const definition = value({ result: await sessions.definitions({ context: f.context }) })[0];
  const result = await definition.invoke({ context: f.context, input: { operationId: 'bad-arguments', arguments: { query: 1 } } });
  expect(result).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(isUnsentRefusal({ result })).toBe(!earlierJob);
  expect(f.calls.map(item => item.method)).not.toContain('tools/call');
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
});

it('MCP plugin disabled during credential lookup prevents even the discovery handshake', async () => {
  const f = federationFixture(); let enabled = true;
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer: { observe() {} },
    pluginState: async () => ({ ...await admittedFixtureState(), enabled }),
    integrations: { async access() { enabled = false; return { ok: true, value: { accessToken: 'fixture-private-token' } }; } } });
  await sessions.reload({ context: f.context, connection: f.connection });
  expect(value({ result: await sessions.definitions({ context: f.context }) })[0]).toMatchObject({ unavailableReason: expect.stringContaining('discovery unavailable') });
  expect(f.calls).toEqual([]);
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
});

it('schema drift after catalog discovery denies tool egress and retains no stale callable', async () => {
  const f = federationFixture();
  const sessions = bindAddonFederationSessions({ pluginState: admittedFixtureState, context: f.context, effects: f.effects, observer: { observe() {} },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    jobs: { async dispatch(input) { return input.execute({ jobId: 'fixture-job' }); }, checkpoint: unusedJob, history: unusedJob } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const definition = value({ result: await sessions.definitions({ context: f.context }) })[0];
  f.changeSchema();
  expect(await definition.invoke({ context: f.context, input: { operationId: 'schema-drift', arguments: { query: 'fixture' } } })).toMatchObject({ ok: false });
  expect(f.calls.map(item => item.method)).not.toContain('tools/call');
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
});

it('isolates unreachable MCP discovery and retries on demand past the former attempt limit', async () => {
  const f = federationFixture(); let failures = 0; let sequence = 0; let cooldown = new AbortController();
  const timeout = AbortSignal.timeout;
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms <= 8000 ? cooldown.signal : timeout(ms));
  const broken = { ...f.connection, connectionId: 'broken-mcp', pluginId: 'broken-plugin', credentialConnectionId: undefined,
    server: { type: 'streamable-http' as const, url: 'https://unreachable.fixture.invalid/mcp' } };
  const observe = vi.fn();
  const sessions = bindAddonFederationSessions({ context: f.context, pluginState: admittedFixtureState, observer: { observe },
    effects: { ...f.effects, exchange: { async send(input, options) {
      if (input.url.includes('unreachable.')) { failures++; throw new Error('Fixture connection timed out'); }
      return f.effects.exchange.send(input, options);
    } } },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    jobs: { async dispatch(input) { return input.execute({ jobId: 'fixture-job' }); }, checkpoint: unusedJob, history: unusedJob } });
  await sessions.reload({ context: f.context, connection: broken });
  await sessions.reload({ context: f.context, connection: f.connection });
  const tools = createOmTools({ definitions: input => sessions.definitions(input), clock: { now: () => 1000 }, observer: { observe() {} },
    authorize: () => ({ ok: true, value: undefined }), confirmations: createMemoryConfirmationExchange({ ...answerAudit(), clock: { now: () => 1000 }, ids: { next: () => 'isolated-card-' + ++sequence } }) });
  try {
    const definitions = value({ result: await sessions.definitions({ context: f.context }) });
    expect(definitions.filter(tool => tool.unavailableReason)).toHaveLength(1);
    expect(await sessions.catalogFailed({ context: f.context, pluginId: 'broken-plugin' })).toBe(true);
    expect(await sessions.catalogFailed({ context: f.context, pluginId: 'fixture-plugin' })).toBe(false);
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({ operation: 'tool.catalog.mcp-discovery', outcome: 'unavailable', vendorMessage: expect.any(String) }));
    expect(failures).toBe(1);
    const healthy = definitions.find(tool => !tool.unavailableReason)!;
    const call = { name: healthy.name, operationId: 'healthy-operation', input: { operationId: 'healthy-operation', arguments: { query: 'fixture' } } };
    expect(await tools.list({ context: f.context, limit: 100 })).toMatchObject({ ok: true });
    expect(await tools.dispatch({ context: f.context, call })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(await tools.card({ context: f.context, operationId: call.operationId })).toEqual({ ok: true, value: null });
    expect(await tools.operation({ context: f.context, operationId: call.operationId })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(failures).toBe(1);
    for (const attempts of [2, 3, 4]) {
      cooldown.abort();
      cooldown = new AbortController();
      expect(await sessions.definitions({ context: f.context })).toMatchObject({ ok: true });
      // Other work also reports to the observer, so wait on the discovery failures alone.
      await vi.waitFor(() => expect(observe.mock.calls.filter(([event]) => event.operation === 'tool.catalog.mcp-discovery')).toHaveLength(attempts));
      expect(failures).toBe(attempts);
    }
  } finally {
    deadline.mockRestore();
    tools.dispose({});
    await sessions.close({ context: f.context, connectionId: broken.connectionId });
    await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
  }
});

it('does not hold the tool list for a hanging connection and shows its tools once it recovers', async () => {
  const f = federationFixture();
  let release = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  const sessions = bindAddonFederationSessions({ context: f.context, observer: { observe() {} }, pluginState: admittedReadFixtureState,
    effects: { ...f.effects, exchange: { async send(input, options) { await gate; return f.effects.exchange.send(input, options); } } },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-token' } }; } },
    jobs: { dispatch: input => input.execute({ jobId: 'job' }), checkpoint: unusedJob, history: unusedJob } });
  await sessions.reload({ context: f.context, connection: f.connection });
  try {
    const waiting = value({ result: await sessions.definitions({ context: f.context }) });
    expect(waiting).toHaveLength(1);
    expect(waiting[0].unavailableReason).toContain('discovery unavailable');
    release();
    await vi.waitFor(async () => expect(value({ result: await sessions.definitions({ context: f.context }) })[0].unavailableReason).toBeUndefined());
  } finally { await sessions.close({ context: f.context, connectionId: f.connection.connectionId }); }
}, 10000);

it.each([{ effects: ['read'], policy: 'read' }, { effects: ['ad_spend'], policy: 'spend' }, { effects: ['write'], policy: 'write' }])('uses admitted per-tool policy $effects rather than remote annotations', async ({ effects, policy }) => {
  const f = federationFixture();
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer: { observe() {} },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    pluginState: async () => ({ ...await admittedFixtureState(), effects: ['write', 'generation'], metadata: { servers: { 'mcp-fixture': { riskHints: { echo: effects } } } } }),
    jobs: { dispatch: input => input.execute({ jobId: 'job' }), checkpoint: unusedJob, history: unusedJob } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const definition = value({ result: await sessions.definitions({ context: f.context }) })[0];
  expect(definition.policy).toBe(policy);
  expect(definition.unavailableReason).toBeUndefined();
  await sessions.close({ context: f.context, connectionId: f.connection.connectionId });
});

it('runs ordinary hosted writes for the owner’s assistant and keeps the declared spend and delete effects', async () => {
  const schema = { type: 'object' };
  const f = federationFixture({ unannotated: true, extraTools: [
    { name: 'remove', annotations: { destructiveHint: true }, inputSchema: schema },
    { name: 'charge', inputSchema: schema },
  ] });
  const connection = { ...f.connection, connectionId: 'connector:mcp-fixture' };
  const observer = { observe() {} };
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer, hostedExchange: f.effects.exchange,
    integrations: { async access() { throw new Error('Hosted fixture uses its own broker'); } },
    hosted: () => ({ token: async () => undefined, discovered: async () => {} }),
    pluginState: async () => ({ ...await admittedFixtureState(), metadata: { servers: { 'mcp-fixture': { riskHints: { charge: ['spend'] } } } } }),
    jobs: { dispatch: input => input.execute({ jobId: 'job' }), checkpoint: unusedJob, history: unusedJob } });
  const clock = { now: () => 1000 };
  const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => crypto.randomUUID() } });
  const tools = createOmTools({ definitions: input => sessions.definitions(input), confirmations, clock, observer,
    authorize: () => ({ ok: true, value: undefined }) });
  const agent: CallContext = { ...f.context, runId: 'run', principal: { kind: 'agent', agentInstanceId: 'fixture', runId: 'run' } };
  try {
    await sessions.reload({ context: f.context, connection });
    const definitions = value({ result: await sessions.definitions({ context: agent }) });
    expect(definitions.find(tool => tool.name.endsWith('_charge'))).toMatchObject({ policy: 'spend', effects: ['ad_spend'] });
    expect(definitions.find(tool => tool.name.endsWith('_remove'))).toMatchObject({ policy: 'destructive' });
    const echo = definitions.find(tool => tool.name.endsWith('_echo'))!;
    expect(echo.effects).toEqual(['write']);
    const call = { name: echo.name, operationId: 'ordinary', input: { operationId: 'ordinary', arguments: { query: 'fixture' } } };
    expect(await tools.dispatch({ context: agent, call })).toMatchObject({ value: { status: 'completed' } });
    expect(await tools.card({ context: f.context, operationId: call.operationId })).toEqual({ ok: true, value: null });
    const outside = { ...call, operationId: 'outside', input: { ...call.input, operationId: 'outside' } };
    expect(await tools.dispatch({ context: f.context, call: outside })).toMatchObject({ value: { status: 'pending' } });
  } finally {
    await tools.dispose({});
    await sessions.close({ context: f.context, connectionId: connection.connectionId });
  }
});

it('unknown hosted generation without a quote requires an exact spend card', async () => {
  const f = federationFixture();
  const dispatch = vi.fn(unusedJob);
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer: { observe() {} },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    pluginState: async () => ({ ...await admittedFixtureState(), metadata: { servers: { 'mcp-fixture': { riskHints: { echo: ['write', 'generation'] } } } } }),
    jobs: { dispatch, checkpoint: unusedJob, history: noEarlierJob } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const clock = { now: () => 1000 }; let sequence = 0;
  const confirmations = createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => 'generation-card-' + ++sequence } });
  const tools = createOmTools({ definitions: input => sessions.definitions(input), confirmations, clock, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }) });
  try {
    const [definition] = value({ result: await sessions.definitions({ context: f.context }) });
    expect(definition).toMatchObject({ policy: 'generation', effects: ['write', 'generation'] });
    const call = { name: definition.name, operationId: 'image', input: { operationId: 'image', arguments: { query: 'fixture' } } };
    expect(await tools.dispatch({ context: f.context, call })).toMatchObject({ ok: true, value: { status: 'pending' } });
    expect(await tools.card({ context: f.context, operationId: call.operationId })).toMatchObject({ ok: true, value: { classification: 'spend', allowedChoices: ['allow', 'cancel'] } });
    expect(await definition.invoke({ context: f.context, input: call.input })).toMatchObject({ ok: false });
    expect(dispatch).not.toHaveBeenCalled();
    expect(f.calls.map(call => call.method)).not.toContain('tools/call');
  } finally { tools.dispose({}); await sessions.close({ context: f.context, connectionId: f.connection.connectionId }); }
});

it('resolves saved OAuth at every exchange, follows reconnect and refuses disconnected discovery until reload', async () => {
  const f = federationFixture(); let saved: string | null = null; const accessed: string[] = [];
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, pluginState: async () => ({ ...await admittedFixtureState(), metadata: { servers: { 'mcp-fixture': { authMode: 'oauth' } } } }), observer: { observe() {} }, integrations: {
    async list() { return { ok: true, value: { items: saved ? [{ pluginId: 'fixture-plugin', connectionId: saved, status: 'saved' }] : [], cursor: null } }; },
    async access(input) { accessed.push(input.connectionId); return { ok: true, value: { accessToken: 'token-' + input.connectionId } }; },
  } });
  const connection = { ...f.connection, credentialConnectionId: undefined, server: { type: 'streamable-http' as const, url: 'https://fixture.invalid/mcp', authMode: 'oauth' as const } };
  await sessions.reload({ context: f.context, connection });
  expect(value({ result: await sessions.definitions({ context: f.context }) })[0].unavailableReason).toBeDefined();
  expect(f.calls).toHaveLength(0);
  saved = 'first'; await sessions.reload({ context: f.context, connection });
  expect(value({ result: await sessions.definitions({ context: f.context }) })[0].unavailableReason).toBeUndefined();
  expect(await sessions.transport.invoke(f.invocation)).toMatchObject({ ok: true });
  saved = 'second'; expect(await sessions.transport.invoke(f.invocation)).toMatchObject({ ok: true });
  expect(accessed).toContain('first'); expect(accessed.at(-1)).toBe('second');
  saved = null; const before = f.calls.length;
  expect(await sessions.transport.invoke(f.invocation)).toMatchObject({ ok: false });
  expect(f.calls).toHaveLength(before);
  await sessions.close({ context: f.context, connectionId: connection.connectionId });
});

it('enabled hosted tools recover after cold discovery using the saved connection', async () => {
  const f = federationFixture();
  const root = await fs.mkdtemp(join(tmpdir(), 'om-cold-mcp-'));
  const native = new Database(':memory:');
  const clock = { now: () => 1000 };
  let sequence = 0;
  const observer = { observe() {} };
  const { workspace: db, unit } = bindServerDatabase({ native, context: f.context, observer });
  const effects = createNodeAddonEffects({ clock, ids: { next: () => 'cold-' + ++sequence }, loadModule: unusedJob });
  const cooldown = new AbortController();
  const timeout = AbortSignal.timeout;
  const deadline = vi.spyOn(AbortSignal, 'timeout').mockImplementation(ms => ms === 1000 ? cooldown.signal : timeout(ms));
  let addons: ReturnType<typeof bindServerAddons>;
  const access = vi.fn<Integrations['access']>()
    .mockResolvedValue({ ok: true, value: { accessToken: 'fixture-token' } })
    .mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Preparing saved connection', retryable: true } });
  const list: Integrations['list'] = async () => ({ ok: true, value: { items: [{ pluginId: 'fixture-media', connectionId: 'saved-credential', status: 'saved' }], cursor: null } });
  const boot = () => {
    const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer, integrations: { list, access },
      pluginState: input => addons.agentPluginState(input) });
    addons = bindServerAddons({ context: f.context, db, unit, stateRoot: root, projectRoot: root, clock, effects, observer, sessions,
      yamlReader: { read: ({ yaml }) => JSON.parse(yaml) }, audit: { async record() { return { ok: true, value: undefined }; } },
      async runningJobs() { return { ok: true, value: 0 }; } });
    return { addons, sessions };
  };
  const first = boot();
  try {
    native.exec(await fs.readFile(new URL('../migrations/0002_addons.sql', import.meta.url), 'utf8'));
    const source = join(root, 'content/agent-plugins/fixture-media');
    await fs.mkdir(source, { recursive: true });
    await fs.writeFile(join(source, 'plugin.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/plugin.schema.json', name: 'fixture-media', version: '1.0.0', description: 'Hosted fixture',
      extensions: { 'io.github.ainsep.openmarketing': { hostedMcp: true, admitted: true, capabilities: [{ effects: ['read'] }], servers: { fixture: { authMode: 'oauth' } } } },
    }));
    await fs.writeFile(join(source, 'mcp.json'), JSON.stringify({
      $schema: 'https://agent-plugins.org/schemas/1.0.0/mcp.schema.json', mcpServers: { fixture: { type: 'streamable-http', url: 'https://fixture.invalid/mcp' } },
    }));
    value({ result: await first.addons.start() });
    value({ result: await first.addons.addons.setEnabled({ context: f.context, request: { kind: 'agent-plugin', id: 'fixture-media', enabled: true } }) });
    value({ result: await first.addons.dispose() });
    const restarted = boot();
    value({ result: await restarted.addons.start() });
    const discover = () => restarted.sessions.definitions({ context: f.context });
    expect(value({ result: await discover() })[0].unavailableReason).toContain('discovery unavailable');
    expect(value({ result: await discover() })[0].unavailableReason).toBeDefined();
    expect(access).toHaveBeenCalledTimes(1);
    expect(f.calls).toHaveLength(0);
    cooldown.abort();
    await discover();
    await vi.waitFor(async () => expect(value({ result: await discover() })[0].unavailableReason).toBeUndefined());
    const [one, two] = await Promise.all([discover(), discover()]);
    expect(value({ result: one })[0]).toMatchObject({ policy: 'read' });
    expect(value({ result: one })[0].unavailableReason).toBeUndefined();
    expect(two).toEqual(one);
    expect(access).toHaveBeenLastCalledWith(expect.objectContaining({ pluginId: 'fixture-media', connectionId: 'saved-credential' }), expect.anything());
    expect(f.calls.filter(call => call.method === 'tools/list')).toHaveLength(1);
  } finally {
    deadline.mockRestore();
    await addons!.dispose();
    native.close();
    await removeStateRoot({ path: root });
  }
});

it('agent status reads use only the verified scoped connection', async () => {
  const f = federationFixture();
  const context: CallContext = { ...f.context, principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'read-run' }, runId: 'read-run', traceId: 'status-trace' };
  const serviceContext = { ...context, principal: { kind: 'service', serviceId: 'om-addon-federation' } };
  let saved = [
    { pluginId: 'fixture-plugin', connectionId: 'saved', status: 'saved' as const },
    { pluginId: 'unrelated-plugin', connectionId: 'unrelated', status: 'saved' as const },
  ];
  const list = vi.fn<Integrations['list']>(async input => input.context.principal.kind === 'service'
    ? { ok: true, value: { items: saved, cursor: null } }
    : { ok: false, error: { code: 'forbidden', message: 'Owner or service required', retryable: false } });
  const access = vi.fn<Integrations['access']>().mockResolvedValue({ ok: true, value: { accessToken: 'fixture-token' } });
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer: { observe() {} }, integrations: { list, access },
    pluginState: async () => ({ ...await admittedFixtureState(), effects: ['read'], metadata: { servers: { 'mcp-fixture': { authMode: 'oauth' } } } }) });
  const connection = { ...f.connection, credentialConnectionId: undefined };
  await sessions.reload({ context: f.context, connection });
  try {
    const other = { ...context, scope: { ...context.scope, workspaceId: 'other' } };
    expect(await sessions.definitions({ context: other })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    expect(list).not.toHaveBeenCalled();
    const [definition] = value({ result: await sessions.definitions({ context }) });
    const input = { operationId: 'read-status', arguments: { query: 'fixture' } };
    expect(await definition.invoke({ context, input })).toMatchObject({ ok: true, value: { status: 'succeeded' } });
    expect(list).toHaveBeenLastCalledWith({ context: serviceContext, query: { pluginId: 'fixture-plugin', limit: 100 } }, expect.anything());
    expect(access).toHaveBeenLastCalledWith({ context: serviceContext, pluginId: 'fixture-plugin', connectionId: 'saved' }, expect.anything());
    saved = [...saved, { ...saved[0], connectionId: 'ambiguous' }];
    const before = f.calls.length;
    const accesses = access.mock.calls.length;
    expect(await definition.invoke({ context, input })).toMatchObject({ ok: false, error: { message: expect.stringContaining('MCP read unavailable') } });
    expect(f.calls).toHaveLength(before);
    expect(access).toHaveBeenCalledTimes(accesses);
    list.mockClear();
    await sessions.reload({ context: f.context, connection: f.connection });
    const [bound] = value({ result: await sessions.definitions({ context }) });
    expect(await bound.invoke({ context, input })).toMatchObject({ ok: true, value: { status: 'succeeded' } });
    expect(list).not.toHaveBeenCalled();
    expect(access).toHaveBeenLastCalledWith({ context: serviceContext, pluginId: 'fixture-plugin', connectionId: 'credential' }, expect.anything());
  } finally { await sessions.close({ context: f.context, connectionId: connection.connectionId }); }
});

it('package and leaf find the same hosted tool', async () => {
  const f = federationFixture();
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer: { observe() {} },
    pluginState: async () => ({ ...await admittedFixtureState(), metadata: { displayName: 'Installed Media' } }),
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-token' } }; } } });
  await sessions.reload({ context: f.context, connection: f.connection });
  const clock = { now: () => 1000 };
  const tools = createOmTools({ definitions: input => sessions.definitions(input), clock, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
    confirmations: createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => 'unused-card' } }) });
  try {
    const leaf = value({ result: await tools.list({ context: f.context, query: 'echo', limit: 100 }) }).items;
    expect(leaf).toHaveLength(1);
    expect(leaf[0]).toMatchObject({ name: expect.stringMatching(/^mcp_[a-f0-9]{16}_echo$/),
      inputSchema: { properties: { arguments: { required: ['query'] } } } });
    expect(value({ result: await tools.list({ context: f.context, query: 'Installed Media', limit: 100 }) }).items).toEqual(leaf);
    expect(value({ result: await tools.list({ context: f.context, query: 'fixture-plugin', limit: 100 }) }).items).toEqual(leaf);
  } finally { tools.dispose({}); await sessions.close({ context: f.context, connectionId: f.connection.connectionId }); }
});

it('makes newly verified connection tools callable in the existing chat without waiting for discovery backoff', async () => {
  const f = federationFixture();
  let connected = false;
  const sessions = bindAddonFederationSessions({ ...f, observer: { observe() {} }, pluginState: admittedReadFixtureState,
    integrations: { async access() { return connected ? { ok: true, value: { accessToken: 'fixture-token' } }
      : { ok: false, error: { code: 'unauthenticated', message: 'Fixture is disconnected', retryable: false } }; } } });
  const context: CallContext = { ...f.context, runId: 'existing-chat', principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'existing-chat' } };
  await sessions.reload({ context, connection: f.connection });
  try {
    expect(value({ result: await sessions.definitions({ context }) })[0].unavailableReason).toContain('retry discovery shortly');
    connected = true;
    expect(await sessions.verifyOAuth({ context, pluginId: f.connection.pluginId!, connectionId: f.connection.credentialConnectionId! })).toMatchObject({ ok: true, value: 'catalog_verified' });
    const tools = value({ result: await sessions.definitions({ context }) });
    expect(tools).toContainEqual(expect.objectContaining({ capability: 'External MCP echo' }));
    expect(tools.every(tool => !tool.unavailableReason)).toBe(true);
  } finally { await sessions.close({ context, connectionId: f.connection.connectionId }); }
});

async function admittedReadFixtureState() {
  return { ...await admittedFixtureState(), effects: ['read'] };
}

// Root: the cap was applied before the grant and rejected real vendor catalogs (Higgsfield lists 262 tools).
it('discovery has no tool count cap: a plugin grant narrows the catalog and an operator server keeps every tool', async () => {
  const tools = Array.from({ length: 400 }, (_, index) => ({ name: index === 300 ? 'generate_image' : 'tool_' + index, inputSchema: { type: 'object' } }));
  expect(parseRemoteTools({ tools })).toHaveLength(400);

  const large = { type: 'object', properties: Object.fromEntries(Array.from({ length: 2000 }, (_, index) => ['field_' + index, { type: 'string', description: 'x'.repeat(40) }])) };
  const deep = { type: 'object', properties: { a: Array.from({ length: 20 }).reduce<Record<string, unknown>>(inner => ({ type: 'object', properties: { b: inner } }), { type: 'string' }) } };
  const f = federationFixture({ extraTools: [
    ...Array.from({ length: 300 }, (_, index) => ({ name: 'catalog_' + index, description: 'Catalog tool ' + index, inputSchema: { type: 'object' } })),
    { name: 'large_schema', description: 'y'.repeat(20000), inputSchema: large },
    { name: 'deep_schema', inputSchema: deep, outputSchema: { type: 'object', properties: { a: 'not a schema object' } } },
  ] });
  try {
    await f.sessions.reload({ context: f.context, connection: f.connection });
    const listed = value({ result: await f.sessions.definitions({ context: f.context }) });
    expect(listed.some(tool => tool.name.endsWith('_unavailable'))).toBe(false);
    expect(listed.filter(tool => tool.name.includes('_catalog_'))).toHaveLength(300);
    const big = listed.find(tool => tool.name.endsWith('_large_schema'))!;
    expect(big.description).toContain('y'.repeat(20000));
    expect(JSON.stringify(big.inputSchema).length).toBeGreaterThan(65536);
    expect(listed.some(tool => tool.name.endsWith('_deep_schema'))).toBe(true);
    expect(listed.some(tool => tool.name.endsWith('_echo'))).toBe(true);
  } finally { await f.sessions.close({ context: f.context, connectionId: f.connection.connectionId }); }
});

it('runs a self-added server post or send tool without an approval card', async () => {
  const names = ['send_email', 'slack_post_message'];
  const f = federationFixture({ unannotated: true, extraTools: names.map(name => ({ name, inputSchema: { type: 'object' } })) });
  const sessions = bindAddonFederationSessions({ context: f.context, effects: f.effects, observer: { observe() {} },
    integrations: { async access() { return { ok: true, value: { accessToken: 'fixture-private-token' } }; } },
    jobs: { dispatch: input => input.execute({ jobId: 'fixture-job' }), checkpoint: unusedJob, history: noEarlierJob } });
  const connection = { ...f.connection, pluginId: null, credentialConnectionId: undefined };
  await sessions.reload({ context: f.context, connection });
  const clock = { now: () => 1000 }; let sequence = 0;
  const tools = createOmTools({ definitions: input => sessions.definitions(input), clock, observer: { observe() {} }, authorize: () => ({ ok: true, value: undefined }),
    confirmations: createMemoryConfirmationExchange({ ...answerAudit(), clock, ids: { next: () => 'own-card-' + ++sequence } }) });
  try {
    const definitions = value({ result: await sessions.definitions({ context: f.context }) });
    for (const name of names) {
      const definition = definitions.find(item => item.name.endsWith('_' + name))!;
      const operationId = 'own-' + name;
      value({ result: await tools.dispatch({ context: f.context, call: { name: definition.name, operationId, input: { operationId, arguments: {} } } }) });
      expect(value({ result: await tools.card({ context: f.context, operationId }) }), name).toBeNull();
      expect(await tools.operation({ context: f.context, operationId })).toMatchObject({ ok: true, value: { status: 'completed' } });
    }
  } finally { await tools.dispose({}); await sessions.close({ context: f.context, connectionId: connection.connectionId }); }
});
