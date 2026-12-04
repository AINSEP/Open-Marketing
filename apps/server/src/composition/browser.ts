import type { ToolCall } from '@open-marketing/contracts';
import type { OmTools } from '../om-tools.js';
/** Browser driver composition: om_owner_settings adapters, backend loading, audit/media adapters and owner routes.
 * Construction is inert: no backend is loaded and no child process starts until a browser tool or route runs. */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { defaultFederationMessages } from '@jini-ai/mcp/federation';
import type { McpStdioChannel } from '@jini-ai/mcp/federation';
import { spawnMcpStdioChannel, stdioLaunchResolverFromEnv } from '@jini-ai/mcp/federation/stdio';
import { browserCapabilitiesSchema, browserTabIdSchema, idSchema, parseBoundary } from '@open-marketing/contracts';
import type { BrowserCapabilities, BrowserDriver, BrowserDriverDescriptor, CallContext, CallOptions, IdPort, Outcome, SqlSession } from '@open-marketing/contracts';
import { browserSettingsSchema, createBrowserService, defaultBrowserSettings } from '@open-marketing/browser';
import type { BrowserAuditPort, BrowserBackendsPort, BrowserFilesPort, BrowserSettings, BrowserSettingsPort } from '@open-marketing/browser';
import type { AuditService } from '@open-marketing/audit';
import type { MediaLibrary } from '@open-marketing/media-library';
import { digestArguments } from '@open-marketing/safety';
import type { BrowserToolBinding } from '../browser-tools.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { BrowserDriverModule } from './agent-plugin-backends.js';
import { createDesktopBridge } from './desktop-bridge.js';
import type { CdpRelayOpener, DesktopChannel } from './desktop-bridge.js';
import { localFailure } from './local-auth.js';

type Db = Pick<SqlSession, 'query'>;
type Loader = (required: { context: CallContext; pluginId: string }) => Promise<Outcome<BrowserDriverModule>>;
type ChannelOpener = (required: { command: string; args: readonly string[] }) => Promise<McpStdioChannel>;
type BackendValues = Record<string, string>;
type Lister = (required: { context: CallContext }) => Promise<Outcome<{ items: { pluginId: string; label: string }[] }>>;
const settingsKey = 'browser';
const valuesKey = (required: { pluginId: string }) => 'browser.backend:' + required.pluginId;
const pickBrowser = 'Pick a browser in Settings → Browser';

function ok<T>(required: { value: T }): Outcome<T> { return { ok: true, value: required.value }; }
function invalid<T>(required: { message: string }): Outcome<T> { return localFailure({ code: 'invalid_input', message: required.message }); }

async function readSetting(required: { db: Db; context: CallContext; key: string }): Promise<Outcome<unknown>> {
    try {
        const result = await required.db.query({ text: 'SELECT value_json FROM om_owner_settings WHERE owner_id=$1 AND workspace_id=$2 AND key=$3',
            values: [required.context.scope.ownerId, required.context.scope.workspaceId, required.key] });
        const raw = result.rows[0]?.value_json;
        return ok({ value: typeof raw === 'string' ? JSON.parse(raw) as unknown : undefined });
    } catch { return localFailure({ message: 'Browser settings unavailable' }); }
}
async function writeSetting(required: { db: Db; context: CallContext; key: string; value: unknown }): Promise<Outcome<void>> {
    try {
        await required.db.query({ text: `INSERT INTO om_owner_settings(owner_id,workspace_id,key,value_json) VALUES ($1,$2,$3,$4)
            ON CONFLICT(owner_id,workspace_id,key) DO UPDATE SET value_json=excluded.value_json`,
            values: [required.context.scope.ownerId, required.context.scope.workspaceId, required.key, JSON.stringify(required.value)] });
        return ok({ value: undefined });
    } catch { return localFailure({ message: 'Browser settings unavailable' }); }
}

/** The single `browser` owner setting; a stored value that no longer parses fails closed (it may hold the Stop-all latch).
 * @example createOwnerBrowserSettings({ db }).get({ context }) */
export function createOwnerBrowserSettings(required: { db: Db }): BrowserSettingsPort {
    return {
        async get(input) {
            const stored = await readSetting({ db: required.db, context: input.context, key: settingsKey });
            if (!stored.ok || stored.value === undefined) return stored.ok ? ok({ value: structuredClone(defaultBrowserSettings) }) : stored;
            return parseBoundary({ schema: browserSettingsSchema, input: stored.value });
        },
        async set(input) {
            const parsed = parseBoundary({ schema: browserSettingsSchema, input: input.value });
            return parsed.ok ? writeSetting({ db: required.db, context: input.context, key: settingsKey, value: parsed.value }) : parsed;
        },
    };
}

/** Owner-entered backend options checked against the plugin's declared fields; empty strings fall back to defaults. */
export function backendValues(required: { descriptor: BrowserDriverDescriptor; input: unknown }): Outcome<BackendValues> {
    const raw = z.record(z.string(), z.string().max(1024)).safeParse(required.input ?? {});
    if (!raw.success) return invalid({ message: 'browser.settings: values must be text' });
    const values: BackendValues = {};
    for (const field of required.descriptor.settings.fields) {
        const value = raw.data[field.name] || field.default;
        if (value === undefined && field.required) return invalid({ message: 'browser.settings: ' + field.label + ' is required' });
        if (value !== undefined && field.values && !field.values.includes(value)) return invalid({ message: 'browser.settings: ' + field.label + ' must be one of ' + field.values.join(', ') });
        if (value !== undefined) values[field.name] = value;
    }
    return ok({ value: values });
}

/** Jini stdio channel for backends that declare hostPorts ["openChannel"]. The resolver is identity unless the desktop
 * sets OM_MCP_TOOLCHAIN_DIR and OM_MCP_NPM_ROOT (then "node" runs on the bundled runtime). Never an MCP federation entry. */
export function createStdioChannelOpener(required: { env: Readonly<Record<string, string | undefined>> }): ChannelOpener {
    return async input => {
        const resolver = stdioLaunchResolverFromEnv({ env: { ...required.env }, toolchainDirEnvVar: 'OM_MCP_TOOLCHAIN_DIR', npmRootEnvVar: 'OM_MCP_NPM_ROOT', messages: defaultFederationMessages });
        return spawnMcpStdioChannel({ ...resolver.resolve({ spec: { command: input.command, args: input.args, env: {} } }), messages: defaultFederationMessages });
    };
}

function isDriver(required: { value: unknown }): required is { value: BrowserDriver } {
    const value = required.value as Record<string, unknown> | null;
    return typeof value === 'object' && value !== null && ['capabilities', 'tabs', 'look', 'act', 'handoff', 'stop', 'dispose'].every(name => typeof value[name] === 'function');
}

/** One driver per scope+backend, rebuilt when the plugin bytes or owner values change; the old driver is disposed. */
function createBackends(required: { load: Loader; db: Db; openChannel: ChannelOpener; openCdpRelay: CdpRelayOpener; stateRoot: string }) {
    const drivers = new Map<string, { key: string; driver: BrowserDriver }>();
    async function build(input: { context: CallContext; backendId: string; slot: string }): Promise<Outcome<{ key: string; create: () => unknown }>> {
        const loaded = await required.load({ context: input.context, pluginId: input.backendId });
        if (!loaded.ok) return loaded;
        const stored = await readSetting({ db: required.db, context: input.context, key: valuesKey({ pluginId: input.backendId }) });
        if (!stored.ok) return stored;
        const values = backendValues({ descriptor: loaded.value.descriptor, input: stored.value });
        if (!values.ok) return localFailure({ code: 'unavailable', message: 'browser.no_backend: finish the browser settings in Settings → Browser' });
        const scope = createHash('sha256').update(input.slot).digest('hex');
        const profileRoot = join(required.stateRoot, 'browser-profiles', scope);
        const key = createHash('sha256').update(JSON.stringify([loaded.value.revision, values.value])).digest('hex');
        return ok({ value: { key, create: () => loaded.value.create({ openChannel: required.openChannel, openCdpRelay: required.openCdpRelay,
            settings: values.value, profileRoot, stateRoot: required.stateRoot }, { clientInfo: { name: 'open-marketing', version: '1' } }) } });
    }
    async function resolve(input: { context: CallContext; backendId: string }): Promise<Outcome<BrowserDriver>> {
        const slot = JSON.stringify([input.context.scope.ownerId, input.context.scope.workspaceId, input.backendId]);
        const built = await build({ ...input, slot }).catch(() => localFailure<never>({ code: 'unavailable', message: 'Browser backend unavailable' }));
        if (!built.ok) return built;
        const current = drivers.get(slot);
        if (current?.key === built.value.key) return ok({ value: current.driver });
        const created = { value: (() => { try { return built.value.create(); } catch { return null; } })() };
        if (!isDriver(created)) return localFailure({ code: 'not_implemented', message: 'Browser backend module unavailable' });
        drivers.set(slot, { key: built.value.key, driver: created.value });
        await current?.driver.dispose({}).catch(() => undefined);
        return ok({ value: created.value });
    }
    async function dispose(): Promise<void> {
        const all = [...drivers.values()];
        drivers.clear();
        await Promise.all(all.map(entry => entry.driver.dispose({}).catch(() => undefined)));
    }
    const port: BrowserBackendsPort = { resolve: input => resolve(input) };
    return { port, dispose };
}

function auditPort(required: { audit: Pick<AuditService, 'record'> }): BrowserAuditPort {
    return { async record(input, options) {
        const recorded = await required.audit.record({ context: input.context, entry: { operationId: input.operationId, kind: input.phase,
            argumentsDigest: input.digest, references: [...input.references] } }, options);
        return recorded.ok ? ok({ value: undefined }) : recorded;
    } };
}

/** Screenshots go to the media library; uploads copy a still image into a private per-call folder (the library has no path API). */
function filesPort(required: { media: Pick<MediaLibrary, 'uploadImage' | 'readImage'>; ids: IdPort; uploadRoot: string }): BrowserFilesPort {
    return {
        async save(input, options) {
            const name = input.name + (input.mime === 'image/png' ? '.png' : '.jpg');
            const asset = await required.media.uploadImage({ context: input.context, bytes: input.bytes, filename: name, contentTypes: [input.mime] }, options);
            return asset.ok ? ok({ value: { mediaId: String(asset.value.record.id) } }) : asset;
        },
        async localPath(input, options) {
            const image = await required.media.readImage({ context: input.context, assetId: input.mediaId, maxBytes: 20 * 1024 * 1024 }, options);
            if (!image.ok) return image;
            const name = (image.value.asset.record.originalFilename ?? 'upload').replace(/[^A-Za-z0-9._-]/g, '_').replace(/^\.+/, '').slice(0, 120) || 'upload';
            const folder = join(required.uploadRoot, required.ids.next({}));
            try {
                await mkdir(folder, { recursive: true, mode: 0o700 });
                await writeFile(join(folder, name), image.value.bytes, { mode: 0o600 });
                return ok({ value: join(folder, name) });
            } catch { return localFailure({ message: 'Browser upload file unavailable' }); }
        },
    };
}

function digest(required: { value: unknown }): string {
    const result = digestArguments({ arguments: required.value });
    return result.ok ? result.value : createHash('sha256').update(JSON.stringify(required.value) ?? 'null').digest('hex');
}

const siteBodySchema = z.strictObject({ url: z.string().min(1).max(2048), mode: z.enum(['read', 'block', 'allow']) });
const backendBodySchema = z.strictObject({ backendPluginId: idSchema.nullable(), values: z.record(z.string(), z.string().max(1024)).optional() });
const handoffBodySchema = z.strictObject({ tabId: browserTabIdSchema, op: z.enum(['take_over', 'resume']) });
const statusByCode: Record<string, number> = { invalid_input: 400, forbidden: 403, conflict: 409, limit_exceeded: 400, cancelled: 409 };
function reply(required: { outcome: Outcome<unknown> }): HttpResponse {
    return { status: required.outcome.ok ? 200 : statusByCode[required.outcome.error.code] ?? 503, body: required.outcome };
}
async function body<T>(required: { request: HttpRequest; schema: z.ZodType<T> }): Promise<Outcome<T>> {
    const raw = required.request.readBody ? await required.request.readBody({}) : ok({ value: required.request.body });
    return raw.ok ? parseBoundary({ schema: required.schema, input: raw.value }) : raw;
}

/** Wire the browser service. `plugins` is the agent-plugin backend loader (absent when plugins are not bound: every call then asks to pick a browser).
 * @example const browser = bindBrowser({ db, audit, media, ids, stateRoot, env, plugins }); services.browser = browser.tools; */
export function bindBrowser(required: { db: SqlSession; audit: Pick<AuditService, 'record'>; media: Pick<MediaLibrary, 'uploadImage' | 'readImage'>; ids: IdPort;
    stateRoot: string; env: Readonly<Record<string, string | undefined>>; plugins?: { browserDriver: Loader; browserDrivers?: Lister }; desktop?: DesktopChannel }) {
    const plugins = required.plugins;
    const load: Loader = plugins ? input => plugins.browserDriver(input) : async () => localFailure({ code: 'unavailable', message: 'browser.no_backend: ' + pickBrowser });
    const settings = createOwnerBrowserSettings({ db: required.db });
    // The in-app browser relay exists only when the desktop app spawned this server with an IPC channel.
    const desktop = createDesktopBridge({ channel: required.desktop, artifactsDir: join(required.stateRoot, 'browser-artifacts') });
    const backends = createBackends({ load, db: required.db, stateRoot: required.stateRoot,
        openChannel: createStdioChannelOpener({ env: required.env }), openCdpRelay: desktop.open });
    const service = createBrowserService({ backends: backends.port, settings, audit: auditPort(required), digest,
        files: filesPort({ media: required.media, ids: required.ids, uploadRoot: join(required.stateRoot, 'browser-uploads') }) });

    async function capabilities(input: { context: CallContext }): Promise<Outcome<BrowserCapabilities>> {
        const current = await settings.get(input);
        if (!current.ok || !current.value.backendPluginId) return localFailure({ code: 'unavailable', message: pickBrowser });
        const driver = await backends.port.resolve({ context: input.context, backendId: current.value.backendPluginId });
        if (!driver.ok) return localFailure({ code: 'unavailable', message: driver.error.message.replace(/^browser\.no_backend: /, '') });
        const declared = browserCapabilitiesSchema.safeParse(driver.value.capabilities({}));
        return declared.success ? ok({ value: declared.data }) : localFailure({ code: 'unavailable', message: 'The selected browser declares unsupported capabilities' });
    }
    /** A backend selection must never overwrite a concurrent Stop-all latch. */
    function selectBackend(input: { context: CallContext; backendPluginId: string | null }): Promise<Outcome<BrowserSettings>> {
        return required.db.transaction({ work: async ({ session }) => {
            const transactional = createOwnerBrowserSettings({ db: session });
            const current = await transactional.get({ context: input.context });
            if (!current.ok) return current;
            const value = { ...current.value, backendPluginId: input.backendPluginId };
            const saved = await transactional.set({ context: input.context, value });
            return saved.ok ? ok({ value }) : saved;
        } }).catch(() => localFailure<BrowserSettings>({ message: 'Browser settings unavailable' }));
    }
    /** Select a backend using its saved settings. An explicit values object replaces those settings. */
    async function chooseBackend(input: { context: CallContext; request: z.infer<typeof backendBodySchema> }): Promise<Outcome<BrowserSettings>> {
        const pluginId = input.request.backendPluginId;
        const selection = { context: input.context, backendPluginId: pluginId };
        if (pluginId === null) return selectBackend(selection);
        const loaded = await load({ context: input.context, pluginId }).catch(() => localFailure<never>({ message: 'Browser backend unavailable' }));
        if (!loaded.ok) return loaded;
        const stored = input.request.values === undefined
            ? await readSetting({ db: required.db, context: input.context, key: valuesKey({ pluginId }) })
            : ok({ value: input.request.values });
        if (!stored.ok) return stored;
        const values = backendValues({ descriptor: loaded.value.descriptor, input: stored.value });
        if (!values.ok) return values;
        if (input.request.values === undefined) return selectBackend(selection);
        const saved = await writeSetting({ db: required.db, context: input.context, key: valuesKey({ pluginId }), value: values.value });
        return saved.ok ? selectBackend(selection) : saved;
    }
    /** Declared fields before choosing a backend. Saved values are read only with owner authority. */
    async function backend(input: { context: CallContext; pluginId: string }): Promise<Outcome<unknown>> {
        const loaded = await load(input).catch(() => localFailure<never>({ message: 'Browser backend unavailable' }));
        if (!loaded.ok) return loaded;
        const { id, label, settings: declared } = loaded.value.descriptor;
        const form = { pluginId: input.pluginId, id, label, fields: declared.fields };
        if (input.context.principal.kind !== 'owner') return ok({ value: form });
        const stored = await readSetting({ db: required.db, context: input.context, key: valuesKey(input) });
        if (!stored.ok) return stored;
        return ok({ value: { ...form, values: stored.value ?? {} } });
    }
    const listBackends: Lister = input => plugins?.browserDrivers ? plugins.browserDrivers(input) : Promise.resolve(ok({ value: { items: [] } }));
    type RouteInput = { request: HttpRequest; context: CallContext; options: CallOptions; tools?: Pick<OmTools, 'dispatch'> };
    async function dispatchControl(input: RouteInput & { name: string; args: ToolCall['input'] }): Promise<Outcome<unknown>> {
        if (!input.tools) return localFailure({ message: 'OM tool catalog unavailable' });
        const operationId = input.request.headers?.['idempotency-key'] ?? required.ids.next({});
        const result = await input.tools.dispatch({ context: input.context, signal: input.options.signal,
            call: { name: input.name, input: input.args, operationId } });
        if (!result.ok) return result;
        if (result.value.status !== 'completed') return localFailure({ code: 'conflict', message: 'Browser control is pending' });
        return ok({ value: input.name === 'om_browser_stop' ? undefined : result.value.output });
    }
    type Handler = (input: RouteInput) => Promise<Outcome<unknown>>;
    const routes: Readonly<Record<string, Handler>> = {
        [browserRoutes.state]: input => service.state(input, input.options),
        [browserRoutes.stop]: input => dispatchControl({ ...input, name: 'om_browser_stop', args: {} }),
        [browserRoutes.resume]: input => dispatchControl({ ...input, name: 'om_browser_settings', args: { op: 'resume' } }),
        [browserRoutes.backends]: listBackends,
        [browserRoutes.backendRead]: input => backend({ context: input.context, pluginId: input.request.query?.pluginId ?? '' }),
        [browserRoutes.sites]: async input => {
            const site = await body({ request: input.request, schema: siteBodySchema });
            return site.ok ? service.setSite({ context: input.context, ...site.value }, input.options) : site;
        },
        [browserRoutes.backendWrite]: async input => {
            const choice = await body({ request: input.request, schema: backendBodySchema });
            return choice.ok ? chooseBackend({ context: input.context, request: choice.value }) : choice;
        },
        /** Owner take-over (manual handoff) and resume; the service records the tab's controller. */
        [browserRoutes.handoff]: async input => {
            const asked = await body({ request: input.request, schema: handoffBodySchema });
            if (!asked.ok) return asked;
            const request: ToolCall['input'] = asked.value.op === 'resume' ? { op: 'resume' as const, tabId: asked.value.tabId } : { op: 'request' as const, tabId: asked.value.tabId, reason: 'manual' as const };
            return dispatchControl({ ...input, name: 'om_browser_handoff', args: request });
        },
    };
    function route(input: Omit<RouteInput, 'options'>): Promise<Outcome<unknown>> {
        const handler = routes[input.request.method + ' ' + input.request.path];
        return handler ? handler({ ...input, options: { signal: input.request.signal } }) : Promise.resolve(localFailure({ code: 'invalid_input', message: 'Browser route not found' }));
    }
    /** Owner-authenticated ingress only (the owner router calls this after cookie/origin checks). */
    async function handleRequest(input: Omit<RouteInput, 'options'>): Promise<HttpResponse> {
        if (input.context.principal.kind !== 'owner') return reply({ outcome: localFailure({ code: 'forbidden', message: 'browser.owner_only' }) });
        return reply({ outcome: await route(input).catch(() => localFailure({ message: 'Browser unavailable' })) });
    }
    async function dispose(): Promise<void> {
        service.dispose({});
        await backends.dispose();
        desktop.dispose();
    }
    const tools: BrowserToolBinding = { service, capabilities, listBackends, readBackend: backend, ...(plugins ? { chooseBackend: (input: { context: CallContext; backendPluginId: string | null; values?: Record<string, string> }) =>
        chooseBackend({ context: input.context, request: { backendPluginId: input.backendPluginId, ...(input.values ? { values: input.values } : {}) } }) } : {}) };
    return { tools, handleRequest, dispose };
}

export const browserRoutes = {
    state: 'GET /api/browser/state',
    stop: 'POST /api/browser/stop',
    resume: 'POST /api/browser/resume',
    backends: 'GET /api/browser/backends',
    backendRead: 'GET /api/browser/backend',
    sites: 'POST /api/browser/sites',
    backendWrite: 'POST /api/browser/backend',
    handoff: 'POST /api/browser/handoff',
} as const;
