#!/usr/bin/env node
import { newerDatabaseExitCode, newerDatabaseMessage } from './database-startup.js';
import { createDiagnosticRetention } from './diagnostic-retention.js';
import { createDatabaseBackup } from './database-backup.js';
import { createTimeoutScheduler } from '@jini-ai/daemon/scheduler';
import { parseDocument } from 'yaml';
import { createLogObserver } from './log-observer.js';
import { loadMediaSharePlugins } from './media-sharing.js';
import { createNodeAddonEffects } from './addons.js';
import { createNodeFederationEffects } from './addon-federation-node.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
/** Explicit Node executable. Importing this module does not open files, databases or listeners. */
import Database from 'better-sqlite3';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { createNodeGuardedReaderFilesystem } from '@jini-ai/platform/fs/guarded-reader';
import { createNodeListener } from '@jini-ai/http-kit/node-listener';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as waitFor } from 'node:timers/promises';
import { failureCause, type ClockPort, type Outcome } from '@open-marketing/contracts';
import type { KeyringConfiguration } from '@open-marketing/credentials';
import { z } from 'zod';
import { createOAuthUrlGuard, type OAuthHttpPorts } from '@jini-ai/oauth';
import { createHttpClient, createNodeGuardedHttpPorts, guardedFetch } from '@jini-ai/platform/http/guarded';
import { oauthCallbackPath } from '../integration-oauth-contracts.js';
import { bootServer, type BootedServer, type ServerBootIo } from './index.js';
import { loadBundledScheduler } from './scheduler-package.js';
import { loadBundledCalendar } from './calendar-package.js';
import { loadBundledOffice } from './office-package.js';
import { createWebReader } from './web-reader.js';
import { createOutboundTiming, type OutboundTiming } from '../observability/outbound.js';
import { installServerCrashRecorder, keepDesktopCrashes, nodeCrashMonitor, recordStartupWindow } from './crash-channel.js';
import { processChannel } from './desktop-bridge.js';
import { serveSignInLinks, stopOnDesktopRequest, stopWithLauncher } from './sign-in-channel.js';
import { localFailure, localStateRoot, parseLocalEnvironment, readLocalFile, type LocalFilesystem } from './local-auth.js';
import { createStudioDevProxy, studioDevUrl } from './studio-dev.js';
import { appVersionTag } from './app-version.js';
/** The bundled Jini Calendar, loaded through this file's URL import; absent unless OM declares it. */
export function bundledCalendar(required: { projectRoot: string }) {
    const require = createRequire(import.meta.url);
    return loadBundledCalendar({ ...required, resolve: ({ specifier }) => require.resolve(specifier), load: loadPluginModule,
        exists: declarationExists,
        readJson: async ({ path }) => JSON.parse(Buffer.from(await readLocalFile({ fs, path, maxBytes: 65536 })).toString('utf8')) as unknown });
}
/** The bundled Jini Scheduler, loaded like the Calendar; absent unless OM declares it. */
export function bundledScheduler(required: { projectRoot: string }) {
    const require = createRequire(import.meta.url);
    return loadBundledScheduler({ ...required, resolve: ({ specifier }) => require.resolve(specifier), load: loadPluginModule,
        exists: declarationExists,
        readJson: async ({ path }) => JSON.parse(Buffer.from(await readLocalFile({ fs, path, maxBytes: 65536 })).toString('utf8')) as unknown });
}
/** The bundled Jini Office page readers; absent unless OM declares the plugin. */
export function bundledOffice(required: { projectRoot: string }) {
    const require = createRequire(import.meta.url);
    return loadBundledOffice({ ...required, resolve: ({ specifier }) => require.resolve(specifier), load: loadPluginModule, exists: declarationExists });
}
function declarationExists({ path }: { path: string }): Promise<boolean> {
    return fs.stat(path).then(() => true, (error: NodeJS.ErrnoException) => { if (error.code === 'ENOENT') return false; throw error; });
}
async function loadPluginModule({ moduleUrl }: { moduleUrl: string }): Promise<Record<string, unknown>> { return import(moduleUrl); }
/** Load a verified snapshot URL's default export; import errors propagate and plugin cost is unbounded. */
export async function loadAddonModule(required: { moduleUrl: string }): Promise<unknown> { return (await loadPluginModule(required)).default; }

const connectorHttpMethod = z.enum(['GET', 'POST', 'DELETE']).optional();

/** Bind standard Node effects for boot and its real temporary-file integration test.
 * Paths are supplied by composition, independent of cwd; no resource is opened by this factory.
 * @example const io = createNodeBootIo({ projectRoot, studioRoot, ready });
 */
export function createNodeBootIo(required: { projectRoot: string; studioRoot: string; ready: ServerBootIo['ready'] }, optional: { studioDevUrl?: string; mediaShareFetch?: typeof fetch; outbound?: OutboundTiming } = {}): ServerBootIo {
    const require = createRequire(import.meta.url);
    const outbound = optional.outbound ?? createOutboundTiming();
    const timedFetch = outbound.wrap({ fetch });
    const guardedPublicClient = createHttpClient({ ...createNodeGuardedHttpPorts({}), userAgent: 'Open-Marketing', policy: {
        allowedSchemes: ['https'], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
        connectTimeoutMs: 15000, maxResponseBytes: 4 * 1024 * 1024, maxDecompressedBytes: 4 * 1024 * 1024,
    } });
    const connectorExchange = createNodeFederationEffects({ stdio: input => new StdioClientTransport(input), fetch: outbound.wrap({ fetch: (input, init) =>
        guardedFetch({ client: guardedPublicClient, url: String(input), timeoutMs: 15000 }, {
            method: connectorHttpMethod.parse(init?.method), headers: init?.headers,
            body: typeof init?.body === 'string' ? init.body : undefined, signal: init?.signal ?? undefined, redirect: 'error',
        }) }) }).exchange;
    // Keep the credential-bearing destination out of the general fetch tracer.
    const budgetNotificationFetch: typeof fetch = (input, init) =>
        guardedFetch({ client: guardedPublicClient, url: String(input), timeoutMs: 10000 }, {
            method: 'POST', headers: init?.headers, body: typeof init?.body === 'string' ? init.body : undefined,
            signal: init?.signal ?? undefined, redirect: 'error',
        });
    return { ...required, outbound, budgetNotificationFetch, connectorFederationExchange: connectorExchange, fs, memoryFiles: fs, importFiles: createNodeGuardedReaderFilesystem({}), ...(optional.studioDevUrl ? { studioAsset: createStudioDevProxy({ devUrl: optional.studioDevUrl, fetch }) } : {}), createNodeListener, openSqlite: ({ path, fileMustExist = false }) => new Database(path, { fileMustExist }), loadPluginModule,
        randomToken: () => randomBytes(32).toString('hex'),
        addonEffects: input => createNodeAddonEffects({ ...input, loadModule: loadAddonModule }),
        addonYaml: { read: readAddonYaml }, oauth: createOAuthHttp({}, { timed: outbound.wrapClient }),
        web: createWebReader({ loadSearch: () => loadPluginModule({ moduleUrl: pathToFileURL(require.resolve('@jini-ai/agent-plugins/web-search/search.mjs')).href }) }, { timed: outbound.wrapClient }),
        connectorRegistryFetch: ({ url, signal }) => timedFetch(url, { signal, redirect: 'error' }),
        mediaSharePlugins: ({ env }) => loadMediaSharePlugins({ ...required, env, fetch: optional.mediaShareFetch ?? timedFetch,
            entries: ({ path }) => fs.readdir(path), read: async ({ path }) => Buffer.from(await readLocalFile({ fs, path, maxBytes: 4096 })).toString('utf8'),
            registryJson: ({ path }) => require(path) as unknown, load: loadPluginModule }),
        addonFederation: createNodeFederationEffects({ fetch: timedFetch, stdio: input => new StdioClientTransport(input) }),
        agentPlugins: { fetch: timedFetch, loadModule: loadPluginModule,
            async moduleDigest({ moduleUrl }) { return createHash('sha256').update(await readLocalFile({ fs, path: fileURLToPath(moduleUrl), maxBytes: 8388608 })).digest('hex'); },
            async wait(input, options) {
            if (!Number.isInteger(input.milliseconds) || input.milliseconds < 0 || input.milliseconds > 60000)
                return localFailure({ code: 'invalid_input', message: 'Plugin wait outside bounded interval' });
            try { await waitFor(input.milliseconds, undefined, { signal: options?.signal }); return { ok: true, value: undefined }; }
            catch { return localFailure({ code: 'cancelled', message: 'Plugin wait cancelled' }); }
        } },
        loadCredentialMaster: input => loadCredentialMaster({ ...input, fs, randomToken: () => randomBytes(32).toString('hex') }),
        schedule: createTimeoutScheduler({}).schedule };
}

/** Reuse Jini's DNS-pinned transport; cap full DNS/body work at 15s/64 KiB, no redirects/retries.
 * Standard OAuth accepts POST forms/discovery; plugin exchanges use a separate guarded GET.
 * @complexity One bounded HTTP request; construction opens no socket and retains no credentials.
 */
export function createOAuthHttp(_required: Record<string, never>, optional: { timed?: OutboundTiming['wrapClient'] } = {}): OAuthHttpPorts & { pluginExchangeGet: OAuthHttpPorts['fetchFn'] } {
    const guarded = createHttpClient({ ...createNodeGuardedHttpPorts({}), userAgent: 'Open-Marketing', policy: {
        allowedSchemes: ['https'], denyPrivateAddresses: true, devHostAllowlist: [], maxRedirects: 0,
        connectTimeoutMs: 15000, maxResponseBytes: 65536, maxDecompressedBytes: 65536 } });
    const client = optional.timed?.({ client: guarded }) ?? guarded;
    const guard = createOAuthUrlGuard({ assertAllowed({ url, label }) {
        if (url.username || url.password || url.hash) throw new Error('Invalid OAuth endpoint');
        if (label === 'redirect URI') {
            if (url.protocol !== 'http:' || url.hostname !== '127.0.0.1' || !url.port || !isLocalOAuthCallback({ path: url.pathname }) || url.search) throw new Error('Invalid OAuth callback');
        } else if (url.protocol !== 'https:') throw new Error('Invalid OAuth endpoint');
    } }, { allowLoopbackHttp: true });
    return { guard, async pluginExchangeGet({ url }, init = {}) {
        if (url instanceof Request || init.method !== 'GET' || init.body !== undefined || (init.redirect !== undefined && init.redirect !== 'error')) throw new Error('Invalid OAuth request');
        const endpoint = guard.assertSafeUrl({ raw: String(url), label: 'token endpoint' });
        return guardedFetch({ client, url: endpoint.href, timeoutMs: 15000 }, { method: 'GET', headers: init.headers,
            signal: init.signal ?? undefined, redirect: 'error', totalDeadlineMs: 15000 });
    }, async fetchFn({ url }, init = {}) {
        if (url instanceof Request) throw new Error('Invalid OAuth request');
        const endpoint = new URL(String(url));
        const read = isOAuthDiscoveryRead({ endpoint, init });
        if (!read && (init.method !== 'POST' || typeof init.body !== 'string')) throw new Error('Invalid OAuth request');
        return guardedFetch({ client, url: String(url), timeoutMs: 15000 }, { method: read ? 'GET' : 'POST', headers: init.headers,
            body: typeof init.body === 'string' ? init.body : undefined, signal: init.signal ?? undefined, redirect: 'error', totalDeadlineMs: 15000 });
    } };
}

/** Explicit host key loading: a configured 32-byte hex master or a private per-state-root key file.
 * A missing file is created exclusively with 0600; malformed/insecure existing files fail closed.
 * No key is read or provisioned before a credential operation. Keys/errors never reach logs.
 * @example await loadCredentialMaster({ configuration, fs, randomToken });
 * @complexity O(1), <=65 file bytes and at most one exclusive creation; no retained key cache.
 */
export async function loadCredentialMaster(required: {
    configuration: KeyringConfiguration; masterHex?: string; fs: LocalFilesystem;
    randomToken: (required: Record<string, never>) => string;
}): Promise<Outcome<Uint8Array>> {
    try {
        if (required.masterHex !== undefined) return parseMaster({ hex: required.masterHex });
        const existing = await readMasterIfPresent(required);
        if (existing) return existing;
        await createMaster(required);
        return await readMaster(required);
    } catch { return localFailure({ message: 'Credential encryption key unavailable or invalid' }); }
}

/** A missing key file yields undefined so the caller provisions one; other errors propagate. */
async function readMasterIfPresent(required: { fs: LocalFilesystem; configuration: KeyringConfiguration }): Promise<Outcome<Uint8Array> | undefined> {
    try { return await readMaster(required); }
    catch (error) {
        if (!z.object({ code: z.literal('ENOENT') }).safeParse(error).success) throw error;
        return undefined;
    }
}

/** Exact hex validation produces fixed-size key bytes; invalid material is never echoed. */
function parseMaster(required: { hex: string }): Outcome<Uint8Array> {
    const parsed = z.string().regex(/^[a-f0-9]{64}$/).safeParse(required.hex);
    if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Invalid credential encryption key' });
    return { ok: true, value: new Uint8Array(Buffer.from(parsed.data, 'hex')) };
}

/** Bound private-file read rejects symlinks/permissions without altering existing key material. */
async function readMaster(required: { fs: LocalFilesystem; configuration: KeyringConfiguration }): Promise<Outcome<Uint8Array>> {
    const bytes = await readLocalFile({ fs: required.fs, path: required.configuration.keyFilePath, maxBytes: 64, private: true });
    return parseMaster({ hex: bytes.toString('utf8') });
}

/** Concurrent provisioning keeps the winner's bytes; errors other than EEXIST propagate. */
async function createMaster(required: { fs: LocalFilesystem; configuration: KeyringConfiguration; randomToken: (required: Record<string, never>) => string }): Promise<void> {
    const hex = required.randomToken({});
    const parsed = parseMaster({ hex });
    if (!parsed.ok) throw new RangeError('Invalid injected key entropy');
    try {
        const file = await required.fs.open(required.configuration.keyFilePath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
        try { await file.chmod(0o600); await file.writeFile(hex, 'utf8'); }
        finally { await file.close(); }
    } catch (error) {
        if (!z.object({ code: z.literal('EEXIST') }).safeParse(error).success) throw error;
    }
}

function absoluteDesktopPath({ path }: { path?: string }): string | undefined {
    return path && isAbsolute(path) ? path : undefined;
}

function desktopDiagnosticPaths({ env }: { env: NodeJS.ProcessEnv }) {
    if (!env.OM_DESKTOP_PID) return undefined;
    const sessionData = absoluteDesktopPath({ path: env.OM_DESKTOP_SESSION_DATA });
    const partitions = z.array(z.string().regex(/^[a-z0-9-]{1,64}$/)).max(2)
        .safeParse(env.OM_DESKTOP_CACHE_PARTITIONS?.split(','));
    const cacheRoots = sessionData && partitions.success ? partitions.data.flatMap(partition =>
        ['Cache', 'Code Cache', 'GPUCache'].map(cache => join(sessionData, 'Partitions', partition, cache))) : [];
    return { logs: absoluteDesktopPath({ path: env.OM_DESKTOP_LOGS }), crashDumps: absoluteDesktopPath({ path: env.OM_DESKTOP_CRASH_DUMPS }), cacheRoots };
}

/** SIGHUP arrives when a terminal closes. Unhandled, it ends the process with no clean stop. */
function listenForStopSignals({ process, stop }: { process: NodeJS.Process; stop: () => void }): () => void {
    const signals = ['SIGTERM', 'SIGINT', 'SIGHUP'] as const;
    for (const signal of signals) process.on(signal, stop);
    return () => { for (const signal of signals) process.off(signal, stop); };
}

/** Own process lifetime, installing signals before boot so shutdown during startup still cleans up.
 * Time/randomness/stdout/process access is limited to this executable composition boundary.
 */
const buildIdentity = z.object({ version: appVersionTag, commit: z.string().regex(/^[a-f0-9]{40}$/).optional() });

async function readBuildIdentity({ path }: { path: URL }) {
    try {
        const bytes = await readLocalFile({ fs, path: fileURLToPath(path), maxBytes: 16_384 });
        return buildIdentity.safeParse(JSON.parse(bytes.toString('utf8'))).data;
    } catch { /* Source checkouts can run without a packaged build identity. */ return undefined; }
}

/** Electron supplies its installed version. Browser launches use the same release manifest, including from source. */
async function appBuildEnvironment({ env }: { env: NodeJS.ProcessEnv }): Promise<NodeJS.ProcessEnv> {
    const build = await readBuildIdentity({ path: new URL('./build-identity.json', import.meta.url) });
    const version = env.OM_APP_VERSION ?? build?.version
        ?? (await readBuildIdentity({ path: new URL('../../../desktop/package.json', import.meta.url) }))?.version;
    return { ...env, OM_APP_VERSION: version, OM_TRACE_COMMIT: env.OM_TRACE_COMMIT ?? build?.commit };
}

export async function serveLocal({ clock, env, startedAt, process, boot }: {
    clock: ClockPort; env: NodeJS.ProcessEnv; startedAt: number; process: NodeJS.Process; boot: typeof bootServer;
}): Promise<void> {
    const ids = { next: () => randomUUID() };
    const outbound = createOutboundTiming();
    // The desktop app keeps stderr as its server log; everywhere else log services read stdout.
    const logs = process.env.OM_DESKTOP_PID ? process.stderr : process.stdout;
    const observer = createLogObserver({ clock, write: ({ text }) => { logs.write(text); } }, { activeIds: outbound.activeIds });
    let stopping = false;
    let owned: BootedServer | undefined;
    let stopSignInLinks = () => {};
    let stopStartupWindow = () => {};
    /** Node signal ABI; duplicate signals share the idempotent resource stop. */
    async function stop(): Promise<void> {
        stopping = true;
        if (!owned) return;
        stopSignInLinks();
        stopStartupWindow();
        const result = await owned.stop({});
        if (!result.ok) { process.stderr.write(result.error.message + '\n'); process.exitCode = 1; }
        stopListening();
    }
    function onSignal() { void stop(); }
    const stopSignals = listenForStopSignals({ process, stop: onSignal });
    let stopDesktopRequests: (() => void) | undefined;
    function stopListening() {
        stopSignals();
        stopDesktopRequests?.();
    }
    const launcher = process.env.OM_SIGNIN_CHANNEL === 'launcher';
    const devUrl = studioDevUrl({ env: process.env });
    if (!devUrl.ok) { stopListening(); process.stderr.write(devUrl.error.message + '\n'); process.exitCode = 1; return; }
    const io = createNodeBootIo({ projectRoot: fileURLToPath(new URL('../../../../', import.meta.url)),
        studioRoot: fileURLToPath(new URL('../../../studio/dist/', import.meta.url)), ready(value) {
            if (stopping) throw new Error('Startup cancelled');
            process.stdout.write('OM_READY ' + JSON.stringify(value) + '\n');
        } }, { studioDevUrl: devUrl.value, outbound });
    const channel = processChannel({ process });
    // The browser launcher uses the channel for sign-in links only; it has no in-app browser to drive.
    const desktop = launcher ? undefined : channel;
    stopDesktopRequests = stopOnDesktopRequest({ channel: desktop, stop: onSignal });
    const result = await boot({ env: await appBuildEnvironment({ env }), io: { ...io, databaseBackup: createDatabaseBackup,
        diagnosticRetention: input => createDiagnosticRetention({ ...input, desktop: desktopDiagnosticPaths({ env }),
            reportError: ({ policyId }) => { logs.write('Local storage cleanup could not complete (' + (policyId ?? 'pass') + ')\n'); } }),
        calendar: await bundledCalendar({ projectRoot: io.projectRoot }), routines: await bundledScheduler({ projectRoot: io.projectRoot }), office: await bundledOffice({ projectRoot: io.projectRoot }) }, clock, ids, observer },
        { desktop });
    if (!result.ok) {
        stopListening();
        process.stderr.write(result.error.message + '\n');
        process.exitCode = result.error.message === newerDatabaseMessage ? newerDatabaseExitCode : 1;
        return;
    }
    owned = result.value;
    stopStartupWindow = recordStartupWindow({ clock, port: owned.observability, startedAt,
        schedule: ({ afterMs, run }) => {
            const timer = setTimeout(run, afterMs);
            timer.unref();
            return () => clearTimeout(timer);
        } });
    if (channel) {
        const stopLinks = serveSignInLinks({ channel, renew: () => result.value.renewSignInLink({}) });
        const stopWatching = stopWithLauncher({ events: process, launcher, stop: onSignal });
        const stopCrashes = result.value.localCrashPort && keepDesktopCrashes({ channel, port: result.value.localCrashPort, crashes: result.value.crashes });
        stopSignInLinks = () => { stopLinks(); stopWatching(); stopCrashes?.(); };
    }
    // A launcher that died during startup closed the channel before anything was listening.
    if (stopping || (launcher && !process.connected)) await stop();
}

// Node 24.2's entry-point flag also works through the package's symlinked om bin.
if (import.meta.main) {
    const clock: ClockPort = { now: () => Date.now() };
    const uptimeMs = () => Math.floor(process.uptime() * 1000);
    const startedAt = clock.now({}) - uptimeMs();
    const env = { ...process.env, OM_STATE_ROOT: localStateRoot({ env: process.env, home: homedir() }),
        OM_TIMEZONE: process.env.OM_TIMEZONE ?? Intl.DateTimeFormat().resolvedOptions().timeZone };
    const local = parseLocalEnvironment({ env });
    const crash = local.ok ? installServerCrashRecorder({ clock, monitor: nodeCrashMonitor({ process }), stateRoot: local.value.stateRoot, uptimeMs }) : undefined;
    void serveLocal({ clock, env, startedAt, process, boot: bootServer }).catch((error: unknown) => {
        crash?.record({ origin: 'startup_exception' });
        process.stderr.write('Local server executable failed (' + failureCause({ error }) + ')\n');
        process.exitCode = 1;
    });
}

/** Safe bounded skill frontmatter parser. No custom tags, duplicate keys, or alias expansion.
 * @example readAddonYaml({ yaml: 'name: sample\ndescription: Sample skill' });
 * @throws On oversized/invalid YAML; the add-on boundary returns a redacted typed failure.
 * @complexity O(b) parsing, b<=64 KiB; aliases are refused during conversion.
 */
export function readAddonYaml(required: { yaml: string }): unknown {
    if (Buffer.byteLength(required.yaml, 'utf8') > 65536) throw new RangeError('Skill YAML exceeds 64 KiB');
    const document = parseDocument(required.yaml, { schema: 'core', uniqueKeys: true, strict: true, resolveKnownTags: false });
    if (document.errors.length || document.warnings.length) throw new Error('Invalid skill YAML');
    return document.toJS({ maxAliasCount: 0 }) as unknown;
}

function isLocalOAuthCallback({ path }: { path: string }): boolean {
    return path === oauthCallbackPath || /^\/api\/connectors\/oauth\/callback\/[A-Za-z0-9_-]{1,100}$/.test(path);
}

/** OAuth GETs are limited to discovery metadata, including path-qualified resource names. */
function isOAuthDiscoveryRead(required: { endpoint: URL; init: RequestInit }): boolean {
    return required.init.method === 'GET' && required.init.body === undefined && required.endpoint.protocol === 'https:'
        && !required.endpoint.search && /^\/\.well-known\/(?:oauth-(?:authorization-server|protected-resource)|openid-configuration)(?:\/.*)?$/.test(required.endpoint.pathname);
}
