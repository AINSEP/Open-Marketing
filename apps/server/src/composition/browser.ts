import type { ToolCall } from '@open-marketing/contracts';
import type { OmTools } from '../om-tools.js';
/** Browser driver composition: om_owner_settings adapters, backend loading, audit/media adapters and owner routes.
 * Construction is inert: no backend is loaded and no child process starts until a browser tool or route runs. */
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { z } from 'zod';
import { defaultFederationMessages } from '@jini-ai/mcp/federation';
import { browserHandoffBodySchema, browserHandoffInput } from '../browser-handoff.js';
import type { McpStdioChannel } from '@jini-ai/mcp/federation';
import { spawnMcpStdioChannel, stdioLaunchResolverFromEnv } from '@jini-ai/mcp/federation/stdio';
import { browserCompanionInstallationSchema, browserCapabilitiesSchema, browserTabSchema, browserLogCause, idSchema, parseBoundary } from '@open-marketing/contracts';
import type { BrowserBackendList, BrowserCapabilities, BrowserDriver, CallContext, CallOptions, ClockPort, IdPort, Outcome, SqlSession } from '@open-marketing/contracts';
import { createBrowserDownloadHandoff, createBrowserService, defaultBrowserSettings } from '@open-marketing/browser';
import type { BrowserAuditPort, BrowserBackendsPort, BrowserFilesPort, BrowserSettings } from '@open-marketing/browser';
import type { AuditService } from '@open-marketing/audit';
import type { MediaLibrary, createJiniLibraryFiles } from '@open-marketing/media-library';
import { digestArguments } from '@open-marketing/safety';
import type { BrowserToolBinding } from '../browser-tools.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { BrowserDriverModule } from './agent-plugin-backends.js';
import { createDesktopBridge } from './desktop-bridge.js';
import type { CdpRelayOpener, DesktopChannel } from './desktop-bridge.js';
import { localFailure } from './local-auth.js';
import { backendSelectionInput, backendValues, browserSelectionKey, createOwnerBrowserSettings, createOwnerPostingAccounts, readSetting, saveBrowserSelection, valuesKey } from './browser-settings.js';

export { backendValues, createOwnerBrowserSettings } from './browser-settings.js';

type Db = Pick<SqlSession, 'query'>;
function eitherCapabilities({ preferred, other }: { preferred: BrowserCapabilities; other: BrowserCapabilities }): BrowserCapabilities {
    const optional = { ...preferred.optional };
    for (const name of Object.keys(optional) as (keyof typeof optional)[]) optional[name] ||= other.optional[name];
    return { ...preferred, optional, missing: preferred.missing.filter(item => other.missing.includes(item)) };
}
type Loader = (required: { context: CallContext; pluginId: string }) => Promise<Outcome<BrowserDriverModule>>;
type ChannelOpener = (required: { command: string; args: readonly string[] }) => Promise<McpStdioChannel>;
type Lister = (required: { context: CallContext }) => Promise<Outcome<BrowserBackendList>>;
const companionBackendId = 'ainsep-browser';
const fallbackBackendId = defaultBrowserSettings.backendPluginId;
const pickBrowser = 'Pick a browser in Settings → Browser';
/** How long an automatic choice waits for AINSEP, and how long a "not connected" answer is remembered. */
const companionCheckMs = 2_000;
const companionRetryMs = 30_000;

function ok<T>({ value }: { value: T }): Outcome<T> { return { ok: true, value }; }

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
function createBackends(required: { load: Loader; db: Db; openChannel: ChannelOpener; openCdpRelay: CdpRelayOpener; stateRoot: string; clock: ClockPort }) {
    type Entry = { key: string; driver: BrowserDriver };
    type Backend = { context: CallContext; backendId: string };
    const drivers = new Map<string, Entry>();
    const slotOf = ({ context, backendId }: Backend) => JSON.stringify([context.scope.ownerId, context.scope.workspaceId, backendId]);

    function candidate({ module, slot, values }: { module: BrowserDriverModule; slot: string; values: Record<string, string> }): Outcome<Entry> {
        const key = createHash('sha256').update(JSON.stringify([module.revision, values])).digest('hex');
        const current = drivers.get(slot);
        if (current?.key === key) return ok({ value: current });
        const scope = createHash('sha256').update(slot).digest('hex');
        const profileRoot = join(required.stateRoot, 'browser-profiles', scope);
        try {
            const created = { value: module.create({ openChannel: required.openChannel, openCdpRelay: required.openCdpRelay,
                settings: values, profileRoot, stateRoot: required.stateRoot, clock: required.clock,
                writeProfileJson: (input: { filePath: string; data: unknown }) => writeJsonFileAtomicAsync(input, { createParent: false }) }, { clientInfo: { name: 'open-marketing', version: '1' } }) };
            if (isDriver(created)) return ok({ value: { key, driver: created.value } });
        } catch { /* Driver factories fail at this boundary. */ }
        return localFailure({ code: 'not_implemented', message: 'Browser backend module unavailable' });
    }

    async function install({ slot, entry }: { slot: string; entry: Entry }): Promise<void> {
        const prior = drivers.get(slot);
        drivers.set(slot, entry);
        if (prior && prior !== entry) await prior.driver.dispose({}).catch(() => undefined);
    }

    async function resolve(input: Backend): Promise<Outcome<BrowserDriver>> {
        const loaded = await required.load({ context: input.context, pluginId: input.backendId });
        if (!loaded.ok) return loaded;
        const stored = await readSetting({ db: required.db, context: input.context, key: valuesKey({ pluginId: input.backendId }) });
        if (!stored.ok) return stored;
        const values = backendValues({ descriptor: loaded.value.descriptor, input: stored.value });
        if (!values.ok) return localFailure({ code: 'unavailable', message: 'browser.no_backend: finish the browser settings in Settings → Browser' });
        const slot = slotOf(input);
        const next = candidate({ module: loaded.value, slot, values: values.value });
        if (!next.ok) return next;
        await install({ slot, entry: next.value });
        return ok({ value: next.value.driver });
    }

    /** Inventory is not readiness. Probe the requested backend without touching the selected driver. */
    async function select(input: Backend & { module: BrowserDriverModule; values: Record<string, string>; save(): Promise<Outcome<BrowserSettings>> }, options?: CallOptions): Promise<Outcome<BrowserSettings>> {
        const slot = slotOf(input);
        const next = candidate({ ...input, slot });
        if (!next.ok) return next;
        const entry = next.value;
        try {
            const readiness = await checkReadiness({ driver: entry.driver }, options);
            if (!readiness.ok) return readiness;
            const saved = await input.save();
            if (saved.ok) await install({ slot, entry });
            return saved;
        } finally {
            if (entry !== drivers.get(slot)) await entry.driver.dispose({}).catch(() => undefined);
        }
    }

    async function dispose(): Promise<void> {
        const all = [...drivers.values()];
        drivers.clear();
        await Promise.all(all.map(entry => entry.driver.dispose({}).catch(() => undefined)));
    }
    const port: BrowserBackendsPort = { resolve: input => resolve(input).catch(() => localFailure({ message: 'Browser backend unavailable' })) };
    return { port, dispose, select };
}

const readyTabs = z.object({ tabs: z.array(browserTabSchema).max(1024) });

const loggedReadiness = new WeakMap<BrowserDriver, string>();

async function checkReadiness({ driver }: { driver: BrowserDriver }, options?: CallOptions): Promise<Outcome<void>> {
    const deadline = AbortSignal.timeout(10_000);
    const signal = options?.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
    const unavailable = localFailure<never>({ message: 'The requested browser is not ready. Open or connect it, then try again. Your current browser stays selected.' });
    // The owner gets fixed advice; the server log keeps why the probe failed. The automatic choice probes
    // again every half minute, so a driver logs a reason once until it changes or the probe succeeds.
    const dropped = ({ cause }: { cause: string }) => {
        const line = browserLogCause({ text: cause });
        if (loggedReadiness.get(driver) !== line) process.stderr.write('browser.readiness failed: ' + line + '\n');
        loggedReadiness.set(driver, line);
        return unavailable;
    };
    try {
        if (signal.aborted) return unavailable;
        const result = await driver.tabs({ op: 'list' }, { signal });
        if (!result.ok) return dropped({ cause: result.error.code + ' ' + result.error.message });
        if (signal.aborted) return unavailable;
        if (!readyTabs.safeParse(result.value).success) return dropped({ cause: 'tab list has an unexpected shape' });
        loggedReadiness.delete(driver);
        return ok({ value: undefined });
    } catch (error) { return dropped({ cause: String(error) }); }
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
export function bindBrowser(required: { db: SqlSession; audit: Pick<AuditService, 'record'>; media: Pick<MediaLibrary, 'uploadImage' | 'readImage'> & Partial<Pick<ReturnType<typeof createJiniLibraryFiles>, 'uploadBrowserFile'>>; ids: IdPort; clock?: ClockPort;
    stateRoot: string; env: Readonly<Record<string, string | undefined>>; plugins?: { browserDriver: Loader; browserDrivers?: Lister }; desktop?: DesktopChannel;
    nativeBrowser?(input: { context: CallContext }): Promise<boolean>;
    agentTask?(input: { context: CallContext }): Outcome<string> }) {
    const plugins = required.plugins;
    const load: Loader = plugins ? input => plugins.browserDriver(input) : async () => localFailure({ code: 'unavailable', message: 'browser.no_backend: ' + pickBrowser });
    const settings = createOwnerBrowserSettings({ db: required.db });
    // The in-app browser relay exists only when the desktop app spawned this server with an IPC channel.
    const desktop = createDesktopBridge({ channel: required.desktop, artifactsDir: join(required.stateRoot, 'browser-artifacts') });
    const now = () => required.clock ? required.clock.now({}) : Date.now();
    const backends = createBackends({ load, db: required.db, stateRoot: required.stateRoot, clock: { now },
        openChannel: createStdioChannelOpener({ env: required.env }), openCdpRelay: desktop.open });
    const automaticByRun = new Map<string, Promise<boolean>>();
    const companionChecks = new Map<string, Promise<boolean>>();
    const notConnectedUntil = new Map<string, number>();
    const workspaceKey = ({ context }: { context: CallContext }) => JSON.stringify([context.scope.ownerId, context.scope.workspaceId]);

    /** Reads the companion's registration only; nothing is started. */
    async function companionInstalled({ context }: { context: CallContext }): Promise<boolean> {
        if (!plugins) return false;
        try {
            const loaded = await load({ context, pluginId: companionBackendId });
            if (!loaded.ok) return false;
            return browserCompanionInstallationSchema.safeParse(await loaded.value.probe?.({})).data === 'installed';
        } catch { return false; }
    }

    async function companionReachable({ context }: { context: CallContext }, options: CallOptions): Promise<boolean> {
        try {
            if (!await companionInstalled({ context })) return false;
            const driver = await backends.port.resolve({ context, backendId: companionBackendId });
            return driver.ok && (await checkReadiness({ driver: driver.value }, options)).ok;
        } catch { return false; }
    }

    /** The driver cannot abort while it is still connecting, so the ceiling is raced rather than only signalled. */
    async function companionReachableInTime(input: { context: CallContext }): Promise<boolean> {
        const ceiling = new AbortController();
        let timer: NodeJS.Timeout | undefined;
        const expired = new Promise<boolean>(resolve => { timer = setTimeout(() => { ceiling.abort(); resolve(false); }, companionCheckMs); });
        try { return await Promise.race([companionReachable(input, { signal: ceiling.signal }), expired]); }
        finally { clearTimeout(timer); }
    }

    /** Callers share a running check. A failed one is not repeated for a short time; a connection made later is then seen. */
    function checkCompanion(input: { context: CallContext }): Promise<boolean> {
        const key = workspaceKey(input);
        if ((notConnectedUntil.get(key) ?? 0) > now()) return Promise.resolve(false);
        const running = companionChecks.get(key);
        if (running) return running;
        const check = companionReachableInTime(input).then(reachable => {
            if (!reachable) notConnectedUntil.set(key, now() + companionRetryMs);
            return reachable;
        }).finally(() => companionChecks.delete(key));
        companionChecks.set(key, check);
        return check;
    }

    function detectCompanion({ context }: { context: CallContext }): Promise<boolean> {
        if (!context.runId) return checkCompanion({ context });
        const key = JSON.stringify([context.scope.ownerId, context.scope.workspaceId, context.runId]);
        const cached = automaticByRun.get(key);
        if (cached) return cached;
        const detected = checkCompanion({ context });
        automaticByRun.set(key, detected);
        // The local agent retains at most 32 runs. Keep room for recently finished runs as well.
        if (automaticByRun.size > 64) automaticByRun.delete(automaticByRun.keys().next().value!);
        return detected;
    }

    /** Anything but an untouched default is the owner's own choice. */
    async function ownerChose({ context, backendPluginId }: { context: CallContext; backendPluginId: string }): Promise<boolean> {
        if (backendPluginId !== fallbackBackendId) return true;
        const explicit = await readSetting({ db: required.db, context, key: browserSelectionKey });
        if (explicit.ok && explicit.value === true) return true;
        // Older Studio saves persisted a backend values row even when every option used its default.
        const legacy = await readSetting({ db: required.db, context, key: valuesKey({ pluginId: backendPluginId }) });
        return legacy.ok && legacy.value !== undefined;
    }

    async function effectiveBackend({ context, settings: saved }: { context: CallContext; settings: BrowserSettings }) {
        const backendPluginId = saved.backendPluginId;
        if (backendPluginId === null) return { backendPluginId, reason: 'The owner cleared the browser selection in Settings.' };
        if (await ownerChose({ context, backendPluginId })) return { backendPluginId, reason: 'The owner chose this browser in Settings.' };
        if (await detectCompanion({ context })) return { backendPluginId: companionBackendId, reason: 'AINSEP is connected in your everyday Chrome.' };
        return { backendPluginId, reason: 'Playwright is the fallback because the AINSEP companion is unavailable.' };
    }

    const postingAccounts = createOwnerPostingAccounts({ db: required.db });
    const service = createBrowserService({ backends: backends.port, settings, postingAccounts, audit: auditPort(required), digest,
        files: filesPort({ media: required.media, ids: required.ids, uploadRoot: join(required.stateRoot, 'browser-uploads') }),
        // AINSEP's inventory already requires explicit owner sharing. Restored Chrome tabs carry no such grant.
        allowSharedTabs: ({ backendId }) => backendId === companionBackendId,
        effectiveBackend: async input => (await effectiveBackend(input)).backendPluginId,
        agentTask: required.agentTask ?? (() => localFailure({ code: 'forbidden', message: 'Browser task unavailable' })) });

    async function declaredCapabilities(input: { context: CallContext; backendId: string }): Promise<Outcome<BrowserCapabilities>> {
        const driver = await backends.port.resolve(input);
        if (!driver.ok) return localFailure({ code: 'unavailable', message: driver.error.message.replace(/^browser\.no_backend: /, '') });
        const declared = browserCapabilitiesSchema.safeParse(driver.value.capabilities({}));
        return declared.success ? ok({ value: declared.data }) : localFailure({ code: 'unavailable', message: 'The selected browser declares unsupported capabilities' });
    }

    /** Listing tools must not start a companion, so an automatic choice declares what either browser can do; the browser
     * that then runs an action still refuses what it does not support. */
    async function capabilities({ context }: { context: CallContext }): Promise<Outcome<BrowserCapabilities>> {
        const current = await settings.get({ context });
        if (!current.ok) return current;
        const { backendPluginId } = current.value;
        if (!backendPluginId) return localFailure({ code: 'unavailable', message: pickBrowser });
        const saved = await declaredCapabilities({ context, backendId: backendPluginId });
        if (await ownerChose({ context, backendPluginId }) || !await companionInstalled({ context })) return saved;
        const companion = await declaredCapabilities({ context, backendId: companionBackendId });
        if (!companion.ok) return saved;
        return saved.ok ? ok({ value: eitherCapabilities({ preferred: saved.value, other: companion.value }) }) : companion;
    }
    async function chooseBackend(input: { context: CallContext; request: z.infer<typeof backendBodySchema> }, options?: CallOptions): Promise<Outcome<BrowserSettings>> {
        const { context, request: { backendPluginId: pluginId, values } } = input;
        const selection = { db: required.db, context, pluginId };
        if (pluginId === null) return saveBrowserSelection(selection);
        const loaded = await load({ context, pluginId }).catch(() => localFailure<never>({ message: 'Browser backend unavailable' }));
        if (!loaded.ok) return loaded;
        const descriptor = loaded.value.descriptor;
        const save = () => saveBrowserSelection({ ...selection, descriptor, values });
        // Configuring a backend must work offline. Only a switch using saved settings needs a live browser.
        if (values !== undefined) return save();
        const asked = await backendSelectionInput({ ...selection, key: valuesKey({ pluginId }), descriptor });
        if (!asked.ok) return asked;
        const checked = backendValues({ descriptor, input: asked.value });
        if (!checked.ok) return checked;
        const selected = await backends.select({ context, backendId: pluginId, module: loaded.value, values: checked.value, save }, options);
        // Switching to AINSEP just proved it connected.
        if (selected.ok && pluginId === companionBackendId) notConnectedUntil.delete(workspaceKey({ context }));
        return selected;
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
    async function ownerState(input: RouteInput): Promise<Outcome<unknown>> {
        const state = await service.state(input, input.options);
        if (!state.ok) return state;
        const accounts = await postingAccounts.list(input);
        if (!accounts.ok) return accounts;
        const chosen = await effectiveBackend({ context: input.context, settings: state.value.settings });
        return ok({ value: { ...state.value, effectiveBackend: chosen, postingAccounts: accounts.value } });
    }
    type Handler = (input: RouteInput) => Promise<Outcome<unknown>>;
    const routes: Readonly<Record<string, Handler>> = {
        [browserRoutes.state]: ownerState,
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
            return choice.ok ? chooseBackend({ context: input.context, request: choice.value }, input.options) : choice;
        },
        /** Owner take-over (manual handoff) and resume; the service records the tab's controller. */
        [browserRoutes.handoff]: async input => {
            const asked = await body({ request: input.request, schema: browserHandoffBodySchema });
            if (!asked.ok) return asked;
            return dispatchControl({ ...input, name: 'om_browser_handoff', args: browserHandoffInput(asked.value) });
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
        automaticByRun.clear();
        service.dispose({});
        await backends.dispose();
        desktop.dispose();
    }
    const downloads = bindDownloads(required);
    const tools: BrowserToolBinding = { service, capabilities, async effectiveBackend(input) {
        if (await required.nativeBrowser?.(input)) return { backendPluginId: null, reason: 'This run has a native browser integration. Prefer it when connected.' };
        return effectiveBackend(input);
    }, downloads, listBackends, setPostingAccount: postingAccounts.set, readBackend: backend, ...(plugins ? { chooseBackend: (input, options) =>
        chooseBackend({ context: input.context, request: { backendPluginId: input.backendPluginId, ...(input.values ? { values: input.values } : {}) } }, options) } : {}) };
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

function bindDownloads({ media, clock, ids }: Pick<Parameters<typeof bindBrowser>[0], 'media' | 'clock' | 'ids'>) {
    const upload = media.uploadBrowserFile;
    if (!clock || !upload) return undefined;
    return createBrowserDownloadHandoff({ ids, clock, async upload(input, options) {
        const result = await upload(input, options);
        if (!result.ok) return result;
        return ok({ value: { assetId: result.value.record.id, sha256: result.value.blob.sha256 } });
    } });
}
