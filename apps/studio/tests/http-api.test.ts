/** Written-only adapter contract and hostile wire tests. No live server/vendor network. */
import { describe, expect, it } from 'vitest';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import { chatDocumentMaxBytes } from '@open-marketing/contracts';
import type { ApprovalResponse, Outcome, ObserverEvent, ToolCall } from '@open-marketing/contracts';
import { createHttpStudioApi, createSampleStudioApi, instrumentStudioApi, parseStudioSnapshot } from '../src/shared/api/index.js';
import type { StudioSnapshot, StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

it('shares concurrent catalog reads for equivalent queries', async () => {
    const { runtime } = testRuntime();
    const requests: URL[] = [];
    const api = createHttpStudioApi({ runtime, baseUrl: 'http://fixture.test', observer: { observe() {} },
        async fetch(url) {
            requests.push(new URL(String(url)));
            return Response.json({ ok: true, value: { items: [], cursor: null } });
        } });
    const addons = api.addons!;
    const results = await Promise.all([
        addons.list({ query: { kind: 'agent-plugin', limit: 100 } }),
        addons.list({ query: { limit: 100, kind: 'agent-plugin' } }),
        addons.list({ query: { kind: 'agent-plugin', limit: 100, cursor: 'next' } }),
    ]);
    expect(results).toEqual(Array(3).fill({ ok: true, value: { items: [], cursor: null } }));
    expect(requests.map(url => url.searchParams.get('cursor'))).toEqual([null, 'next']);
});

it('bounds raw attachment reads without requiring Content-Length', async () => {
    const { runtime } = testRuntime();
    const chunk = new Uint8Array(1024 * 1024);
    let bytes = 0;
    let cancelled = false;
    const stream = new ReadableStream({
        pull(controller) {
            if (bytes > chatDocumentMaxBytes + chunk.byteLength) { controller.close(); return; }
            controller.enqueue(chunk);
            bytes += chunk.byteLength;
        },
        cancel() { cancelled = true; },
    });
    const original = Uint8Array.of(0xef, 0xbb, 0xbf, 0x00, 0xff);
    const api = createHttpStudioApi({ runtime, baseUrl: 'http://fixture.test', observer: { observe() {} },
        async fetch(url) { return new Response(String(url).includes('/oversized/') ? stream : original); } });
    const good = await api.media!.content!({ id: 'bytes' });
    expect(good).toEqual({ ok: true, value: original.buffer });
    expect(await api.media!.content!({ id: 'oversized' })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    expect(cancelled).toBe(true);
});

it.each([{ to: 'qualified', conversionSharing: 'queued' }, { to: 'won', conversionSharing: 'not_shared' }] as const)(
    'preserves $conversionSharing in the $to stage response', async ({ to, conversionSharing }) => {
        const lead = { leadId: 'lead-1', source: { kind: 'form', ref: 'submission-1' }, stage: to, revision: 2,
            erased: false, attribution: { campaign: null }, conversionSharing };
        const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: testRuntime().runtime, observer: { observe() {} },
            fetch: async () => Response.json({ ok: true, value: { status: 'completed', output: lead } }) });
        const request = { leadId: lead.leadId, to, expectedRevision: 1, changeId: 'change-1' };
        expect(await api.setLeadStage!({ request })).toEqual({ ok: true, value: lead });
    });

it('sends one catalog stage change, validates its response, and keeps sample leads unavailable', async () => {
    const host = testRuntime();
    const calls: { path: string; init?: RequestInit }[] = [];
    let malformed = false;
    const lead = { leadId: 'lead-1', source: { kind: 'form', ref: 'submission-1' }, stage: 'qualified', revision: 2, erased: false, attribution: { campaign: null } };
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} },
        fetch: async (input, init) => { calls.push({ path: new URL(String(input)).pathname, init });
            return Response.json({ ok: true, value: { status: 'completed', output: malformed ? { ...lead, revision: '2' } : lead } }); } });
    const request = { leadId: 'lead-1', to: 'qualified' as const, expectedRevision: 1, changeId: 'change-1' };
    expect(await api.setLeadStage!({ request })).toEqual({ ok: true, value: lead });
    expect(calls[0].path).toBe('/api/tools/call');
    expect(calls[0].init?.method).toBe('POST');
    expect(JSON.parse(String(calls[0].init?.body))).toEqual({ input: request, name: 'om_leads_set_stage', operationId: expect.any(String) });
    malformed = true;
    expect(await api.setLeadStage!({ request: { ...request, changeId: 'change-2' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(await createSampleStudioApi({ runtime: host.runtime }).setLeadStage!({ request })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(calls).toHaveLength(2);
    expect(host.pending()).toBe(0);
});

it.each(['archive', 'restore_archive', 'restore_trash'] as const)('sends %s through the instrumented conversation API', async move => {
    const { runtime } = testRuntime();
    const input = { conversationId: 'fixture-chat', move };
    const calls: ToolCall[] = [];
    const raw = createHttpStudioApi({ runtime, baseUrl: 'http://fixture.test', observer: { observe() {} },
        async fetch(url, init) {
            expect(new URL(String(url)).pathname).toBe('/api/tools/call');
            expect(init?.method).toBe('POST');
            calls.push(JSON.parse(String(init?.body)) as ToolCall);
            return Response.json({ ok: true, value: { status: 'completed', output: { moved: true } } });
        } });
    const { api } = instrumentStudioApi({ api: raw, runtime, observability: createNoopObservabilityPort({}) });
    expect(await api.moveConversation!(input)).toEqual({ ok: true, value: { moved: true } });
    expect(calls).toEqual([{ name: 'om_conversation_move', input, operationId: expect.any(String) }]);
});

it.each(['lost', 'foreign-card', 'foreign-receipt'] as const)('reconciles %s by the original operation ID without another POST', async fault => {
    const { runtime } = testRuntime();
    const posts: ToolCall[] = [];
    let repaired = false;
    const api = createHttpStudioApi({ runtime, baseUrl: 'http://fixture.test', observer: { observe() {} },
        async fetch(url, init) {
            if (init?.method === 'POST') {
                const call = JSON.parse(String(init.body)) as ToolCall;
                posts.push(call);
                if (fault === 'lost') throw new Error('Lost POST reply');
                return Response.json({ ok: true, value: { status: 'pending', operationId: call.operationId, cardId: 'card' } });
            }
            const operationId = posts[0].operationId;
            if (String(url).endsWith('/card')) return Response.json({ ok: true, value: { operationId: 'foreign', cardId: 'card', argumentsDigest: 'a'.repeat(64),
                arguments: { tool: 'om_conversations_delete', input: { conversationId: 'chat' } }, expiresAt: 301000, classification: 'destructive', allowedChoices: ['allow', 'cancel'] } });
            expect(String(url)).toMatch('/api/tools/operations/' + operationId);
            if (repaired) return Response.json({ ok: true, value: { status: 'completed', operationId, output: { deleted: true } } });
            return Response.json({ ok: true, value: { status: 'pending', operationId: fault === 'foreign-card' ? operationId : 'foreign', cardId: 'card' } });
        } });
    const input = { conversationId: 'chat' };
    expect(await api.deleteConversation!(input)).toMatchObject({ ok: false, error: { message: expect.stringContaining(posts[0].operationId) } });
    expect(api.toolOperations?.getSnapshot()).toEqual({ card: null, unconfirmedId: posts[0].operationId });
    repaired = true;
    expect(await api.deleteConversation!(input)).toEqual({ ok: true, value: { deleted: true } });
    expect(posts).toHaveLength(1);
    expect(api.toolOperations?.getSnapshot().unconfirmedId).toBeNull();
});

it('keeps a tool write incident when reconciliation finds no receipt', async () => {
    const { runtime } = testRuntime();
    let posts = 0;
    const message = 'Tool service returned an invalid receipt.';
    const error = { code: 'protocol_mismatch', message, incidentId: 'fixture-tool-trace', retryable: false };
    const api = createHttpStudioApi({ runtime, baseUrl: 'http://fixture.test', observer: { observe() {} },
        async fetch(_url, init) {
            if (init?.method === 'POST') {
                posts++;
                return Response.json({ ok: false, error }, { status: 502 });
            }
            return Response.json({ ok: false, error: { code: 'unavailable', message: 'Receipt not found.', retryable: false } }, { status: 404 });
        } });
    if (!api.deleteConversation) throw new Error('HTTP delete port missing');
    const result = await api.deleteConversation({ conversationId: 'chat' });
    expect(result).toMatchObject({ ok: false, error: { code: error.code, incidentId: error.incidentId,
        message: expect.stringMatching(/Tool service returned an invalid receipt\..+Incident ID: fixture-tool-trace.+Reconcile before submitting again\./) } });
    expect(posts).toBe(1);
    expect(api.toolOperations?.getSnapshot().unconfirmedId).toEqual(expect.any(String));
});

it('sends browser pilot controls over the generic call endpoint', async () => {
    const host = testRuntime();
    const calls: unknown[] = [];
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} },
        async fetch(input, init) {
            calls.push({ path: new URL(String(input)).pathname, body: JSON.parse(String(init?.body)) });
            return Response.json({ ok: true, value: { status: 'completed', output: { stopped: true } } });
        } });
    const controls: import('@open-marketing/contracts').ToolCall[] = [
        { name: 'om_browser_stop', operationId: 'stop', input: {} },
        { name: 'om_browser_settings', operationId: 'resume', input: { op: 'resume' } },
        { name: 'om_browser_handoff', operationId: 'tab-resume', input: { op: 'resume', tabId: 'tab' } },
    ];
    for (const call of controls) expect(await api.tool!({ call })).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(calls).toEqual(controls.map(body => ({ path: '/api/tools/call', body })));
});

it.each([
    [{ kind: 'backend', body: { backendPluginId: null } }, { op: 'set_backend', backendPluginId: null }],
    [{ kind: 'backend', body: { backendPluginId: 'plugin', values: { profile: 'owner' } } }, { op: 'set_backend', backendPluginId: 'plugin', values: { profile: 'owner' } }],
    [{ kind: 'sites', body: { url: 'https://fixture.test', mode: 'allow' } }, { op: 'set_site', url: 'https://fixture.test', mode: 'remove' }],
    [{ kind: 'handoff', body: { op: 'take_over', tabId: 'tab' } }, { op: 'request', tabId: 'tab', reason: 'manual' }],
] as const)('maps browser $kind through one catalog action', async (command, input) => {
    const { runtime } = testRuntime(); const calls: ToolCall[] = [];
    const api = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime, observer: { observe() {} }, async fetch(url, init) {
        expect(new URL(String(url)).pathname).toBe('/api/tools/call');
        expect(init?.method).toBe('POST');
        calls.push(JSON.parse(String(init?.body)) as ToolCall);
        const output = command.kind === 'handoff' ? { tabId: 'tab', state: 'waiting_for_user' } : { saved: true };
        return Response.json({ ok: true, value: { status: 'completed', output } });
    } });
    expect(await api.browserCommand!({ command })).toEqual({ ok: true, value: null });
    expect(calls).toEqual([{ name: command.kind === 'handoff' ? 'om_browser_handoff' : 'om_browser_settings', input, operationId: expect.any(String) }]);
});

function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error(required.result.error.message);
    return required.result.value;
}

/** Native fetch double wraps the existing sample public API; fixtures never bypass its validation. */
function sampleTransport(required: { sample: StudioApiPort; calls: RequestInit[] }): typeof fetch {
    return async (input, init) => {
        required.calls.push(init ?? {});
        const path = new URL(String(input)).pathname;
        if (path === '/api/studio/snapshot') return Response.json(await required.sample.snapshot({ signal: init?.signal ?? undefined }));
        const response: ApprovalResponse = JSON.parse(String(init?.body));
        return Response.json(await required.sample.approve({ response }));
    };
}

/** Same snapshot/approval boundary assertions run on the sample and HTTP implementation. */
for (const kind of ['sample', 'http'] as const) {
    describe(kind + ' StudioApiPort boundary', () => {
        it('returns validated repeatable snapshots and records only the exact offered approval', async () => {
            const host = testRuntime();
            const sample = createSampleStudioApi({ runtime: host.runtime });
            const calls: RequestInit[] = [];
            const api = kind === 'sample' ? sample : createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321',
                fetch: sampleTransport({ sample, calls }), runtime: host.runtime, observer: { observe() {} } });
            const first = value({ result: await api.snapshot({}) });
            expect(value({ result: await api.snapshot({}) })).toEqual(first);
            expect(parseStudioSnapshot({ input: first }).ok).toBe(true);
            const card = first.cards.find(card => card.classification === 'spend');
            expect(card).toBeDefined();
            if (!card) throw new Error('Missing fixture spend card');
            const response: ApprovalResponse = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' };
            expect(await api.approve({ response: { ...response, argumentsDigest: 'f'.repeat(64) } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(await api.approve({ response: { ...response, choice: 'always_allow' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
            expect(await api.approve({ response })).toEqual({ ok: true, value: { status: 'recorded' } });
            expect(host.pending()).toBe(0);
        });
    });
}

it('uses same-origin cookies and injected tracing without reading tokens or following redirects', async () => {
    const host = testRuntime();
    const sample = createSampleStudioApi({ runtime: host.runtime });
    const calls: RequestInit[] = [];
    const observed: ObserverEvent[] = [];
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', fetch: sampleTransport({ sample, calls }), runtime: host.runtime,
        observer: { observe: event => { observed.push(event); } } });
    expect((await api.snapshot({})).ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'GET', credentials: 'same-origin', redirect: 'manual' });
    const headers = new Headers(calls[0].headers);
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('cookie')).toBe(false);
    expect(headers.get('x-correlation-id')).toMatch(/^test-/);
    expect(headers.get('x-trace-id')).toMatch(/^test-/);
    expect(observed).toHaveLength(1);
    expect(observed[0].outcome).toBe('succeeded');
});

it('rejects malformed, oversized, secret-bearing and contradictory responses without a sample fallback', async () => {
    const host = testRuntime();
    const sample = createSampleStudioApi({ runtime: host.runtime });
    const snapshot: StudioSnapshot = value({ result: await sample.snapshot({}) });
    const responses = [
        { response: () => new Response('invalid'), code: 'protocol_mismatch' },
        { response: () => Response.json({ ok: true, value: snapshot, unknown: true }), code: 'protocol_mismatch' },
        { response: () => Response.json({ ok: true, value: snapshot }, { status: 500 }), code: 'protocol_mismatch' },
        { response: () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } }), code: 'protocol_mismatch' },
        { response: () => new Response('x'.repeat(262145)), code: 'limit_exceeded' },
        { response: () => Response.json({ ok: true, value: { ...snapshot, workspace: 'Bearer private-fixture' } }), code: 'invalid_input' },
        { response: () => Response.json({ ok: true, value: { ...snapshot, cards: [...snapshot.cards, { invalid: true }] } }), code: 'invalid_input' },
    ];
    for (const fixture of responses) {
        const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} }, fetch: async () => fixture.response() });
        expect(await api.snapshot({})).toMatchObject({ ok: false, error: { code: fixture.code } });
    }
    expect(host.pending()).toBe(0);
});

it('validates configuration and approval inputs before fetching', async () => {
    const host = testRuntime();
    let calls = 0;
    const deps = { runtime: host.runtime, observer: { observe() {} }, fetch: async () => { calls++; throw new Error('No fetch expected'); } };
    for (const baseUrl of ['file:///tmp', 'http://user:pass@localhost', 'http://localhost/path', 'http://localhost?query=1', 'invalid']) {
        expect(await createHttpStudioApi({ ...deps, baseUrl }).snapshot({})).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    }
    const api = createHttpStudioApi({ ...deps, baseUrl: 'http://127.0.0.1:4321' });
    expect(await api.snapshot({ signal: AbortSignal.abort() })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await api.approve({ response: { cardId: 'card', operationId: 'operation', argumentsDigest: 'invalid', choice: 'allow' } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    expect(calls).toBe(0);
});

it('dispatches assistant requests once and reports transport failures without sample fallback', async () => {
    const host = testRuntime();
    const calls: { path: string; method: string | undefined; body: BodyInit | null | undefined }[] = [];
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} },
        async fetch(url, init) {
            const target = new URL(String(url));
            calls.push({ path: target.pathname + target.search, method: init?.method, body: init?.body });
            throw new Error('Fixture server unavailable');
        } });
    expect(await api.start({ message: { id: 'message', role: 'user', text: 'fixture' }, conversationId: 'chat', signal: new AbortController().signal })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(await api.cancel({ runId: 'run', reason: 'owner' })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    const events = [];
    for await (const event of api.events({ runId: 'run', after: 0, signal: new AbortController().signal })) events.push(event);
    expect(events).toEqual([{ ok: false, error: { code: 'unavailable', message: 'Server response unavailable', retryable: false } }]);
    expect(calls).toEqual([
        { path: '/api/runs', method: 'POST', body: JSON.stringify({ prompt: 'fixture', conversationId: 'chat' }) },
        { path: '/api/tools/call', method: 'POST', body: expect.stringContaining('"input":{"runId":"run"}') },
        { path: expect.stringMatching(/^\/api\/tools\/operations\/test-/), method: 'GET', body: undefined },
        { path: '/api/runs/run/events?after=0', method: 'GET', body: undefined },
    ]);
    expect(host.pending()).toBe(0);
});

it.each([
    { code: 'protocol_mismatch', status: 502 },
    { code: 'unavailable', status: 503 },
    { code: 'limit_exceeded', status: 429 },
    { code: 'limit_exceeded', status: 413 },
] as const)('keeps the write diagnostic and classifies HTTP $status', async ({ code, status }) => {
    const { runtime } = testRuntime();
    const message = 'Request reached the fixture service.';
    const error = { code, message, retryable: true, retryAfterSeconds: 7 };
    let calls = 0;
    const api = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime, observer: { observe() {} },
        async fetch() { calls++; return Response.json({ ok: false, error }, { status }); } });
    const result = await api.start({ message: { id: 'message', role: 'user', text: 'fixture' }, conversationId: 'chat', signal: new AbortController().signal });
    if (status === 413) expect(result).toEqual({ ok: false, error });
    else expect(result).toEqual({ ok: false, acceptanceUnknown: true, error: { ...error,
        message: message + ' Write response unavailable; outcome unknown. Refresh before another submission.' } });
    expect(calls).toBe(1);
});

it.each([
    { body: JSON.stringify({ ok: false, error: { code: 'unavailable', message: 'Fixture unavailable.', retryable: false, incidentId: 'server-trace' } }),
        code: 'unavailable', message: 'Fixture unavailable.' },
    { body: 'Fixture proxy unavailable', code: 'protocol_mismatch', message: 'The server sent a reply the app could not read.' },
])('keeps HTTP incidents on uncertain writes ($code)', async ({ body, code, message }) => {
    const { runtime } = testRuntime();
    const api = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime, observer: { observe() {} },
        fetch: async () => new Response(body, { status: 503, headers: { 'x-incident-id': 'server-trace' } }) });
    const result = await api.start({ message: { id: 'message', role: 'user', text: 'fixture' }, conversationId: 'chat', signal: new AbortController().signal });
    expect(result).toMatchObject({ ok: false, acceptanceUnknown: true, error: { code, incidentId: 'server-trace',
        message: message + ' Write response unavailable; outcome unknown. Refresh before another submission. (Incident ID: server-trace)' } });
});

it('deadlines and abort release resources, and uncertain writes are sent once', async () => {
    const host = testRuntime();
    let calls = 0;
    const fetchUntilAbort: typeof fetch = async (_input, init) => {
        calls++;
        return new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('fixture timeout')), { once: true }));
    };
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', fetch: fetchUntilAbort, runtime: host.runtime, observer: { observe() {} } });
    const pending = api.approve({ response: { cardId: 'card', operationId: 'operation', argumentsDigest: 'a'.repeat(64), choice: 'allow' } });
    host.advance({ ms: 15000 });
    expect(await pending).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('outcome unknown') } });
    expect(calls).toBe(1);
    expect(host.pending()).toBe(0);
    const controller = new AbortController();
    const read = api.snapshot({ signal: controller.signal });
    controller.abort();
    expect(await read).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(host.pending()).toBe(0);
});

it('holds the deadline through streamed response consumption and rejects uncertain acknowledgements', async () => {
    const host = testRuntime();
    let cancelled = false;
    const responseReady = Promise.withResolvers<void>();
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} },
        fetch: async (_input, init) => {
            const body = new ReadableStream<Uint8Array>({
                start(controller) {
                    controller.enqueue(new TextEncoder().encode('{"ok":true,'));
                    init?.signal?.addEventListener('abort', () => { cancelled = true; controller.error(new Error('fixture body timeout')); }, { once: true });
                },
            });
            responseReady.resolve();
            return new Response(body);
        },
    });
    const pending = api.approve({ response: { cardId: 'card', operationId: 'operation', argumentsDigest: 'a'.repeat(64), choice: 'allow' } });
    await responseReady.promise;
    host.advance({ ms: 15000 });
    expect(await pending).toMatchObject({ ok: false, error: { code: 'unavailable', message: expect.stringContaining('outcome unknown') } });
    expect(cancelled).toBe(true);
    expect(host.pending()).toBe(0);
});

it('stages large picker ZIPs and folder DTOs through the same binary ingress', async () => {
    const host = testRuntime();
    const bodies: unknown[] = [];
    const api = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime: host.runtime, observer: { observe() {} },
        async fetch(url, init) {
            const target = new URL(String(url));
            expect(target.pathname).toBe('/api/attachments');
            expect(init?.method).toBe('POST');
            bodies.push(init?.body);
            return Response.json({ ok: true, value: { path: 'staged', name: target.searchParams.get('name'),
                kind: target.searchParams.has('kind') ? 'files' : 'file', size: (init?.body as Blob).size } });
        },
    });
    const zip = new File([new Uint8Array(26 * 1024 * 1024)], 'fixture.zip');
    expect(await api.attachments!.upload({ file: zip, signal: host.runtime.abort().signal }))
        .toMatchObject({ ok: true, value: { path: 'staged', kind: 'file', size: zip.size } });
    expect(bodies[0]).toBe(zip);
    const upload = { kind: 'files' as const, files: [{ path: 'root/SKILL.md', base64: 'AAAA'.repeat(20000) }] };
    expect(await api.attachments!.uploadFolder!({ name: 'root', upload })).toEqual({ ok: true, value: { id: 'staged', name: 'root' } });
    expect((bodies[1] as Blob).size).toBeGreaterThan(65536);
});

it('lets a large upload run past 15 s while a small call still stops there', async () => {
    const host = testRuntime();
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} },
        fetch: (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))) });
    const owner = new AbortController();
    const settled: string[] = [];
    const file = new File([new Uint8Array(8 * 1024 * 1024)], 'fixture.zip');
    const staged = api.attachments!.upload({ file, signal: owner.signal }).finally(() => { settled.push('attachment'); });
    const media = api.media!.upload!({ filename: 'fixture.mp4', dataBase64: 'AAAA'.repeat(1024 * 1024), signal: owner.signal }).finally(() => { settled.push('media'); });
    const small = api.approve({ response: { cardId: 'card', operationId: 'operation', argumentsDigest: 'a'.repeat(64), choice: 'allow' } });
    host.advance({ ms: 15_000 });
    expect(await small).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(settled).toEqual([]);
    owner.abort();
    await Promise.all([staged, media]);
    expect(host.pending()).toBe(0);
});

it('gives the Office page a minute and marks a server that never answers as worth retrying', async () => {
    const host = testRuntime();
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} },
        fetch: (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))) });
    let settled = false;
    const reading = api.officePage!({ signal: new AbortController().signal }).finally(() => { settled = true; });
    host.advance({ ms: 15_000 });
    await Promise.resolve();
    expect(settled).toBe(false);
    host.advance({ ms: 45_000 });
    expect(await reading).toMatchObject({ ok: false, error: { code: 'expired', retryable: true } });
    const calendar = api.calendarPage!({ signal: new AbortController().signal });
    host.advance({ ms: 60_000 });
    expect(await calendar).toMatchObject({ ok: false, error: { code: 'expired', retryable: true } });
});

it('aborts with a reason that tells a request that timed out from one that was left', async () => {
    const host = testRuntime();
    const reasons: string[] = [];
    const fetchUntilAbort: typeof fetch = (_url, init) => new Promise((_resolve, reject) => init?.signal?.addEventListener('abort', () => {
        reasons.push((init.signal!.reason as Error).name);
        reject(init.signal!.reason);
    }, { once: true }));
    const api = createHttpStudioApi({ baseUrl: 'http://127.0.0.1:4321', runtime: host.runtime, observer: { observe() {} }, fetch: fetchUntilAbort });
    const timed = api.snapshot({ signal: new AbortController().signal });
    host.advance({ ms: 15_000 });
    await timed;
    const owner = new AbortController();
    const left = api.snapshot({ signal: owner.signal });
    owner.abort();
    await left;
    expect(reasons).toEqual(['TimeoutError', 'AbortError']);
});

it('reads approval queue summaries through a bounded owner page', async () => {
    const { runtime } = testRuntime();
    const summaries = Array.from({ length: 7 }, (_, index) => ({
        cardId: 'card-' + index, reviewTitle: 'Review fixture change', expiresAt: 301000,
    }));
    const api = createHttpStudioApi({ runtime, baseUrl: 'http://fixture.test', observer: { observe() {} },
        async fetch(input, init) {
            const url = new URL(String(input));
            expect(url.pathname).toBe('/api/safety/approvals');
            expect(url.searchParams.get('limit')).toBe('7');
            expect(url.searchParams.get('cursor')).toBe('cursor');
            expect(init?.method).toBe('GET');
            return Response.json({ ok: true, value: { items: summaries.map(card => ({
                ...card, arguments: { input: 'x'.repeat(32000) },
            })), cursor: 'next' } });
        } });
    expect(await api.approvalQueue!({ cursor: 'cursor' })).toEqual({ ok: true, value: { items: summaries, cursor: 'next' } });
});
