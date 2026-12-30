/** Written-only MCP envelope regressions; the injected transport makes no network calls. */
import { expect, it, vi } from 'vitest';
import type { StartRunRequest } from '@open-marketing/contracts';
import { assistantContextMaxBytes, chatDocumentMaxBytes, chatImageMaxBytes, chatImagesMaxBytes, fileToolOutputMaxBytes } from '@open-marketing/contracts';
import { createOmModelClient } from '../src/om-client/index.js';

const run: StartRunRequest = { protocolVersion: 1, agentInstanceId: 'agent', conversationId: 'conversation', runId: 'run',
    runBearer: 'fixture'.padEnd(64, 'x'), prompt: 'Read saved history',
    context: { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'agent', agentInstanceId: 'agent', runId: 'run' },
        runId: 'run', correlationId: 'correlation', traceId: 'trace' },
    grant: { protocolVersion: 1, grantId: 'grant', agentInstanceId: 'agent', conversationId: 'conversation', runId: 'run',
        scope: { ownerId: 'owner', workspaceId: 'workspace' }, capabilities: ['context', 'events', 'model', 'tools'], expiresAt: 10000, authenticationEpoch: 1000, revoked: false } };

it('tells the assistant to wait for a reply when asked to confirm an ordinary change first', () => {
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', fetch: vi.fn(), observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }) });
    expect(client.system).toMatch(/unless the user asks you to confirm first\. For an ordinary change .* wait for their reply before calling the tool\./);
});

for (const scenario of [
    { name: 'document page above the old cap', output: 'x'.repeat(200000), accepted: true },
    { name: 'payload exceeds the document response limit', output: 'x'.repeat(fileToolOutputMaxBytes - 1), accepted: false },
]) it('validates the complete MCP result / ' + scenario.name, async () => {
    const output = scenario.output;
    const completed = { status: 'completed' as const, output };
    const rpc = { jsonrpc: '2.0', id: 'operation', result: { content: [{ type: 'text', text: JSON.stringify(completed) }] } };
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch(url, options) {
            expect(String(url)).toBe('http://127.0.0.1:31000/api/agent/v1/mcp');
            expect(new Headers(options?.headers).get('authorization')).toBe('Bearer ' + run.runBearer);
            expect(JSON.parse(String(options?.body))).toMatchObject({ id: 'operation', method: 'tools/call', params: { name: 'execute_delegated_tool' } });
            return Response.json(rpc);
        } });
    const result = await client.executeTool({ run, signal: new AbortController().signal,
        call: { name: 'execute_delegated_tool', operationId: 'operation', input: { toolId: 'om_conversations_get', input: { id: 'conversation', limit: 1 } } } });
    if (scenario.accepted) expect(result).toEqual({ ok: true, value: completed });
    else expect(result.ok).toBe(false);
});

it.each([
    { name: 'exact cap', byteLength: 131072, invalidUtf8: false, accepted: true },
    { name: 'cap plus one', byteLength: 131073, invalidUtf8: false, accepted: false },
    { name: 'invalid UTF-8', byteLength: 256, invalidUtf8: true, accepted: false },
])('bounds and strictly decodes tools/list / $name', async scenario => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: run.grant.grantId, result: { tools: [{ name: 'fixture_tool', description: '~', inputSchema: {} }] } });
    const bytes = new TextEncoder().encode(body.padEnd(scenario.byteLength, ' '));
    if (scenario.invalidUtf8) bytes[body.indexOf('~')] = 0xFF;
    expect(bytes.byteLength).toBe(scenario.byteLength);
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch(_url, options) { expect(JSON.parse(String(options?.body))).toMatchObject({ method: 'tools/list' }); return new Response(bytes); } });
    const result = await client.loadTools!({ run, signal: new AbortController().signal });
    expect(result).toMatchObject(scenario.accepted ? { ok: true } : { ok: false, error: { code: 'unavailable' } });
});

it('recovers a lost delegated reply by reading the same operation once without resubmitting it', async () => {
    const calls: string[] = [];
    const completed = { status: 'completed', output: { saved: true } };
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch(url, options) {
            const request = `${options?.method} ${new URL(String(url)).pathname}`;
            calls.push(request);
            if (request === 'POST /api/agent/v1/mcp') throw new Error('Reply dropped after dispatch');
            return Response.json({ ok: true, value: { ...completed, operationId: 'attempt' } });
        } });
    const result = await client.executeTool({ run, signal: new AbortController().signal,
        call: { name: 'execute_delegated_tool', operationId: 'attempt', input: { toolId: 'om_campaign_deploy_paused', input: {} } } });
    expect(result).toEqual({ ok: true, value: completed });
    expect(calls).toEqual(['POST /api/agent/v1/mcp', 'GET /api/agent/v1/runs/run/operations/attempt']);
});

it.each(['unknown', 'failed'] as const)('checks a paused deployment refusal against the durable %s outcome', async status => {
    const calls: string[] = [];
    const error = { code: 'unavailable', message: 'Constituent outcome uncertain', retryable: false };
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch(url, options) {
            const request = `${options?.method} ${new URL(String(url)).pathname}`;
            calls.push(request);
            if (request === 'POST /api/agent/v1/mcp') return Response.json({ jsonrpc: '2.0', id: 'attempt', result: {
                isError: true, structuredContent: { code: error.code, message: error.message },
                content: [{ type: 'text', text: error.message }],
            } });
            return Response.json({ ok: true, value: { status, operationId: 'attempt', error } });
        } });
    const result = await client.executeTool({ run, signal: new AbortController().signal,
        call: { name: 'execute_delegated_tool', operationId: 'attempt',
            input: { toolId: 'om_campaign_deploy_paused', input: { campaignId: 'draft' } } } });
    expect(result).toMatchObject({ ok: false, error });
    expect(result.unknownOutcome).toBe(status === 'unknown' ? true : undefined);
    expect(calls).toEqual(['POST /api/agent/v1/mcp', 'GET /api/agent/v1/runs/run/operations/attempt']);
});

it.each([
    { operationId: 'attempt', started: false, valid: true },
    { operationId: 'another-operation', started: false, valid: false },
    { operationId: 'attempt', started: true, valid: false },
])('accepts pending receipts only for the bound, unstarted operation / $operationId $started', async ({ operationId, started, valid }) => {
    const pending = { status: 'pending', operationId: 'attempt' };
    const fetch = vi.fn(async () => Response.json({ jsonrpc: '2.0', id: 'attempt', result: {
        structuredContent: { status: 'pending', operationId, started }, content: [{ type: 'text', text: JSON.stringify(pending) }],
    } }));
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', fetch, observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }) });
    const result = await client.executeTool({ run, signal: new AbortController().signal,
        call: { name: 'execute_delegated_tool', operationId: 'attempt', input: { toolId: 'om_campaign_deploy_paused', input: {} } } });
    expect(result).toMatchObject(valid ? { ok: true, value: pending } : { ok: false, error: { code: 'protocol_mismatch' } });
    expect(fetch).toHaveBeenCalledTimes(1);
});

const contextCap = 4 * Math.ceil(chatImagesMaxBytes / 3) + assistantContextMaxBytes + 128 * 1024;
it.each([
    { name: 'large image context', byteLength: 200000, accepted: true },
    { name: 'exact image context cap', byteLength: contextCap, accepted: true },
    { name: 'context cap plus one', byteLength: contextCap + 1, accepted: false },
])('permits larger responses only for context / $name', async scenario => {
    const image = { mimeType: 'image/png', data: 'AAAA'.repeat(35000) };
    const envelope = { ok: true, value: { settings: { mode: 'model', provider: 'fixture-models', model: 'fixture', connectionId: 'connection' }, messages: [], images: [image] } };
    const bytes = new TextEncoder().encode(JSON.stringify(envelope).padEnd(scenario.byteLength, ' '));
    const observed: unknown[] = [];
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe(event) { observed.push(event); } },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch(url) { expect(String(url)).toContain('/runs/run/context'); return new Response(bytes); } });
    const result = await client.load({ run, signal: new AbortController().signal });
    expect(result).toMatchObject(scenario.accepted ? envelope : { ok: false, error: { code: 'unavailable' } });
    expect(JSON.stringify(observed)).not.toContain(image.data);
});

it.each([
    { length: 3, status: 200, accepted: true },
    { length: 2, status: 200, accepted: false },
    { length: chatDocumentMaxBytes + 1, status: 200, accepted: false },
    { length: 3, status: 403, accepted: false },
])('fetches raw documents only from the accepting run context route ($length bytes, HTTP $status)', async scenario => {
    const bytes = new Uint8Array([0, 127, 255]);
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch(url, options) {
            expect(new Headers(options?.headers).get('authorization')).toBe('Bearer ' + run.runBearer);
            const path = new URL(String(url)).pathname;
            if (path.endsWith('/context')) return Response.json({ ok: true, value: {
                settings: { mode: 'cli', provider: 'fixture-models', runtimeId: 'fixture-cli', model: 'fixture', connectionId: null }, messages: [],
                attachments: [{ path: 'current-doc', name: 'current.pdf', kind: 'file', size: 3 }, { path: 'archive-ref', name: 'package.ZIP', kind: 'file', size: 70000 }],
            } });
            expect(path).toBe('/api/agent/v1/runs/run/context/documents/current-doc');
            return new Response(bytes, { status: scenario.status, headers: { 'content-type': 'application/octet-stream', 'content-length': String(scenario.length) } });
        } });
    const result = await client.load({ run, signal: new AbortController().signal });
    expect(result).toMatchObject(scenario.accepted ? { ok: true, value: { documents: [{ name: 'current.pdf', bytes }] } } : { ok: false, error: { code: 'unavailable' } });
});


/** Injected virtual deadlines exercise the actual callback adapter with no wall-clock sleeps. */
function delayedCallback() {
    const deadlines: number[] = [];
    const dispose = vi.fn();
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline({ timeoutMs }) {
            deadlines.push(timeoutMs);
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), timeoutMs);
            return { signal: controller.signal, dispose() { clearTimeout(timer); dispose(); } };
        },
        async fetch(_url, options) {
            await new Promise<void>((resolve, reject) => {
                const timer = setTimeout(finish, 20000);
                function abort() { clearTimeout(timer); reject(new Error('Deadline')); }
                function finish() { options?.signal?.removeEventListener('abort', abort); resolve(); }
                options?.signal?.addEventListener('abort', abort, { once: true });
            });
            const rpc = JSON.parse(String(options?.body ?? '{}'));
            return Response.json({ jsonrpc: '2.0', id: rpc.id, result: { content: [{ type: 'text', text: JSON.stringify({ status: 'pending', operationId: rpc.id, cardId: 'card' }) }] } });
        } });
    return { client, deadlines, dispose };
}

it('returns a preparation card after a simulated 20s tools/call under its 120s deadline', async () => {
    vi.useFakeTimers();
    try {
        const f = delayedCallback();
        const pending = f.client.executeTool({ run, signal: new AbortController().signal,
            call: { name: 'execute_delegated_tool', operationId: 'callback', input: { toolId: 'om_campaign_deploy_paused', input: { campaignId: 'draft' } } } });
        // The same trusted identity binds the callback and the pending result.
        await vi.advanceTimersByTimeAsync(20000);
        expect(await pending).toMatchObject({ ok: true, value: { status: 'pending', operationId: 'callback', cardId: 'card' } });
        expect(f.deadlines).toEqual([120000]); expect(f.dispose).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
});

it.each<{ name: string; invoke(required: { client: ReturnType<typeof createOmModelClient>; run: StartRunRequest; signal: AbortSignal }): Promise<unknown> }>([
    { name: 'context', invoke: ({ client, ...input }) => client.load(input) },
    { name: 'events', invoke: ({ client, ...input }) => client.publish({ ...input, event: { protocolVersion: 1, eventId: 'event', runId: 'run', sequence: 1, correlationId: 'correlation', traceId: 'trace', kind: 'ended', payload: {} } }) },
    { name: 'operations', invoke: ({ client, ...input }) => client.operation!({ ...input, operationId: 'deploy' }) },
    { name: 'card', invoke: ({ client, ...input }) => client.readCard!({ ...input, operationId: 'deploy' }) },
    { name: 'tools/list', invoke: ({ client, ...input }) => client.loadTools!(input) },
])('keeps $name at a simulated 15s deadline', async ({ invoke }) => {
    vi.useFakeTimers();
    try {
        const f = delayedCallback();
        const pending = invoke({ client: f.client, run, signal: new AbortController().signal });
        await vi.advanceTimersByTimeAsync(15000);
        expect(await pending).toMatchObject({ ok: false, error: { code: 'unavailable' } });
        expect(f.deadlines).toEqual([15000]); expect(f.dispose).toHaveBeenCalledTimes(1);
        expect(vi.getTimerCount()).toBe(0);
    } finally { vi.useRealTimers(); }
});

it.each([
    { details: { stage: 'invalid_command_arguments' }, stage: 'invalid_command_arguments', content: 'Correct the nested input. /amount' },
    { details: { failureStage: 'invalid_envelope' }, stage: 'invalid_envelope', content: 'Supply toolId.' },
    { details: { code: 'forbidden', message: 'The operation was refused.' }, stage: undefined, content: 'The operation was refused. Ask the workspace owner.' },
])('preserves Jini errors and their repair guidance for the model / $stage', async ({ details, stage, content }) => {
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch() { return Response.json({ jsonrpc: '2.0', id: 'operation', result: {
            isError: true, structuredContent: details, content: [{ type: 'text', text: content }],
        } }); } });
    expect(await client.executeTool({ run, signal: new AbortController().signal,
        call: { name: 'execute_readonly_delegated_tool', operationId: 'operation', input: {} } }))
        .toMatchObject({ ok: false, modelContent: content, failureStage: stage });
});

it('uses the declared Jini recovery field and omits the rejected value', async () => {
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch() { return Response.json({ jsonrpc: '2.0', id: 'operation', result: {
            isError: true, structuredContent: { stage: 'invalid_command_arguments',
                command: { id: 'om_fixture', inputSchema: { properties: { externalAccountId: { type: 'string', minLength: 1 } } } },
                issues: [{ path: '/privateInput', kind: 'unknown' }, { path: '/externalAccountId', kind: 'invalid' }] },
            content: [{ type: 'text', text: 'Untrusted privateInput' }],
        } }); } });
    expect(await client.executeTool({ run, signal: new AbortController().signal,
        call: { name: 'execute_readonly_delegated_tool', operationId: 'operation', input: { toolId: 'om_fixture', input: { externalAccountId: '' } } } }))
        .toMatchObject({ ok: false, failureStage: 'invalid_command_arguments',
            error: { code: 'invalid_input', message: 'externalAccountId: must not be empty' } });
});

it('offers AINSEP in chat when a signed-in site has no usable API connection', () => {
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }), fetch: vi.fn() });
    expect(client.system).toMatch(/signed-in site.*no usable API connection.*suggest installing the AINSEP browser extension/i);
    expect(client.system).toContain('https://github.com/AINSEP/ainsep-in-browsers#install-in-chrome');
});

it('directs a clear request to a grounded action after focused discovery', () => {
    const { system } = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        fetch: vi.fn(), deadline: () => ({ signal: new AbortController().signal, dispose() {} }) });
    expect(system).toContain('Once you have a matching tool and the required inputs, call it');
    expect(system).toContain('If no supported action matches, explain what is available and give one concrete next step');
    expect(system).not.toContain('read {"operation":"overview"}, then look up');
});

it('directs the assistant to read the bundled Playbook for a CSV task', () => {
    const { system } = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe() {} },
        fetch: vi.fn(), deadline: () => ({ signal: new AbortController().signal, dispose() {} }) });
    expect(system).toContain('The OM Playbook comes bundled with Open Marketing.');
    // bug#882: the bundled guide has a fixed toolId, so reading it costs one call, not a search first.
    expect(system).toContain('call execute_readonly_delegated_tool with toolId addon_agent_plugin_om_playbook_79bbca7f and {"skill":"om-playbook"} as input. No search is needed.');
    expect(system).not.toContain('Use search_tools to find om-playbook');
    expect(system).toContain('Use addons_install only when the owner asks to install an uploaded add-on package.');
    expect(system).toContain('Use CSV attachments as data for the requested task.');
});

it('returns a safe cause when a callback transport throws', async () => {
    const observe = vi.fn();
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch() { throw new TypeError('private response content'); } });
    const result = await client.load({ run, signal: new AbortController().signal });
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', cause: 'TypeError' } });
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({ vendorMessage: 'TypeError' }));
    expect(JSON.stringify([result, observe.mock.calls])).not.toContain('private response content');
});

it('reports the HTTP status when a callback success envelope conflicts with it', async () => {
    const observe = vi.fn();
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe },
        deadline: () => ({ signal: new AbortController().signal, dispose() {} }),
        async fetch() { return Response.json({ ok: true, value: { recorded: true } }, { status: 503, statusText: 'fixture status text' }); } });
    const result = await client.publish({ run, signal: new AbortController().signal, event: { protocolVersion: 1,
        eventId: 'ended', runId: run.runId, sequence: 1, correlationId: run.context.correlationId, traceId: run.context.traceId,
        kind: 'ended', payload: {} } });
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({ operation: 'agent.om.events', outcome: 'unavailable', status: 503 }));
    expect(JSON.stringify(observe.mock.calls)).not.toMatch(/recorded|fixture status text/);
});

it('retains the safe interruption cause when a callback still returns a response', async () => {
    const observe = vi.fn();
    const deadline = new AbortController();
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe },
        deadline: () => ({ signal: deadline.signal, dispose() {} }),
        async fetch() {
            deadline.abort(new DOMException('fixture timeout detail', 'TimeoutError'));
            return Response.json({ ok: true, value: { settings: { mode: 'sandbox' }, messages: [] } });
        } });
    const result = await client.load({ run, signal: new AbortController().signal });
    expect(result).toMatchObject({ ok: false, error: { code: 'cancelled', cause: 'TimeoutError' } });
    expect(observe).toHaveBeenCalledWith(expect.objectContaining({ operation: 'agent.om.context', outcome: 'cancelled', vendorMessage: 'TimeoutError' }));
    expect(JSON.stringify([result, observe.mock.calls])).not.toContain('fixture timeout detail');
});

it.each([
    { scenario: 'transport failure', status: undefined, cause: 'TypeError' },
    { scenario: 'HTTP failure', status: 503, cause: 'Error' },
    { scenario: 'deadline after HTTP success', status: 200, cause: 'TimeoutError' },
])('reports the document callback cause and HTTP status for $scenario', async ({ status, cause }) => {
    const observe = vi.fn();
    const documentDeadline = new AbortController();
    const client = createOmModelClient({ serverOrigin: 'http://127.0.0.1:31000', observer: { observe },
        deadline: () => ({ signal: documentDeadline.signal, dispose() {} }),
        async fetch(url) {
            if (String(url).endsWith('/context')) return Response.json({ ok: true, value: {
                settings: { mode: 'cli', provider: 'fixture-models', runtimeId: 'fixture-cli', model: 'fixture', connectionId: null }, messages: [],
                attachments: [{ path: 'fixture-doc', name: 'fixture.pdf', kind: 'file', size: 3 }],
            } });
            if (!status) throw new TypeError('fixture document body');
            if (status === 200) {
                documentDeadline.abort(new DOMException('fixture timeout detail', 'TimeoutError'));
                return new Response(new Uint8Array(3), { headers: { 'content-type': 'application/octet-stream', 'content-length': '3' } });
            }
            return new Response('fixture document body', { status });
        } });
    const result = await client.load({ run, signal: new AbortController().signal });
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', cause } });
    expect(observe).toHaveBeenCalledWith({ operation: 'agent.om.document', outcome: 'unavailable',
        runId: run.runId, correlationId: run.context.correlationId, traceId: run.context.traceId, vendorMessage: cause,
        ...(status ? { status } : {}) });
    expect(JSON.stringify([result, observe.mock.calls])).not.toMatch(/fixture document body|fixture timeout detail|fixture-doc/);
});
