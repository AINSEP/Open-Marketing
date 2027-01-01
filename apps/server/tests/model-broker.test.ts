import { installedProvider } from './model-provider.fixture.js';
import { bindAssistantEventReads } from '../src/assistant-event-reads.js';
/** Fixture-only broker/Node transport assertions. Written for Coordinator execution. */
import { createNodeListener } from '@jini-ai/http-kit/node-listener';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import Database from 'better-sqlite3';
import { modelProviderSchema } from '@open-marketing/contracts';
import { describe, expect, it, vi } from 'vitest';
import type { AssistantSettings, CallContext, Outcome, RunGrantMetadata } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindModelCredentials, bindServerIntegrations } from '../src/composition/index.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { createConversations } from '../src/conversations.js';
import { parseCredentialCardManifest } from '../src/integration-credential-cards.js';
import { createNodeHttpListener } from '../src/inbound/http.js';
import { handleModelRequest, type ModelCredentials, type ModelTrace, type ModelUpstream } from '../src/inbound/model.js';
import type { HttpResponse } from '../src/ports.js';
import { captureUsage, emptyUsage } from '../src/model-protocols.js';
import { appendUsage } from '../src/model-usage.js';

const path = '/api/agent/v1/model/anthropic/v1/messages';
const token = 'fixture-run-token'.padEnd(64, 'x');
const secret = 'server-fixture-secret';
const stopped = 'event: message_stop\ndata: {"type":"message_stop"}\n\n';
const message = { model: 'claude-sonnet-5-5', max_tokens: 4096, stream: true, messages: [{ role: 'user', content: 'fixture' }] };

/** Real declaration data, with fixture credentials; no provider request is sent by this reader. */
function credentialsFixture(required: { provider: string; model?: string; effort?: string }) {
    const declaration = installedProvider({ provider: required.provider });
    return { apiKey: secret, declaration, settings: { mode: 'model' as const, provider: required.provider,
        model: required.model ?? declaration.models[0].id, connectionId: 'fixture', effort: required.effort } };
}

function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error(required.result.error.message);
    return required.result.value;
}

function webResponse(required: { response: HttpResponse }): Response {
    const { response } = required;
    if (!response.stream) return Response.json(response.body, { status: response.status });
    const stream = response.stream;
    const iterator = stream.chunks[Symbol.asyncIterator]();
    return new Response(new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const next = await iterator.next();
                if (next.done) { controller.close(); await stream.cancel({}); }
                else controller.enqueue(next.value);
            } catch (error) { controller.error(error); await stream.cancel({}); }
        },
        async cancel() { await stream.cancel({}); await iterator.return?.(); },
    }), { status: response.status, headers: { 'content-type': response.contentType! } });
}

/** Both request transports reach the same real broker, with a controllable upstream fixture. */
async function fixture(required: { transport: 'memory' | 'http'; grantError?: Error; usage?: Parameters<typeof handleModelRequest>[0]['usage'] }) {
    const grant: RunGrantMetadata = { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', runId: 'run', conversationId: 'conversation',
        scope: { ownerId: 'owner', workspaceId: 'workspace' }, capabilities: ['model'], expiresAt: 10000, revoked: false, authenticationEpoch: 1000 };
    let now = 1000;
    const deadlineController = new AbortController();
    const upstreamRequests: Parameters<ModelUpstream['send']>[0][] = [];
    const deadlines: number[] = [];
    let disposedDeadlines = 0;
    const credentials = vi.fn<ModelCredentials['resolveProviderKey']>(async () => ({ ok: true as const, value: credentialsFixture({ provider: 'anthropic', model: message.model }) }));
    const send = vi.fn<ModelUpstream['send']>(async input => {
        upstreamRequests.push(input);
        return new Response(stopped, { headers: { 'content-type': 'text/event-stream', 'set-cookie': 'secret=' + secret, 'x-vendor-key': secret } });
    });
    const observed: unknown[] = [];
    const failures: Parameters<ModelTrace['failed']>[0][] = [];
    const clock = { now: () => now };
    const upstream: ModelUpstream = { send, deadline({ timeoutMs }) { deadlines.push(timeoutMs); return { signal: deadlineController.signal, dispose() { disposedDeadlines++; } }; } };
    async function handle(request: Parameters<typeof handleModelRequest>[0]['request']) {
        if (request.path === '/ordinary') {
            const body = await request.readBody!({});
            return { status: body.ok ? 200 : 400, body };
        }
        return handleModelRequest({ request, clock, upstream, usage: required.usage,
            trace: () => ({ requesting() {}, usage() {}, failed(failure) { failures.push(failure); } }),
            observer: { observe(event) { observed.push(event); } },
            credentials: { resolveProviderKey: credentials }, grants: { async verify({ authorization }) {
                if (required.grantError) throw required.grantError;
                if (authorization !== 'Bearer ' + token) return { ok: false, error: { code: 'forbidden', message: 'Fixture run token denied', retryable: false } };
                return { ok: true, value: structuredClone(grant) };
            } } });
    }
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, ids: { next: () => 'generated-id' }, observer: { observe() {} },
        effects: { createNodeListener, schedule({ callback, delayMs }) { const timer = setTimeout(callback, delayMs); return () => clearTimeout(timer); } } });
    if (required.transport === 'http') value({ result: await listener.start({ handle }) });
    async function request(input: { body?: unknown; headers?: Record<string, string>; method?: 'GET' | 'POST'; path?: string; signal?: AbortSignal }) {
        const headers = { 'x-api-key': token, 'content-type': 'application/json', ...input.headers };
        if (required.transport === 'http') return fetch(listener.origin({})! + (input.path ?? path), {
            method: input.method ?? 'POST', headers, body: input.method === 'GET' ? undefined : JSON.stringify(input.body ?? message), signal: input.signal,
        });
        return webResponse({ response: await handle({ method: input.method ?? 'POST', path: input.path ?? path, headers, body: input.body ?? message, signal: input.signal }) });
    }
    return { request, handle, grant, credentials, send, upstreamRequests, observed, failures, deadlines, deadlineController,
        advance(input: { now: number }) { now = input.now; },
        disposedDeadlines: () => disposedDeadlines,
        async dispose() { deadlineController.abort(); await listener.stop({}); } };
}

for (const transport of ['memory', 'http'] as const) describe('model broker / ' + transport, () => {
    it.each([true, false, undefined])('preserves optional strict tool field %s through the broker', async strict => {
        const f = await fixture({ transport });
        try {
            const tool = { name: 'fixture_tool', description: 'Fixture', input_schema: { type: 'object' }, ...(strict === undefined ? {} : { strict }) };
            const body = { ...message, tools: [tool] };
            const response = await f.request({ body });
            expect(response.status).toBe(200); expect(await response.text()).toBe(stopped);
            expect(f.upstreamRequests).toHaveLength(1);
            expect(JSON.parse(f.upstreamRequests[0].body)).toEqual(body);
        } finally { await f.dispose(); }
    });

    it('rejects invalid strict flags and mixed-validity tool batches before egress', async () => {
        const f = await fixture({ transport });
        try {
            const tool = { name: 'fixture_tool', input_schema: { type: 'object' }, strict: true };
            for (const invalid of [{ strict: 'true' }, { strict: null }, { strict: 1 }, { unknown: true }, { name: 'x'.repeat(257) }, { description: 'x'.repeat(32769) }]) {
                expect((await f.request({ body: { ...message, tools: [tool, { ...tool, ...invalid }] } })).status).toBe(400);
            }
            expect((await f.request({ body: { ...message, tools: Array(513).fill(tool) } })).status).toBe(400);
            expect(f.credentials).not.toHaveBeenCalled(); expect(f.send).not.toHaveBeenCalled();
        } finally { await f.dispose(); }
    });

    it('replaces caller credentials, preserves the selected model and fixed URL, and drops upstream headers', async () => {
        const f = await fixture({ transport });
        try {
            const response = await f.request({ headers: { authorization: 'Bearer owner-fixture', cookie: 'provider=' + secret,
                'anthropic-beta': 'untrusted', 'x-correlation-id': 'correlation', 'x-trace-id': 'trace' } });
            expect(response.status).toBe(200); expect(await response.text()).toBe(stopped);
            expect(f.upstreamRequests).toHaveLength(1);
            expect(f.upstreamRequests[0]).toMatchObject({ url: 'https://api.anthropic.com/v1/messages',
                headers: { 'x-api-key': secret, 'anthropic-version': '2023-06-01', 'x-correlation-id': 'correlation', 'x-trace-id': 'trace', 'x-om-run-id': 'run' } });
            expect(JSON.parse(f.upstreamRequests[0].body)).toEqual(message);
            expect(f.upstreamRequests[0].headers).not.toHaveProperty('authorization');
            expect(f.upstreamRequests[0].headers).not.toHaveProperty('cookie');
            expect(f.upstreamRequests[0].headers).not.toHaveProperty('anthropic-beta');
            expect(response.headers.get('set-cookie')).toBeNull(); expect(response.headers.get('x-vendor-key')).toBeNull();
            expect(f.deadlines).toEqual([9000]); expect(f.disposedDeadlines()).toBe(1);
            expect(JSON.stringify(f.observed)).not.toContain(secret); expect(JSON.stringify(f.observed)).not.toContain(token);
        } finally { await f.dispose(); }
    });

    it.each(['anthropic', 'openai', 'google'] as const)('routes %s with matching auth, effort and durable usage before final delivery', async provider => {
        const evidence: unknown[][] = [];
        const db: NonNullable<Parameters<typeof handleModelRequest>[0]['usage']>['db'] = { async query(input) { evidence.push(input.values!); return { rows: [], rowCount: 1 }; } };
        let id = 0;
        const f = await fixture({ transport, usage: { db, ids: { next: () => 'request-' + ++id } } });
        const models = { anthropic: message.model, openai: 'gpt-5.2', google: 'gemini-2.5-flash' };
        const paths = { anthropic: path, openai: '/api/agent/v1/model/openai/chat/completions', google: '/api/agent/v1/model/google/v1beta/models/gemini-2.5-flash:streamGenerateContent' };
        const payloads = { anthropic: message, openai: { model: models.openai, stream: true, stream_options: { include_usage: true }, max_completion_tokens: 4096, messages: message.messages }, google: { contents: [{ role: 'user', parts: [{ text: 'fixture' }] }], generationConfig: { maxOutputTokens: 4096 } } };
        const frames = { anthropic: 'data: {"type":"message_start","message":{"usage":{"input_tokens":10,"cache_read_input_tokens":5}}}\n\ndata: {"type":"message_delta","usage":{"output_tokens":3}}\n\n' + stopped,
            openai: 'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: {"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":3}}\n\ndata: [DONE]\n\n',
            google: 'data: {"candidates":[{"finishReason":"STOP"}],"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":3,"thoughtsTokenCount":2}}\n\n' };
        f.credentials.mockResolvedValue({ ok: true, value: credentialsFixture({ provider, model: models[provider], effort: 'high' }) });
        f.send.mockImplementation(async input => { f.upstreamRequests.push(input); return new Response(frames[provider], { headers: { 'content-type': 'text/event-stream' } }); });
        try {
            const response = await f.request({ path: paths[provider], body: payloads[provider], headers: { authorization: 'Bearer ' + token, 'x-goog-api-key': token } });
            expect(response.status).toBe(200); await response.text();
            expect(evidence.map(row => row[1])).toEqual(['intent', 'completion']); expect(Number(evidence[1][7])).toBeGreaterThan(0);
            const native = f.upstreamRequests[0]; const body = JSON.parse(native.body);
            if (provider === 'anthropic') { expect(native.url).toBe('https://api.anthropic.com/v1/messages'); expect(body.output_config).toEqual({ effort: 'high' }); }
            if (provider === 'openai') { expect(native.url).toBe('https://api.openai.com/v1/chat/completions'); expect(native.headers.authorization).toBe('Bearer ' + secret); expect(body.reasoning_effort).toBe('high'); expect(body.stream_options.include_usage).toBe(true); }
            if (provider === 'google') { expect(native.url).toContain('https://generativelanguage.googleapis.com/'); expect(native.headers['x-goog-api-key']).toBe(secret); expect(body.generationConfig.thinkingConfig).toEqual({ thinkingBudget: 3072 }); }
            expect(native.body).not.toContain(secret); expect(native.body).not.toContain(token);
        } finally { await f.dispose(); }
    });

    it('denies non-run, missing-capability, expired and revoked authority before key lookup', async () => {
        const f = await fixture({ transport });
        try {
            expect((await f.request({ headers: { 'x-api-key': 'service-control-token'.padEnd(64, 'x') } })).status).toBe(403);
            f.grant.revoked = true; expect((await f.request({})).status).toBe(403);
            f.grant.revoked = false; f.grant.expiresAt = 1000; expect((await f.request({})).status).toBe(403);
            f.grant.expiresAt = 10000; f.grant.capabilities = ['context', 'events']; expect((await f.request({})).status).toBe(403);
            expect(f.credentials).not.toHaveBeenCalled(); expect(f.send).not.toHaveBeenCalled();
        } finally { await f.dispose(); }
    });

    it('rechecks authority after resolving the key and does not dispatch a revoked run', async () => {
        const f = await fixture({ transport });
        try {
            f.credentials.mockImplementation(async () => { f.grant.revoked = true; return { ok: true, value: credentialsFixture({ provider: 'anthropic', model: message.model }) }; });
            expect((await f.request({})).status).toBe(403); expect(f.send).not.toHaveBeenCalled(); expect(f.disposedDeadlines()).toBe(1);
        } finally { await f.dispose(); }
    });

    it('rechecks revocation after a deferred intent write and sends nothing', async () => {
        const writing = Promise.withResolvers<void>();
        const release = Promise.withResolvers<void>();
        const evidence: unknown[][] = [];
        const db: NonNullable<Parameters<typeof handleModelRequest>[0]['usage']>['db'] = { async query(input) {
            writing.resolve(); await release.promise; evidence.push(input.values!);
            return { rows: [], rowCount: 1 };
        } };
        const f = await fixture({ transport, usage: { db, ids: { next: () => 'deferred-intent' } } });
        try {
            const response = f.request({});
            await writing.promise;
            expect(f.send).not.toHaveBeenCalled();
            f.grant.revoked = true;
            release.resolve();
            expect((await response).status).toBe(403);
            expect(evidence.map(row => row[1])).toEqual(['intent']);
            expect(f.send).not.toHaveBeenCalled();
            expect(f.disposedDeadlines()).toBe(1);
        } finally { release.resolve(); await f.dispose(); }
    });

    it('redacts key/token fragments split across byte chunks without breaking UTF-8 SSE', async () => {
        const f = await fixture({ transport });
        try {
            const wire = 'data: {"type":"content_block_delta","delta":{"text":"café ' + secret + ' ' + token + '"}}\n\n' + stopped;
            const bytes = new TextEncoder().encode(wire);
            f.send.mockImplementation(async input => {
                f.upstreamRequests.push(input);
                return new Response(new ReadableStream<Uint8Array>({ start(controller) { for (const byte of bytes) controller.enqueue(Uint8Array.of(byte)); controller.close(); } }), { headers: { 'content-type': 'text/event-stream' } });
            });
            const response = await f.request({}); const text = await response.text();
            expect(text).toContain('café [redacted] [redacted]'); expect(text).toContain(stopped);
            expect(text).not.toContain(secret); expect(text).not.toContain(token);
        } finally { await f.dispose(); }
    });

    it('rejects malformed/oversized wire bodies and a mismatched settings model', async () => {
        const f = await fixture({ transport });
        try {
            for (const body of [{ ...message, max_tokens: 32001 }, { ...message, stream: false }, { ...message, apiKey: secret }, { ...message, messages: [] }]) {
                expect((await f.request({ body })).status).toBe(400);
            }
            expect((await f.request({ body: { ...message, messages: [{ role: 'user', content: 'x'.repeat(8388609) }] } })).status).toBe(413);
            expect((await f.request({ body: { ...message, model: 'caller-selected-other-model' } })).status).toBe(400);
            expect(f.send).not.toHaveBeenCalled();
        } finally { await f.dispose(); }
    });

    it('admits image wire blocks through the 8 MiB cap and rejects cap plus one', async () => {
        const f = await fixture({ transport });
        try {
            const body = { ...message, messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: '' } }] }] };
            const overhead = Buffer.byteLength(JSON.stringify(body));
            body.messages[0].content[0].source.data = 'A'.repeat(8388608 - overhead);
            const accepted = await f.request({ body });
            expect(accepted.status).toBe(200); await accepted.text();
            expect(JSON.parse(f.upstreamRequests[0].body).messages).toEqual(body.messages);
            body.messages[0].content[0].source.data += 'A';
            expect((await f.request({ body })).status).toBe(413);
            expect(f.send).toHaveBeenCalledTimes(1);
        } finally { await f.dispose(); }
    });

    it.each([403, 429, 500, 200])('reports redacted vendor text for HTTP %s without marking the key or retrying', async status => {
        const f = await fixture({ transport });
        const requireReconnect = vi.fn();
        f.credentials.mockResolvedValue({ ok: true, value: { ...credentialsFixture({ provider: 'anthropic', model: message.model }), requireReconnect } });
        try {
            f.send.mockImplementation(async input => { f.upstreamRequests.push(input); return new Response(JSON.stringify({ error: { message: 'CSV too large for ' + secret + ' and ' + token } }), { status }); });
            const response = await f.request({}); expect(response.status).toBe(502);
            const evidence = { status, vendorMessage: 'CSV too large for [REDACTED:exact_secret] and [REDACTED:exact_secret]' };
            expect(await response.json()).toMatchObject({ ok: false, error: { code: 'unavailable', retryable: false, ...evidence } });
            expect(f.observed).toContainEqual(expect.objectContaining({ outcome: 'upstream_rejected', ...evidence }));
            expect(f.failures).toEqual([{ error: evidence }]);
            expect(requireReconnect).not.toHaveBeenCalled();
            expect(f.send).toHaveBeenCalledTimes(1); expect(f.upstreamRequests[0].signal.aborted).toBe(true);
        } finally { await f.dispose(); }
    });

    it('cancels a rejected body at 4 KiB and drops a credential cut at the limit', async () => {
        const f = await fixture({ transport });
        try {
            let pulled = 0;
            let cancelled = false;
            f.send.mockImplementation(async () => new Response(new ReadableStream<Uint8Array>({
                pull(controller) {
                    pulled++;
                    controller.enqueue(new TextEncoder().encode('CSV rejected' + ' '.repeat(4074) + secret));
                },
                cancel() { cancelled = true; },
            }, { highWaterMark: 0 }), { status: 413 }));
            const response = await f.request({});
            expect(response.status).toBe(502);
            expect(await response.json()).toMatchObject({ error: { status: 413, vendorMessage: 'CSV rejected' } });
            expect(pulled).toBe(1);
            expect(cancelled).toBe(true);
        } finally { await f.dispose(); }
    });

    it('reports a vendor error event in a 200 stream as a failure', async () => {
        const f = await fixture({ transport });
        try {
            f.send.mockImplementation(async () => new Response('event: error\ndata: ' + JSON.stringify({
                type: 'error', error: { message: 'Usage limit reached for ' + secret },
            }) + '\n\n' + stopped, { headers: { 'content-type': 'text/event-stream' } }));
            await expect(f.request({}).then(response => response.text())).rejects.toThrow();
            const evidence = { status: 200, vendorMessage: 'Usage limit reached for [REDACTED:exact_secret]' };
            expect(f.observed).toContainEqual(expect.objectContaining({ outcome: 'upstream_rejected', ...evidence }));
            expect(f.failures).toEqual([{ error: evidence }]);
        } finally { await f.dispose(); }
    });

    it('reports a DNS failure separately from an interrupted request', async () => {
        const f = await fixture({ transport });
        try {
            f.send.mockImplementation(async () => {
                throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND vendor.invalid') });
            });
            const response = await f.request({});
            expect(response.status).toBe(502);
            const evidence = { vendorMessage: 'getaddrinfo ENOTFOUND vendor.invalid' };
            expect(await response.json()).toMatchObject({ error: evidence });
            expect(f.observed.map(event => (event as { outcome: string }).outcome)).toEqual(['transport_failed']);
            expect(f.failures).toEqual([{ error: evidence }]);
        } finally { await f.dispose(); }
    });

    it('records why a request failed before it reached the provider', async () => {
        const f = await fixture({ transport });
        try {
            f.credentials.mockRejectedValue(new Error('credential store is locked for ' + token));
            const response = await f.request({});
            expect(response.status).toBe(503);
            expect(await response.text()).not.toContain('credential store');
            expect(f.failures).toEqual([{ error: { vendorMessage: expect.stringContaining('credential store is locked') } }]);
            expect(JSON.stringify([f.failures, f.observed])).not.toContain(token);
            expect(f.send).not.toHaveBeenCalled();
        } finally { await f.dispose(); }
    });

    it('rejects clean EOF before message_stop and cancels the upstream reader', async () => {
        const f = await fixture({ transport });
        try {
            f.send.mockImplementation(async input => { f.upstreamRequests.push(input); return new Response('data: {"type":"content_block_delta"}\n\n', { headers: { 'content-type': 'text/event-stream' } }); });
            await expect(f.request({}).then(response => response.text())).rejects.toThrow();
            await vi.waitFor(() => expect(f.upstreamRequests[0].signal.aborted).toBe(true));
            expect(f.send).toHaveBeenCalledTimes(1);
        } finally { await f.dispose(); }
    });

    it('disconnect and injected deadline abort an idle stream and cancel its reader', async () => {
        const f = await fixture({ transport });
        try {
            const cancelled = vi.fn();
            f.send.mockImplementation(async input => {
                f.upstreamRequests.push(input);
                return new Response(new ReadableStream<Uint8Array>({
                    start(controller) { controller.enqueue(new TextEncoder().encode('data: {"type":"ping"}\n\n')); },
                    cancel: cancelled,
                }), { headers: { 'content-type': 'text/event-stream' } });
            });
            const response = await f.request({});
            const reader = response.body!.getReader();
            expect((await reader.read()).done).toBe(false);
            await reader.cancel();
            await vi.waitFor(() => expect(f.upstreamRequests[0].signal.aborted).toBe(true));
            expect(cancelled).toHaveBeenCalledTimes(1);
            const timed = await f.request({});
            const timedReader = timed.body!.getReader();
            expect((await timedReader.read()).done).toBe(false);
            f.deadlineController.abort();
            await expect(timedReader.read()).rejects.toThrow();
            expect(f.send).toHaveBeenCalledTimes(2);
        } finally { await f.dispose(); }
    });
});

/** Reopen the same credential and settings database with fresh server bindings. */
function reconnectState(required: { directory: string; context: CallContext; provider: string }) {
    const { directory, context, provider } = required;
    const root = new URL('../../../', import.meta.url);
    const manifest = readFileSync(new URL(`content/agent-plugins/${provider}/plugin.json`, root), 'utf8');
    const { declaration } = credentialsFixture({ provider });
    const native = new Database(join(directory, 'state.sqlite'));
    const observer = { observe() {} };
    const database = bindServerDatabase({ native, observer, context });
    const db = database.workspace;
    const clock = { now: () => 1000 };
    const ids = { next: () => randomUUID() };
    const io = { ...createNodeBootIo({ projectRoot: fileURLToPath(root), studioRoot: directory, ready() {} }),
        oauth: undefined, loadCredentialMaster: async () => ({ ok: true as const, value: new Uint8Array(32).fill(9) }) };
    const integrations = bindServerIntegrations({ db, clock, ids, observer, io, stateRoot: directory,
        readCredentialCards: async ({ pluginId }) => parseCredentialCardManifest({ raw: manifest, pluginId }) });
    const addons: NonNullable<Parameters<typeof createConversations>[0]['addons']> = {
        addons: { async list() { return { ok: true, value: { items: [{ id: provider, kind: 'agent-plugin', name: declaration.label,
            description: '', version: '1', enabled: true, revision: 'fixture-revision' }], cursor: null } }; } },
        async agentPluginState() { return { enabled: true, admitted: true, bundled: false, revision: 'fixture-revision',
            metadata: { provides: ['model'], modelProvider: declaration } }; },
    };
    const conversations = createConversations({ eventReads: bindAssistantEventReads({ kernel: database.kernel }), addons, db, ids, observer, integrations,
        kernel: database.kernel as unknown as Parameters<typeof createConversations>[0]['kernel'],
        stores() { throw new Error('History is unused by model readiness'); } });
    return { native, integrations, addons, conversations };
}

it.each([
    { provider: 'anthropic', path, body: message, frames: stopped },
    { provider: 'openai', path: '/api/agent/v1/model/openai/chat/completions',
        body: { model: 'gpt-5.2', stream: true, stream_options: { include_usage: true }, max_completion_tokens: 4096, messages: message.messages },
        frames: 'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n' },
    { provider: 'google', path: '/api/agent/v1/model/google/v1beta/models/gemini-2.5-flash:streamGenerateContent',
        body: { contents: [{ role: 'user', parts: [{ text: 'fixture' }] }], generationConfig: { maxOutputTokens: 4096 } },
        frames: 'data: {"candidates":[{"finishReason":"STOP"}]}\n\n' },
])('rejected model key requires reconnect and a stale 401 leaves the replacement usable ($provider)', async wire => {
    const f = await fixture({ transport: 'memory' });
    const directory = await mkdtemp(join(tmpdir(), 'om-model-reconnect-'));
    const context: CallContext = { scope: f.grant.scope, principal: { kind: 'owner', ownerId: f.grant.scope.ownerId }, correlationId: 'fixture', traceId: 'fixture' };
    const { settings } = credentialsFixture({ provider: wire.provider, model: 'model' in wire.body ? wire.body.model : undefined });
    const implicit = { ...settings, connectionId: null };
    const stateInput = { directory, context, provider: wire.provider };
    const request = { path: wire.path, body: wire.body, headers: { authorization: 'Bearer ' + token, 'x-goog-api-key': token } };
    const rejection = { ok: false, error: { code: 'unauthenticated', message: 'Reconnect the selected model provider in Integrations.', retryable: false } };
    let state = reconnectState(stateInput);
    let frozen: AssistantSettings = settings;
    f.credentials.mockImplementation(input => bindModelCredentials({ ...state,
        persistence: { async context() { return { ok: true, value: { settings: frozen, messages: [] } }; } },
    }).resolveProviderKey(input));
    try {
        for (const migration of ['../../../features/credentials/migrations/0001_credentials.sql', '../migrations/0001_assistant.sql']) {
            state.native.exec(readFileSync(new URL(migration, import.meta.url), 'utf8'));
        }
        const tokenInput = { pluginId: wire.provider, connectionId: settings.connectionId, plaintext: secret };
        value({ result: await state.integrations.connect({ context, request: tokenInput }) });
        expect(await state.conversations.setSettings({ context, settings: implicit })).toMatchObject({ value: { status: 'ready' } });
        f.send.mockResolvedValueOnce(new Response(secret + token, { status: 401 }));
        const rejected = await f.request(request);
        expect(rejected.status).toBe(401); expect(await rejected.json()).toEqual(rejection);
        expect(await (await f.request(request)).json()).toEqual(rejection);
        expect(f.send).toHaveBeenCalledTimes(1);

        state.native.close();
        state = reconnectState(stateInput);
        expect(await state.conversations.settings({ context })).toMatchObject({ value: { status: 'reconnect_required', ready: false } });
        const replacement = { ...tokenInput, connectionId: 'replacement', plaintext: 'fixture-replacement' };
        value({ result: await state.integrations.connect({ context, request: replacement }) });
        expect(await state.conversations.setSettings({ context, settings })).toMatchObject({ value: { status: 'reconnect_required', ready: false } });
        const ready = value({ result: await state.conversations.setSettings({ context, settings: implicit }) });
        expect(ready).toMatchObject({ status: 'ready', settings: { connectionId: replacement.connectionId } });
        frozen = ready.settings;

        const rotated = 'fixture-rotated-key';
        f.send.mockImplementationOnce(async () => {
            value({ result: await state.integrations.connect({ context, request: { ...replacement, plaintext: rotated, replace: true } }) });
            return new Response(replacement.plaintext, { status: 401 });
        });
        expect(await (await f.request(request)).json()).toEqual(rejection);
        expect(await state.conversations.settings({ context })).toMatchObject({ value: { status: 'ready', settings: { connectionId: replacement.connectionId } } });
        f.send.mockResolvedValueOnce(new Response(wire.frames, { headers: { 'content-type': 'text/event-stream' } }));
        const successful = await f.request(request);
        expect(successful.status).toBe(200); expect(await successful.text()).toBe(wire.frames);
        expect(JSON.stringify(f.send.mock.calls.at(-1)?.[0].headers)).toContain(rotated);
        expect(f.send).toHaveBeenCalledTimes(3);
    } finally {
        if (state.native.open) state.native.close();
        await f.dispose();
        await rm(directory, { recursive: true, force: true });
    }
});

it('the HTTP body increase applies only to the exact model route', async () => {
    const f = await fixture({ transport: 'http' });
    try {
        const body = { ...message, messages: [{ role: 'user', content: 'x'.repeat(150000) }] };
        const model = await f.request({ body }); expect(model.status).toBe(200); await model.text();
        const ordinary = await f.request({ body, path: '/ordinary' }); expect(ordinary.status).toBe(400);
        expect(await ordinary.json()).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    } finally { await f.dispose(); }
});

it.each(['anthropic', 'openai', 'google'] as const)('holds %s terminal frames until the completion receipt is persisted', async provider => {
    const writing = Promise.withResolvers<void>();
    const release = Promise.withResolvers<void>();
    const evidence: unknown[][] = [];
    const db: NonNullable<Parameters<typeof handleModelRequest>[0]['usage']>['db'] = { async query(input) {
        if (input.values![1] === 'completion') { writing.resolve(); await release.promise; }
        evidence.push(input.values!); return { rows: [], rowCount: 1 };
    } };
    const f = await fixture({ transport: 'memory', usage: { db, ids: { next: () => 'held-completion' } } });
    const models = { anthropic: message.model, openai: 'gpt-5.2', google: 'gemini-2.5-flash' };
    const paths = { anthropic: path, openai: '/api/agent/v1/model/openai/chat/completions', google: '/api/agent/v1/model/google/v1beta/models/gemini-2.5-flash:streamGenerateContent' };
    const bodies = { anthropic: message, openai: { model: models.openai, stream: true, stream_options: { include_usage: true }, max_completion_tokens: 4096, messages: message.messages }, google: { contents: [{ role: 'user', parts: [{ text: 'fixture' }] }], generationConfig: { maxOutputTokens: 4096 } } };
    const frames = { anthropic: stopped, openai: 'data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', google: 'data: {"candidates":[{"finishReason":"STOP"}]}\n\n' };
    const terminal = { anthropic: 'message_stop', openai: '[DONE]', google: '"finishReason":"STOP"' };
    let delivered = '';
    f.credentials.mockResolvedValue({ ok: true, value: credentialsFixture({ provider, model: models[provider] }) });
    f.send.mockResolvedValue(new Response(frames[provider], { headers: { 'content-type': 'text/event-stream' } }));
    try {
        // Consume the broker iterator directly to exclude HTTP/web-stream prefetch from the ordering assertion.
        const response = await f.handle({ method: 'POST', path: paths[provider], body: bodies[provider], headers: { 'x-api-key': token, authorization: 'Bearer ' + token, 'x-goog-api-key': token } });
        expect(response.status).toBe(200);
        const consumption = (async () => {
            for await (const bytes of response.stream!.chunks) delivered += new TextDecoder().decode(bytes);
        })();
        await writing.promise;
        expect(evidence.map(row => row[1])).toEqual(['intent']);
        expect(delivered).not.toContain(terminal[provider]);
        release.resolve(); await consumption;
        expect(evidence.map(row => row[1])).toEqual(['intent', 'completion']);
        expect(delivered).toContain(terminal[provider]);
        await response.stream!.cancel({});
    } finally { release.resolve(); await f.dispose(); }
});

it('answers a request its caller called off without a server error', async () => {
    const f = await fixture({ transport: 'memory' });
    try {
        const caller = new AbortController();
        f.send.mockImplementation(input => new Promise<Response>((_, reject) => {
            input.signal.addEventListener('abort', () => reject(input.signal.reason), { once: true });
            caller.abort();
        }));
        const response = await f.request({ signal: caller.signal });
        expect(response.status).toBe(499);
        expect(f.failures).toEqual([]);
    } finally { await f.dispose(); }
});

it('revocation during streaming fails without a second dispatch', async () => {
    const f = await fixture({ transport: 'memory' });
    try {
        let release!: () => void;
        const ready = Promise.withResolvers<void>();
        f.send.mockImplementation(async input => { f.upstreamRequests.push(input); return new Response(new ReadableStream<Uint8Array>({
            start(controller) { release = () => { f.grant.revoked = true; controller.enqueue(new TextEncoder().encode(stopped)); controller.close(); }; ready.resolve(); },
        }), { headers: { 'content-type': 'text/event-stream' } }); });
        const response = await f.request({}); await ready.promise; release();
        await expect(response.text()).rejects.toThrow(); expect(f.send).toHaveBeenCalledTimes(1);
        expect(f.upstreamRequests[0].signal.aborted).toBe(true);
    } finally { await f.dispose(); }
});

it('replaces cumulative snapshots and never counts reasoning/cache tokens twice', async () => {
 const usage = emptyUsage();
 for (const output of [3, 7, 7]) captureUsage({ protocol: 'openai', usage, data: JSON.stringify({ usage: { prompt_tokens: 100, completion_tokens: output, prompt_tokens_details: { cached_tokens: 20 }, completion_tokens_details: { reasoning_tokens: 4 } } }) });
 expect(usage).toMatchObject({ input: 100, output: 7, cachedRead: 20, reasoning: 4 });
 expect(() => captureUsage({ protocol: 'openai', usage, data: '{"usage":{"prompt_tokens":-1,"completion_tokens":7}}' })).toThrow();
});

it('routes a neutral provider and non-pinned model by its declared protocol and endpoint', async () => {
 const f = await fixture({ transport: 'memory' });
 const declaration = modelProviderSchema.parse({ protocol: 'openai', endpoint: 'https://models.example.test', label: 'Acme models', models: [{
  id: 'acme-chat-3', label: 'Acme chat', efforts: [{ id: 'high', label: 'High', request: { model: 'forged', stream: false,
   max_completion_tokens: 1, messages: [], reasoning_effort: 'high' } }] }] });
 const settings = { mode: 'model' as const, provider: 'acme-models', model: 'acme-chat-3', effort: 'high', connectionId: 'fixture' };
 const body = { model: settings.model, stream: true, max_completion_tokens: 4096, stream_options: { include_usage: true }, messages: message.messages };
 f.credentials.mockResolvedValue({ ok: true, value: { apiKey: secret, settings, declaration } });
 f.send.mockImplementation(async input => { f.upstreamRequests.push(input); return new Response('data: {"choices":[{"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n', { headers: { 'content-type': 'text/event-stream' } }); });
 try {
  const route = '/api/agent/v1/model/acme-models/chat/completions';
  const response = await f.request({ path: route, body, headers: { authorization: 'Bearer ' + token } });
  expect(response.status).toBe(200); await response.text();
  expect(f.upstreamRequests[0].url).toBe('https://models.example.test/v1/chat/completions');
  expect(JSON.parse(f.upstreamRequests[0].body)).toEqual({ ...body, reasoning_effort: 'high' });
  expect((await f.request({ path: route.replace('acme-models', 'other-provider'), body, headers: { authorization: 'Bearer ' + token } })).status).toBe(400);
  expect((await f.request({ path: route, body: { ...body, model: 'other-model' }, headers: { authorization: 'Bearer ' + token } })).status).toBe(400);
  expect((await f.request({ path: '/api/agent/v1/model/acme-models/v1/messages', body: { ...message, model: settings.model } })).status).toBe(400);
  expect(f.send).toHaveBeenCalledTimes(1);
 } finally { await f.dispose(); }
});

it('merges a declared google effort recursively while validated contents, tools and token bounds win', async () => {
 const f = await fixture({ transport: 'memory' });
 const declaration = modelProviderSchema.parse({ protocol: 'google', endpoint: 'https://models.example.test', label: 'Fixture', models: [{
  id: 'custom-flash', label: 'Custom flash', efforts: [{ id: 'high', label: 'High', request: { contents: [], tools: [],
   generationConfig: { maxOutputTokens: 1, thinkingConfig: { thinkingBudget: 3072 } } } }] }] });
 const settings = { mode: 'model' as const, provider: 'acme-models', model: 'custom-flash', effort: 'high', connectionId: 'fixture' };
 const tools = [{ functionDeclarations: [{ name: 'fixture', parameters: { type: 'object' } }] }];
 const body = { contents: [{ role: 'user', parts: [{ text: 'fixture' }] }], tools, generationConfig: { maxOutputTokens: 4096 } };
 f.credentials.mockResolvedValue({ ok: true, value: { apiKey: secret, settings, declaration } });
 f.send.mockImplementation(async input => { f.upstreamRequests.push(input); return new Response('data: {"candidates":[{"finishReason":"STOP"}]}\n\n', { headers: { 'content-type': 'text/event-stream' } }); });
 try {
  const route = '/api/agent/v1/model/acme-models/v1beta/models/custom-flash:streamGenerateContent';
  const response = await f.request({ path: route, body, headers: { 'x-goog-api-key': token } });
  expect(response.status).toBe(200); await response.text();
  expect(f.upstreamRequests[0].url).toBe('https://models.example.test/v1beta/models/custom-flash:streamGenerateContent?alt=sse');
  expect(JSON.parse(f.upstreamRequests[0].body)).toEqual({ ...body, generationConfig: { maxOutputTokens: 4096, thinkingConfig: { thinkingBudget: 3072 } } });
  expect((await f.request({ path: route.replace('custom-flash:', 'other-flash:'), body, headers: { 'x-goog-api-key': token } })).status).toBe(400);
  expect(f.send).toHaveBeenCalledTimes(1);
 } finally { await f.dispose(); }
});

it('leaves cache and reasoning counts absent when a provider reports none', () => {
 for (const [protocol, data] of [['openai', '{"usage":{"prompt_tokens":10,"completion_tokens":3}}'],
  ['google', '{"usageMetadata":{"promptTokenCount":10,"candidatesTokenCount":3}}'],
  ['anthropic', '{"type":"message_start","message":{"usage":{"input_tokens":10}}}']] as const) {
  const usage = emptyUsage();
  captureUsage({ protocol, usage, data });
  expect([usage.cachedRead, usage.cacheWrite, usage.reasoning]).toEqual([undefined, undefined, undefined]);
 }
});

it('keeps cache-write categories in receipts and records tokens without money', async () => {
 const usage = emptyUsage();
 captureUsage({ protocol: 'anthropic', usage, data: JSON.stringify({ type: 'message_start', message: { usage: { input_tokens: 10,
  cache_read_input_tokens: 5, cache_creation_input_tokens: 5, cache_creation: { ephemeral_5m_input_tokens: 2, ephemeral_1h_input_tokens: 3 } } } }) });
 captureUsage({ protocol: 'anthropic', usage, data: '{"type":"message_delta","usage":{"output_tokens":4}}' });
 captureUsage({ protocol: 'anthropic', usage, data: '{"type":"message_stop"}' });
 const f = await fixture({ transport: 'memory' });
 const rows: unknown[][] = [];
 const db: NonNullable<Parameters<typeof handleModelRequest>[0]['usage']>['db'] = { async query(input) { rows.push(input.values!); return { rows: [], rowCount: 1 }; } };
 try {
  await appendUsage({ db, grant: f.grant, requestId: '0', kind: 'completion', provider: 'acme-models', model: 'custom-chat', now: 1000, usage });
  expect(usage).toMatchObject({ input: 20, output: 4, cachedRead: 5, cacheWrite: { '5m': 2, '1h': 3 } });
  expect(rows[0].slice(6, 8)).toEqual([20, 4]);
  expect(JSON.parse(String(rows[0][8]))).toEqual({ provider: 'acme-models', model: 'custom-chat', usage });
 } finally { await f.dispose(); }
});

it('diagnostic regression records an exception before model admission', async () => {
    const f = await fixture({ transport: 'memory', grantError: new TypeError(token) });
    try {
        expect((await f.request({})).status).toBe(503);
        expect(f.observed).toContainEqual(expect.objectContaining({ operation: 'server.model.request', vendorMessage: 'TypeError' }));
        expect(JSON.stringify(f.observed)).not.toContain(token);
        expect(f.send).not.toHaveBeenCalled();
    } finally { await f.dispose(); }
});
