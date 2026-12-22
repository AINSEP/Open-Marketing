import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { createTracker } from '@jini-ai/diagnostics/observability/node';
import { createPluginContributionCapture, createPluginContributionRegistry, createPluginProviderHost } from '@jini-ai/plugins/host';
import type { PluginProviderLease } from '@jini-ai/plugins/host';
import type { ClockPort } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';
import { serverFailureSecrets } from '../failure-detail.js';
import { createAssistantTrace, type AssistantTraceHost } from './assistant-trace.js';

const tag = z.string().trim().min(1).max(256);
const traceEnv = z.object({
    OM_TRACE_PATH: z.string().trim().min(1).max(4096).refine(path => !path.includes('\0')),
    OM_TRACE_SCENARIO: tag.default('default'),
    OM_TRACE_COMMIT: tag.optional(),
    OM_TRACE_CAPTURE: z.enum(['full', 'metadata']).default('full'),
});

// The always-on local log: names, timing and codes only, pruned by age and size.
const metadataLimits = { capture: 'metadata', maxAgeMs: 14 * 24 * 60 * 60 * 1000, maxBytes: 50 * 1024 * 1024 } as const;

export function traceConfiguration({ env, appDb }: { env: Readonly<Record<string, string | undefined>>; appDb: string }) {
    // Full capture stays limited to development and test. Metadata capture is safe for any launch.
    const allowed = env.NODE_ENV === 'development' || env.NODE_ENV === 'test' || env.OM_TRACE_CAPTURE === 'metadata';
    if (!allowed || env.OM_TRACE_PATH === undefined) return { ok: true as const, value: undefined };
    const parsed = traceEnv.safeParse(env);
    if (!parsed.success) return localFailure<never>({ code: 'invalid_input', message: 'Invalid SQLite trace environment' });
    const path = resolve(parsed.data.OM_TRACE_PATH);
    if (sameDatabaseFile({ path, appDb }))
        return localFailure<never>({ code: 'invalid_input', message: 'OM_TRACE_PATH must be separate from the application database' });
    const { OM_TRACE_SCENARIO: scenario, OM_TRACE_CAPTURE: capture } = parsed.data;
    // One fixed commit tag keeps age pruning covering rows written by earlier releases.
    const commit = parsed.data.OM_TRACE_COMMIT ?? (capture === 'metadata' ? 'release' : undefined);
    return { ok: true as const, value: { path, scenario, commit, capture } };
}

function canonicalPath({ path }: { path: string }): string {
    try { return realpathSync(path); }
    catch { /* The trace file may not exist yet. Resolve aliases in its parent too. */ }
    try { return join(realpathSync(dirname(path)), basename(path)); }
    catch { return resolve(path); }
}

function fileIdentity({ path }: { path: string }) {
    try { return statSync(path, { bigint: true, throwIfNoEntry: false }); }
    catch { return undefined; }
}

function sameDatabaseFile({ path, appDb }: { path: string; appDb: string }): boolean {
    if (canonicalPath({ path }) === canonicalPath({ path: appDb })) return true;
    const app = fileIdentity({ path: appDb });
    const trace = fileIdentity({ path });
    return app !== undefined && trace !== undefined && app.dev === trace.dev && app.ino === trace.ino;
}

type OpenSqlite = (required: { path: string }) => Database.Database;
/** Supplied by serve.ts, the only server file allowed to import code by computed URL. */
type LoadModule = (required: { moduleUrl: string }) => Promise<Record<string, unknown>>;

type Binding = string | number | bigint | null | Uint8Array;
type Statement = { sql: string; params?: readonly Binding[] };

function rollbackTraceMigration({ db, error }: { db: Database.Database; error: unknown }): never {
    try { if (db.inTransaction) db.exec('ROLLBACK'); }
    catch (rollbackError) { throw new AggregateError([error, rollbackError], 'Could not roll back trace migration'); }
    throw error;
}

/** The provider owns its connection. Explicit transactions allow its asynchronous migration callback. */
function traceOpener({ openSqlite, appDb }: { openSqlite: OpenSqlite; appDb: string }) {
    return ({ path }: { path: string }) => {
        if (sameDatabaseFile({ path, appDb })) throw new Error('The trace path must be separate from the application database');
        const db = openSqlite({ path });
        return {
            exec: ({ sql }: { sql: string }) => { db.exec(sql); },
            run: ({ sql, params = [] }: Statement) => Number(db.prepare(sql).run(...params).changes),
            query: ({ sql, params = [] }: Statement) => db.prepare<Binding[], Record<string, unknown>>(sql).all(...params),
            async transaction<T>({ work }: { work: () => T | Promise<T> }) {
                db.exec('BEGIN IMMEDIATE');
                try {
                    const value = await work();
                    db.exec('COMMIT');
                    return value;
                } catch (error) { rollbackTraceMigration({ db, error }); }
            },
            close() { if (db.open) db.close(); },
        };
    };
}

const pluginId = 'observability-sqlite-trace';
const providerId = 'sqlite_trace';
const entryName = 'server/index.mjs';
const provider = z.object({ contract: z.enum(['ai_trace', 'observability']), id: z.literal(providerId), contractVersion: z.literal(1) });
const manifestSchema = z.object({
    id: z.literal(pluginId), name: tag, version: tag, sdkRange: tag, engine: z.literal(1), tier: z.literal('tier-3'),
    capabilities: z.tuple([z.literal('providers.register')]), hooks: z.tuple([]), fields: z.tuple([]),
    contributes: z.object({ providers: z.array(provider).length(2) }),
    integrity: z.object({ [entryName]: z.string().regex(/^sha256-[0-9a-f]{64}$/) }),
});
type Setup = (sdk: Pick<PluginSdk, 'providers'>) => void | Promise<void>;
const pluginModule = z.object({ default: z.object({ definition: z.object({
    setup: z.custom<Setup>(value => typeof value === 'function'),
}) }) });

async function sqliteTraceContributions({ loadModule }: { loadModule: LoadModule }) {
    const manifestPath = createRequire(import.meta.url).resolve('@jini-ai/provider-plugins/observability-sqlite-trace');
    const manifest = manifestSchema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')));
    const entry = join(dirname(manifestPath), entryName);
    const digest = 'sha256-' + createHash('sha256').update(readFileSync(entry)).digest('hex');
    if (digest !== manifest.integrity[entryName]) throw new Error(pluginId + ': server/index.mjs does not match its manifest digest');
    const plugin = pluginModule.parse(await loadModule({ moduleUrl: pathToFileURL(entry).href })).default;
    const capture = createPluginContributionCapture({ manifest });
    await plugin.definition.setup({ providers: capture.providers });
    const registry = createPluginContributionRegistry({});
    // The headless plugin claims only providers. Sealing never creates a tool or invocation SDK.
    registry.replace({ contributions: capture.seal({ sdk: {} as PluginSdk }) });
    return { registry, version: manifest.version };
}

function hasMethods({ port, methods }: { port: unknown; methods: readonly string[] }): boolean {
    return typeof port === 'object' && port !== null && methods.every(name => typeof Reflect.get(port, name) === 'function');
}

function gitCommit({ projectRoot }: { projectRoot: string }): string {
    try {
        return execFileSync('git', ['rev-parse', 'HEAD'], {
            cwd: projectRoot, encoding: 'utf8', timeout: 1000, stdio: ['ignore', 'pipe', 'ignore'],
        }).trim();
    } catch { return 'unknown'; }
}

type TraceInput = NonNullable<Extract<ReturnType<typeof traceConfiguration>, { ok: true }>['value']>;

interface SqliteTrace {
    tracker: Tracker; assistant: AssistantTraceHost; dispose(): Promise<void>;
}

type TraceBinding = {
    config?: TraceInput; openSqlite: OpenSqlite; loadModule?: LoadModule; appDb: string; projectRoot: string; clock: ClockPort;
    env: Readonly<Record<string, string | undefined>>; ownerToken: string; sessionTokens: readonly string[];
};

/** A development trace that cannot start stops the boot. The always-on log never does. */
export async function bindSqliteTrace(required: TraceBinding): Promise<SqliteTrace | undefined> {
    if (!required.config) return;
    if (required.config.capture !== 'metadata') return openSqliteTrace({ ...required, config: required.config });
    return openSqliteTrace({ ...required, config: required.config }).catch(error => {
        createConsoleLogger({ prefix: '[sqlite trace]' }).warn({ message: 'The local trace log could not start' }, { error });
        return undefined;
    });
}

/** Jini's store keeps error messages and stacks in every capture mode; the always-on log keeps the error's type only. */
export function withoutErrorText({ port }: { port: ObservabilityPort }): ObservabilityPort {
    return { ...port, reportError: ({ error, context }) => {
        const bare = new Error(error instanceof Error ? error.name : 'Error');
        delete bare.stack;
        return port.reportError({ error: bare, context });
    } };
}

async function openSqliteTrace(required: TraceBinding & { config: TraceInput }): Promise<SqliteTrace> {
    const exactSecrets = serverFailureSecrets(required);
    if (!required.loadModule) throw new Error('SQLite tracing needs the server plugin loader');
    const { registry, version } = await sqliteTraceContributions({ loadModule: required.loadModule });
    const logger = createConsoleLogger({ prefix: '[sqlite trace]' });
    const onFailure = ({ error }: { error: unknown }) => logger.warn({ message: 'SQLite trace provider failed' }, { error });
    const providerHost = createPluginProviderHost({ contributions: registry, contracts: [
        { contract: 'ai_trace', validate: ({ provider }) => hasMethods({ port: provider, methods: ['record', 'flush', 'shutdown'] }) ? undefined : 'expected an AI trace sink' },
        { contract: 'observability', validate: ({ provider }) => hasMethods({ port: provider, methods: ['trackOperation', 'trackRequest', 'trackAgentRun', 'trackDbQuery', 'trackOutboundCall', 'metric', 'reportError'] }) ? undefined : 'expected an observability port' },
    ] }, { onError: onFailure });
    const open = traceOpener(required);
    const { path, scenario, commit = gitCommit(required), capture } = required.config;
    const codesOnly = capture === 'metadata';
    const input = { path, app: 'open-marketing', scenario, commit, ...(codesOnly ? metadataLimits : {}) };
    const factoryOptions = { open, exactSecrets, onFailure };
    let ai: PluginProviderLease | undefined;
    let obs: PluginProviderLease | undefined;
    async function dispose() {
        await Promise.allSettled([ai?.dispose({}), obs?.dispose({})]);
        await providerHost.dispose({});
    }
    try {
        ai = await providerHost.initialize({ contract: 'ai_trace', id: providerId, input }, { factoryOptions });
        obs = await providerHost.initialize({ contract: 'observability', id: providerId, input }, { factoryOptions });
        if (!ai || !obs) throw new Error('SQLite trace provider leases unavailable');
        const sink = ai.port as AiTraceSink;
        const provider = obs.port as ObservabilityPort;
        const observability = codesOnly ? withoutErrorText({ port: provider }) : provider;
        const reporter = createErrorReporter({
            ids: { newId: () => mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') }) },
            clock: { nowMs: () => required.clock.now({}) }, logger, catalog: createErrorCatalog({ sentences: [], scopes: [] }),
            versions: { app: commit, jini: version }, observability,
        }, { redaction: { exactSecrets } });
        const tracker = createTracker({ observability });
        const assistant = createAssistantTrace({ ...required, codesOnly, exactSecrets, sink, observability, reporter, onFailure });
        return { tracker, assistant, dispose };
    } catch (error) {
        await dispose();
        throw error;
    }
}
