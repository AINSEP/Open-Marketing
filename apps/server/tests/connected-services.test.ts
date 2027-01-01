/** The whole path for the services the owner can connect: the real server, the bundled Jini providers
 * and four fake collectors on this computer. */
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { expect, it, vi } from 'vitest';
import { bootServer } from '../src/composition/index.js';
import { bindDiagnosticServices } from '../src/composition/diagnostic-services.js';
import { bindOtelTrace } from '../src/composition/otel-trace.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import type { ModelUpstream } from '../src/inbound/model.js';
import { removeStateRoot } from './state-root.js';

async function collector() {
    const bodies: string[] = [];
    const authorizations: (string | undefined)[] = [];
    const server = createServer((request, response) => {
        const chunks: Buffer[] = [];
        request.on('data', chunk => chunks.push(chunk));
        request.on('end', () => {
            authorizations.push(request.headers.authorization);
            const raw = Buffer.concat(chunks);
            bodies.push((request.headers['content-encoding'] === 'gzip' ? gunzipSync(raw) : raw).toString('utf8'));
            response.writeHead(request.url?.includes('ingestion') ? 207 : 200, { 'content-type': 'application/json' });
            response.end('{"successes":[],"errors":[]}');
        });
    });
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No collector address');
    return { bodies, authorizations, port: address.port, url: 'http://127.0.0.1:' + address.port,
        close: () => new Promise<void>(resolve => { server.closeAllConnections(); server.close(() => resolve()); }) };
}

function reply({ text }: { text: string }) {
    const frames = [{ type: 'message_start', message: { id: 'm', role: 'assistant', content: [], usage: { input_tokens: 1 } } },
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
        { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn' }, usage: { output_tokens: 1 } }, { type: 'message_stop' }];
    return new Response(frames.map(data => 'event: ' + data.type + '\ndata: ' + JSON.stringify(data) + '\n\n').join(''), { headers: { 'content-type': 'text/event-stream' } });
}

it('exports exception types and codes without messages or stacks', async () => {
    const destination = await collector();
    try {
        // The server's own plugin loader, so this test adds no second non-literal import.
        const { loadPluginModule } = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)),
            studioRoot: tmpdir(), ready() {} });
        const exporter = await bindOtelTrace({ env: { OTEL_EXPORTER_OTLP_ENDPOINT: destination.url }, ownerToken: 'fixture-owner-token',
            sessionTokens: [], loadModule: loadPluginModule });
        if (!exporter) throw new Error('Expected a trace exporter');
        const error = Object.assign(new TypeError('opaque fixture credential 174'), { code: 'ENOENT' });
        error.stack = 'TypeError: separate fixture stack 283';
        try {
            const query = exporter.port.trackDbQuery({ system: 'sqlite' });
            query.end({ operation: 'SELECT', error });
            expect(await exporter.port.reportError({ error, context: { operation: 'job.run' } })).toBe(true);
        } finally { await exporter.dispose(); }
        const exported = destination.bodies.join('');
        expect(exported.match(/"exception.type"/g)).toHaveLength(2);
        expect.soft(exported.match(/"error.code"/g)).toHaveLength(2);
        expect(exported).toContain('TypeError');
        expect(exported).toContain('ENOENT');
        for (const field of ['exception.message', 'exception.stacktrace', 'opaque fixture credential 174', 'separate fixture stack 283'])
            expect.soft(exported).not.toContain(field);
    } finally { await destination.close(); }
});

// Settings connects its own exporter, apart from the OTEL_* one above.
it('keeps database exception text out of a collector connected in Settings', async () => {
    const destination = await collector();
    try {
        const { loadPluginModule } = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)),
            studioRoot: tmpdir(), ready() {} });
        const addon = { id: 'opentelemetry', name: 'opentelemetry', enabled: true, kind: 'agent-plugin' as const, version: '1', revision: '1', description: '' };
        const context = { scope: { ownerId: 'fixture', workspaceId: randomUUID() }, principal: { kind: 'service' as const, serviceId: 'fixture' },
            correlationId: randomUUID(), traceId: randomUUID() };
        const services = bindDiagnosticServices({ context, loadModule: loadPluginModule, env: {}, ownerToken: 'fixture-owner-token', sessionTokens: [],
            sources: () => ({
                addons: { addons: { list: async () => { throw new Error('unused'); } }, agentPluginState: async () => null,
                    discoverAgentPlugins: () => ({ catalog: Promise.resolve({ ok: true, value: [addon] }),
                        state: async () => ({ metadata: { providerPlugin: 'observability-opentelemetry', provides: ['observability'] } }) as never }) },
                integrations: {
                    list: async () => ({ ok: true, value: { cursor: null, items: [{ connectionId: 'opentelemetry', status: 'saved' }] } }) as never,
                    access: async () => ({ ok: true, value: { accessToken: JSON.stringify({ endpoint: destination.url, auth: 'none' }) } }) as never,
                },
            }) });
        try {
            await services.refresh();
            expect(services.exporting()).toBe(true);
            const error = new TypeError('opaque fixture credential 174');
            error.stack = 'TypeError: separate fixture stack 283';
            services.port.trackDbQuery({ system: 'sqlite' }).end({ operation: 'SELECT', error });
        } finally { await services.dispose(); }
        const exported = destination.bodies.join('');
        expect(exported).toContain('TypeError');
        for (const field of ['exception.message', 'exception.stacktrace', 'opaque fixture credential 174', 'separate fixture stack 283'])
            expect.soft(exported).not.toContain(field);
    } finally { await destination.close(); }
});

it('sends nothing to Sentry, Langfuse, PostHog or an OpenTelemetry collector until the owner saves a key, then stops when disconnected', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'om-services-')); const studioRoot = join(directory, 'studio'); const stateRoot = join(directory, 'state');
    await mkdir(studioRoot); await writeFile(join(studioRoot, 'index.html'), '<head><title>fixture</title></head>');
    const [sentry, langfuse, posthog, otel] = await Promise.all([collector(), collector(), collector(), collector()]);
    let failing = false;
    const upstream: ModelUpstream = { deadline({ timeoutMs }) { const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), timeoutMs); return { signal: controller.signal, dispose: () => clearTimeout(timer) }; },
        async send() { return failing ? new Response('private vendor words', { status: 500 }) : reply({ text: 'private-reply-words' }); } };
    const io = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../..', import.meta.url)), studioRoot, ready() {} });
    const loadModule = vi.fn(io.agentPlugins!.loadModule);
    const loaded = vi.fn(io.loadPluginModule);
    const logs: string[] = [];
    const spies = (['log', 'info', 'warn', 'error'] as const).map(level => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logs.push(args.map(String).join(' ')); }));
    const boot = await bootServer({ env: { OM_STATE_ROOT: stateRoot }, clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe() {} },
        io: { ...io, loadPluginModule: loaded, agentPlugins: { ...io.agentPlugins!, loadModule }, modelLookup: async () => [{ id: 'claude-sonnet-5-5', label: 'Fixture', efforts: [] }],
            modelUpstream: upstream } });
    try {
        if (!boot.ok) throw new Error(boot.error.message);
        const origin = new URL(boot.value.studioUrl).origin;
        const owner = await readLocalOwner({ fs: io.fs, stateRoot });
        if (!owner.ok) throw new Error(owner.error.message);
        const headers = { authorization: 'Bearer ' + owner.value.token, 'content-type': 'application/json' };
        const get = async ({ path }: { path: string }) => (await fetch(origin + path, { headers })).json();
        async function post({ path, body }: { path: string; body: unknown }) {
            const response = await fetch(origin + path, { method: 'POST', headers, body: JSON.stringify(body) });
            const json = await response.json();
            expect(response.status, JSON.stringify(json)).toBe(200);
            return json;
        }
        async function turn() {
            const receipt = await post({ path: '/api/runs', body: { prompt: 'private-prompt-words' } });
            await vi.waitFor(async () => expect((await get({ path: '/api/runs/' + receipt.value.runId + '/events?after=0' })).value.status).not.toBe('running'), { timeout: 10_000 });
        }
        await post({ path: '/api/addons/v1/integrations/token', body: { pluginId: 'anthropic', connectionId: 'fixture-key', plaintext: 'sealed-fixture-key' } });
        await post({ path: '/api/assistant/settings', body: { mode: 'model', model: 'claude-sonnet-5-5', connectionId: 'fixture-key' } });
        await turn();
        failing = true; await turn(); failing = false;
        const providerLoads = () => loaded.mock.calls.filter(([{ moduleUrl }]) => /observability-sentry|ai-trace-langfuse|analytics-posthog|observability-opentelemetry/.test(moduleUrl));
        expect(providerLoads()).toEqual([]);
        expect([sentry.bodies, langfuse.bodies, posthog.bodies, otel.bodies]).toEqual([[], [], [], []]);

        const listed = (await get({ path: '/api/addons/v1/packages?kind=agent-plugin&limit=100' })).value.items as { id: string; provides?: string[] }[];
        expect(Object.fromEntries(listed.filter(item => item.provides).map(item => [item.id, item.provides]))).toEqual({
            langfuse: ['ai-tracing'], opentelemetry: ['observability', 'tracing'], posthog: ['product-analytics'], sentry: ['error-tracking', 'observability'],
            anthropic: ['model'], google: ['model'], openai: ['model'] });
        // The Sentry SDK prints a DSN it cannot read, key and all, so it is refused before it is saved.
        const mistyped = await fetch(origin + '/api/addons/v1/integrations/token', { method: 'POST', headers, body: JSON.stringify({ pluginId: 'sentry', connectionId: 'sentry',
            plaintext: JSON.stringify({ dsn: 'http://mis-typed-key@127.0.0.1:' + sentry.port + '/1' }) }) });
        expect(mistyped.status).toBe(400);
        // The provider would refuse these only after they were saved, silently; a token also never goes to another computer unencrypted.
        const unusable = [{ endpoint: otel.url, token: 'private-otel-token' }, { endpoint: otel.url, auth: 'bearer' },
            { endpoint: otel.url, auth: 'basic', token: 'private-otel-token' }, { endpoint: 'http://collector.example', auth: 'bearer', token: 'private-otel-token' }];
        for (const values of unusable) {
            const refused = await fetch(origin + '/api/addons/v1/integrations/token', { method: 'POST', headers,
                body: JSON.stringify({ pluginId: 'opentelemetry', connectionId: 'opentelemetry', plaintext: JSON.stringify(values) }) });
            expect(refused.status, JSON.stringify(values)).toBe(400);
        }
        const keys = {
            sentry: { dsn: 'http://privatesentrykey@127.0.0.1:' + sentry.port + '/1' },
            langfuse: { publicKey: 'pk-fixture', secretKey: 'private-langfuse-key', baseUrl: langfuse.url },
            posthog: { apiKey: 'phc_private_posthog_key', host: posthog.url },
            opentelemetry: { endpoint: otel.url, auth: 'bearer', token: 'private-otel-token' },
        };
        for (const [pluginId, values] of Object.entries(keys))
            await post({ path: '/api/addons/v1/integrations/token', body: { pluginId, connectionId: pluginId, plaintext: JSON.stringify(values), replace: true } });
        await vi.waitFor(() => expect(new Set(providerLoads().map(([call]) => call.moduleUrl)).size).toBe(4), { timeout: 10_000 });
        // A provider listens some time after its module is asked for, and hears nothing from before that,
        // so each attempt runs a fresh pair of turns.
        await vi.waitFor(async () => {
            await turn();
            failing = true; await turn(); failing = false;
            expect(sentry.bodies.join('')).toContain('"exception"');
            expect(langfuse.bodies.join('')).toContain('trace-create');
            expect(posthog.bodies.join('')).toContain('assistant_run_finished');
            expect(otel.bodies.join('')).toContain('resourceSpans');
        }, { timeout: 30_000, interval: 250 });
        expect(new Set(otel.authorizations)).toEqual(new Set(['Bearer private-otel-token']));
        expect(otel.bodies.join('')).toContain('open-marketing');
        const sent = [sentry, langfuse, posthog, otel].map(item => item.bodies.join('')).join('');
        for (const private_ of ['private-prompt-words', 'private-reply-words', 'private vendor words', 'sealed-fixture-key', 'private-langfuse-key', 'private-otel-token'])
            expect(sent).not.toContain(private_);

        const views = JSON.stringify([await get({ path: '/api/addons/v1/integrations?limit=100' }),
            ...await Promise.all(Object.keys(keys).map(pluginId => get({ path: '/api/addons/v1/integrations/oauth/status?pluginId=' + pluginId })))]);
        for (const secret of ['privatesentrykey', 'private-langfuse-key', 'phc_private_posthog_key', 'private-otel-token']) {
            expect(views).not.toContain(secret);
            expect(logs.join('\n')).not.toContain(secret);
        }
        expect(logs.join('\n')).not.toContain('mis-typed-key');

        // Only a signed-in Studio window may answer a card.
        const signedIn = await fetch(boot.value.studioUrl, { redirect: 'manual' });
        const session = { origin, cookie: signedIn.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
        for (const connectionId of Object.keys(keys)) {
            const asked = await post({ path: '/api/addons/v1/integrations/disconnect', body: { connectionId } });
            const { value: card } = await get({ path: '/api/safety/approvals/' + asked.value.cardId });
            const { cardId, operationId, argumentsDigest } = card;
            expect((await fetch(origin + '/api/safety/approvals/' + cardId + '/answer', { method: 'POST', headers: session,
                body: JSON.stringify({ cardId, operationId, argumentsDigest, choice: 'allow' }) })).status).toBe(200);
        }
        await new Promise(resolve => setTimeout(resolve, 500));
        const counts = () => [sentry.bodies.length, langfuse.bodies.length, otel.bodies.length];
        const before = counts();
        await turn();
        failing = true; await turn();
        await boot.value.stop({});
        expect(counts()).toEqual(before);
    } finally {
        if (boot.ok) await boot.value.stop({});
        spies.forEach(spy => spy.mockRestore());
        await Promise.all([sentry.close(), langfuse.close(), posthog.close(), otel.close()]);
        await removeStateRoot({ path: directory });
    }
}, 120_000);
