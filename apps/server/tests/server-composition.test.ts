import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { assistantContextSchema, callContextSchema, modelProviderSchema, runGrantMetadataSchema } from '@open-marketing/contracts';
import { bindModelCredentials, bootOwnerSettings, bootServer, desktopPid, ownerContext, parseBootEnvironment,
    type ServerBootIo } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { removeStateRoot } from './state-root.js';

const env = { OM_STATE_ROOT: '/fixture/state' };

it('normalizes a public HTTPS origin and preserves the configured recipient', () => {
    expect(parseBootEnvironment({ env: { ...env, OM_PUBLIC_ORIGIN: 'https://Public.Example.test:443/', OM_OWNER_EMAIL: 'Owner@example.test' } }))
        .toStrictEqual({ ok: true, value: { stateRoot: '/fixture/state', mode: 'local-sandbox', host: '127.0.0.1',
            port: 0, timezone: 'UTC', ownerEmail: 'Owner@example.test', publicOrigin: 'https://public.example.test',
            appDb: '/fixture/state/om.sqlite', trace: undefined } });
});

it.each([
    'http://example.test', 'https://example.test/path', 'https://owner:password@example.test',
    'https://example.test/?query=1', 'https://example.test/#fragment',
])('rejects a non-origin OM_PUBLIC_ORIGIN value %s with a fixed error', value => {
    expect(parseBootEnvironment({ env: { ...env, OM_PUBLIC_ORIGIN: value } })).toStrictEqual({
        ok: false, error: { code: 'invalid_input', message: 'Invalid OM_PUBLIC_ORIGIN', retryable: false },
    });
});

const context = callContextSchema.parse({ scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'existing-correlation', traceId: 'existing-trace' });

it('keeps valid caller trace IDs without changing owner identity or minting IDs', () => {
    const next = vi.fn(() => 'unused');
    const headers = { 'x-correlation-id': 'caller.Correlation-1', 'x-trace-id': 'caller:Trace_2' };
    expect(ownerContext({ request: { method: 'GET', path: '/api/status', headers }, context, ids: { next } }))
        .toStrictEqual({ ...context, correlationId: 'caller.Correlation-1', traceId: 'caller:Trace_2' });
    expect(next.mock.calls).toStrictEqual([]);
});

it('replaces each invalid or missing trace ID independently in correlation-then-trace order', () => {
    const next = vi.fn().mockReturnValueOnce('minted-correlation').mockReturnValueOnce('minted-trace').mockReturnValueOnce('replacement');
    const request = { method: 'GET', path: '/api/status' } as const;
    expect(ownerContext({ request: { ...request, headers: { 'x-correlation-id': 'invalid id' } }, context, ids: { next } }))
        .toStrictEqual({ ...context, correlationId: 'minted-correlation', traceId: 'minted-trace' });
    expect(ownerContext({ request: { ...request, headers: { 'x-correlation-id': 'valid', 'x-trace-id': 'x'.repeat(257) } }, context, ids: { next } }))
        .toStrictEqual({ ...context, correlationId: 'valid', traceId: 'replacement' });
    expect(next.mock.calls).toStrictEqual([[{}], [{}], [{}]]);
});

it.each([
    { value: '42', pid: 42 }, { value: undefined, pid: null }, { value: '', pid: null },
    { value: '0', pid: null }, { value: '-2', pid: null }, { value: '3.5', pid: null }, { value: 'Infinity', pid: null },
])('projects desktop PID $value as $pid', ({ value, pid }) => {
    expect(desktopPid({ env: { OM_DESKTOP_PID: value } })).toBe(pid);
});

const grant = runGrantMetadataSchema.parse({ scope: context.scope, grantId: 'grant', agentInstanceId: 'agent',
    conversationId: 'chat', runId: 'run', capabilities: ['model'], expiresAt: 10000, revoked: false, protocolVersion: 1, authenticationEpoch: 1000 });
const addons = { async list() { throw new Error('Unexpected plugin catalog read'); } };
const frozen = { mode: 'model', provider: 'fixture-models', connectionId: 'connection', model: 'fixture-chat' } as const;

it.each([
    { label: 'sandbox selection', settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, message: 'Model configuration unavailable' },
    { label: 'missing connection', settings: { ...frozen, connectionId: null }, message: 'Run credential was not frozen' },
    { label: 'missing provider', settings: { ...frozen, provider: undefined }, message: 'Run credential was not frozen' },
])('refuses to resolve model credentials for $label before reading plugin state or secrets', async ({ settings, message }) => {
    const stored = assistantContextSchema.parse({ settings, messages: [] });
    const access = vi.fn(async () => { throw new Error('Unexpected secret read'); });
    const agentPluginState = vi.fn(async () => { throw new Error('Unexpected plugin state read'); });
    const persistence = { async context() { return { ok: true as const, value: stored }; } };
    const credentials = bindModelCredentials({ persistence, integrations: { access }, addons: { addons, agentPluginState } });
    expect(await credentials.resolveProviderKey({ grant, signal: new AbortController().signal })).toStrictEqual({ ok: false, error: { code: 'forbidden', message, retryable: false } });
    expect(agentPluginState.mock.calls).toStrictEqual([]);
    expect(access.mock.calls).toStrictEqual([]);
});

it('resolves the frozen provider key with a grant-scoped service context and signal', async () => {
    const declaration = modelProviderSchema.parse({ protocol: 'openai', endpoint: 'https://models.example.test', label: 'Fixture',
        models: [{ id: 'fixture-chat', label: 'Fixture Chat', efforts: [] }] });
    const stored = assistantContextSchema.parse({ settings: frozen, messages: [] });
    const requireReconnect = vi.fn(async () => ({ ok: true as const, value: undefined }));
    const access = vi.fn(async () => ({ ok: true as const, value: { accessToken: 'fixture-key', requireReconnect } }));
    const agentPluginState = vi.fn(async () => ({ enabled: true, admitted: true, bundled: false, revision: 'a'.repeat(64),
        metadata: { modelProvider: declaration } }));
    const persistence = { async context() { return { ok: true as const, value: stored }; } };
    const credentials = bindModelCredentials({ persistence, integrations: { access }, addons: { addons, agentPluginState } });
    const signal = new AbortController().signal;
    const serviceContext = { scope: grant.scope, principal: { kind: 'service', serviceId: 'om-model-broker' },
        runId: 'run', correlationId: 'grant', traceId: 'grant' };
    expect(await credentials.resolveProviderKey({ grant, signal })).toStrictEqual({
        ok: true, value: { apiKey: 'fixture-key', settings: frozen, declaration, requireReconnect },
    });
    expect(agentPluginState.mock.calls).toStrictEqual([[{ context: serviceContext, pluginId: 'fixture-models' }]]);
    expect(access.mock.calls).toStrictEqual([[{ context: serviceContext, pluginId: 'fixture-models', connectionId: 'connection' }, { signal }]]);
    expect(requireReconnect.mock.calls).toStrictEqual([]);
});

it('returns the persistence failure without reading plugin state or secrets', async () => {
    const failure = { ok: false as const, error: { code: 'unavailable' as const, message: 'Run context unavailable', retryable: false } };
    const contextRead = vi.fn(async () => failure);
    const access = vi.fn(async () => { throw new Error('Unexpected secret read'); });
    const agentPluginState = vi.fn(async () => { throw new Error('Unexpected plugin state read'); });
    const credentials = bindModelCredentials({ persistence: { context: contextRead }, integrations: { access }, addons: { addons, agentPluginState } });
    expect(await credentials.resolveProviderKey({ grant, signal: new AbortController().signal })).toStrictEqual(failure);
    expect(contextRead.mock.calls).toStrictEqual([[{ grant }]]);
    expect(agentPluginState.mock.calls).toStrictEqual([]);
    expect(access.mock.calls).toStrictEqual([]);
});

it('leaves provider settings and alert delivery unbound without add-ons', () => {
    const transaction = vi.fn(async () => { throw new Error('Unexpected settings read'); });
    expect(bootOwnerSettings({ addons: undefined, unit: { transaction }, timezone: 'UTC' }))
        .toStrictEqual({ providerSettings: undefined, alertEmail: undefined });
    expect(transaction.mock.calls).toStrictEqual([]);
});

const html = '<!doctype html><HEAD data-fixture="yes"><title>Studio</title></HEAD>';
const configuredHtml = '<!doctype html><HEAD data-fixture="yes"><meta name="om-server-url" content="/"><title>Studio</title></HEAD>';

function bootIo(required: { studioRoot: string }) {
    const nativeIo = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)), studioRoot: required.studioRoot, ready() {} });
    const ids = { next: randomUUID };
    let disappearAfter: number | undefined;
    const fetchAgent = vi.fn<typeof fetch>(async () => Response.json({ ok: true,
        value: { protocolVersion: 1, ready: true, runtime: 'available' } }));
    const io: ServerBootIo = { ...nativeIo, addonEffects: undefined, mediaSharePlugins: undefined, oauth: undefined,
        openSqlite: () => new Database(':memory:'),
        createNodeListener(input) {
            const listener = nativeIo.createNodeListener(input);
            return { ...listener, origin() {
                if (disappearAfter === undefined) return listener.origin();
                return disappearAfter-- > 0 ? listener.origin() : null;
            } };
        },
        agentEffects: {
            runtime: { ids, env: {}, deadline: { create: () => ({ signal: new AbortController().signal, dispose() {} }) },
                fetch: fetchAgent },
            async launch() { return { ok: true, value: { origin: 'http://127.0.0.1:31000', pid: 42,
                async stop() { return { ok: true, value: undefined }; } } }; },
        },
        async studioAsset({ request }) {
            return { status: 200, contentType: 'text/html; charset=utf-8',
                body: request.path === '/buffer.html' ? Buffer.from(html) : html };
        },
    };
    return { io, ids, fetchAgent, dropOriginAfterTransportCheck() { disappearAfter = 1; } };
}

it('injects same-origin Studio configuration for buffer and string assets and rejects dispatch after the listener loses its origin', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-server-composition-'));
    const stateRoot = join(directory, 'state');
    const fixture = bootIo({ studioRoot: directory });
    try {
        await fs.writeFile(join(directory, 'index.html'), html);
        const result = await bootServer({ env: { OM_STATE_ROOT: stateRoot }, io: fixture.io, ids: fixture.ids,
            clock: { now: () => 1000 }, observer: { observe() {} } });
        if (!result.ok) throw new Error(result.error.message);
        try {
            expect(fixture.fetchAgent.mock.calls.map(([url]) => String(url)))
                .toStrictEqual(['http://127.0.0.1:31000/internal/v1/health']);
            const origin = new URL(result.value.studioUrl).origin;
            const owner = await readLocalOwner({ fs, stateRoot });
            if (!owner.ok) throw new Error(owner.error.message);
            const headers = { authorization: 'Bearer ' + owner.value.token };
            for (const path of ['/buffer.html', '/string.html']) {
                const asset = await fetch(origin + path, { headers });
                expect(asset.status).toBe(200);
                expect(await asset.text()).toBe(configuredHtml);
            }
            fixture.dropOriginAfterTransportCheck();
            const incidentId = 'listener-shutdown-trace';
            const stopping = await fetch(origin + '/health', { headers: { 'x-trace-id': incidentId } });
            expect(stopping.status).toBe(503);
            expect(stopping.headers.get('x-incident-id')).toBe(incidentId);
            expect(await stopping.json()).toStrictEqual({
                ok: false, error: { code: 'unavailable', message: 'Server is stopping', retryable: false, incidentId },
            });
        } finally {
            await result.value.stop({});
        }
    } finally {
        await removeStateRoot({ path: directory });
    }
});

it('uses a host-owned deadline when a packaged sharing module runs outside the workspace', async () => {
    const caller = new AbortController();
    const signals: (AbortSignal | null | undefined)[] = [];
    await withPackagedSharing({ plugin: 'dropbox', async fetch(_url, init) {
        signals.push(init?.signal);
        return Response.json({ url: 'https://www.dropbox.com/s/fixture', link_permissions: { effective_audience: { '.tag': 'public' },
            link_access_level: { '.tag': 'viewer' }, require_password: false } });
    } }, { async run({ provider }) {
        const link = await provider.publish({ remoteRef: 'id:fixture', accessToken: 'fixture', trace: {}, signal: caller.signal });
        expect(link).toEqual({ url: 'https://www.dropbox.com/s/fixture' });
        caller.abort();
        expect(signals.map(signal => signal?.aborted)).toEqual([false]);
    } });
});

it('revokes only the public Drive permission and releases the completed request signal', async () => {
    const caller = new AbortController();
    const calls: { url: string; method: string | undefined }[] = [];
    const signals: (AbortSignal | null | undefined)[] = [];
    const responses = [
        Response.json({ permissions: [{ id: 'public', type: 'anyone' }, { id: 'owner', type: 'user' }] }),
        new Response(null, { status: 204 }),
    ];
    await withPackagedSharing({ plugin: 'google-workspace', async fetch(url, init) {
        calls.push({ url: String(url), method: init?.method });
        signals.push(init?.signal);
        return responses[calls.length - 1]!;
    } }, { async run({ provider }) {
        await provider.revoke({ remoteRef: 'file123', accessToken: 'fixture', trace: {}, signal: caller.signal });
        expect(calls).toEqual([
            { url: 'https://www.googleapis.com/drive/v3/files/file123/permissions?fields=permissions(id,type),nextPageToken', method: undefined },
            { url: 'https://www.googleapis.com/drive/v3/files/file123/permissions/public', method: 'DELETE' },
        ]);
        caller.abort();
        expect(signals.map(signal => signal?.aborted)).toEqual([false, false]);
    } });
});

type PackagedShareProvider = Awaited<ReturnType<NonNullable<ServerBootIo['mediaSharePlugins']>>>['providers'][number];

async function withPackagedSharing({ plugin, fetch }: { plugin: string; fetch: typeof globalThis.fetch },
    { run }: { run(input: { provider: PackagedShareProvider }): Promise<void> }) {
    const projectRoot = await fs.mkdtemp(join(tmpdir(), 'om-sharing-'));
    try {
        const packagePath = `content/agent-plugins/${plugin}/io.github.ainsep.openmarketing`;
        const directory = join(projectRoot, packagePath);
        await fs.mkdir(directory, { recursive: true });
        for (const file of ['media-share.mjs', 'oauth-client-env.json']) {
            await fs.copyFile(new URL(`../../../${packagePath}/${file}`, import.meta.url), join(directory, file));
        }
        const io = createNodeBootIo({ projectRoot, studioRoot: projectRoot, ready() {} }, { mediaShareFetch: fetch });
        const { providers } = await io.mediaSharePlugins!({ env: {} });
        expect(providers.map(provider => provider.id)).toEqual([plugin]);
        await run({ provider: providers[0]! });
    } finally { await fs.rm(projectRoot, { recursive: true, force: true }); }
}


it('serves Studio for deep links and keeps API misses out of the SPA', async () => {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-studio-routes-'));
    const stateRoot = join(directory, 'state');
    const fixture = bootIo({ studioRoot: directory });
    const { studioAsset: _unused, ...io } = fixture.io;
    try {
        await fs.writeFile(join(directory, 'index.html'), html);
        const result = await bootServer({ env: { OM_STATE_ROOT: stateRoot }, io, ids: fixture.ids,
            clock: { now: () => 1000 }, observer: { observe() {} } });
        if (!result.ok) throw new Error(result.error.message);
        try {
            const origin = new URL(result.value.studioUrl).origin;
            const owner = await readLocalOwner({ fs, stateRoot });
            if (!owner.ok) throw new Error(owner.error.message);
            const headers = { authorization: 'Bearer ' + owner.value.token };
            for (const path of ['/chat', '/audience?tab=contacts', '/unknown/deep-path', '/unknown/route.v2', '/unknown/route.html']) {
                const response = await fetch(origin + path, { headers: { ...headers, accept: 'text/html' } });
                expect(response.status).toBe(200);
                expect(await response.text()).toBe(configuredHtml);
            }
            for (const path of ['/api/unknown', '/api', '/assets/missing.js']) {
                const response = await fetch(origin + path, { headers });
                expect(response.status, path).toBeGreaterThanOrEqual(400);
                expect(response.headers.get('content-type')).not.toContain('text/html');
            }
        } finally { await result.value.stop({}); }
    } finally { await removeStateRoot({ path: directory }); }
});
