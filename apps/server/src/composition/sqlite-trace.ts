import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync, realpathSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import Database from 'better-sqlite3';
import { z } from 'zod';
import type { Tracker } from '@jini-ai/core/contracts/site/diagnostics-observability';
import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { createErrorCatalog } from '@jini-ai/core/errors/catalog';
import { mintToolErrorId } from '@jini-ai/core/errors/error-id';
import { createErrorReporter } from '@jini-ai/core/errors/reporter';
import { createConsoleLogger } from '@jini-ai/core/primitives';
import { combineObservabilityPorts } from '@jini-ai/observability';
import { createTracker } from '@jini-ai/observability/node';
import { maskedErrors } from '../observability/error-text.js';
import { forLocalStore } from '../observability/local-store.js';
import { createSpanOverrides, type SpanOverrides } from '../observability/span-overrides.js';
import { runStageRecorder } from '../observability/timing.js';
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

// The always-on local log: names, timing, codes and masked error text, pruned by age and size.
const defaultMaxAgeMs = 60 * 24 * 60 * 60 * 1000;
const traceSizeLimit = 250 * 1024 * 1024;

export function traceRetentionLimits({ capture, traceMaxAgeMs }: { capture: 'metadata' | 'full'; traceMaxAgeMs?: number | null }) {
    const maxAgeMs = traceMaxAgeMs === undefined && capture === 'metadata' ? defaultMaxAgeMs : traceMaxAgeMs;
    return maxAgeMs == null ? {} : { maxAgeMs, maxBytes: traceSizeLimit };
}

/** This process's memory on a fixed beat, kept by the AI trace store beside its spans. */
export const memorySampling = { role: 'daemon', activeIntervalMs: 30_000, idleIntervalMs: 30_000 } as const;

export function traceConfiguration({ env, appDb }: { env: Readonly<Record<string, string | undefined>>; appDb: string }) {
    if (env.OM_TRACE === 'off') return { ok: true as const, value: undefined };
    // Full capture stays limited to development and test. Metadata capture is safe for any launch.
    const allowed = env.NODE_ENV === 'development' || env.NODE_ENV === 'test' || env.OM_TRACE_CAPTURE === 'metadata';
    if (!allowed || env.OM_TRACE_PATH === undefined) return { ok: true as const, value: defaultTrace({ env, appDb }) };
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

/** Timing is recorded on every launch, beside the app database. Test runs record only where they ask to. */
function defaultTrace({ env, appDb }: { env: Readonly<Record<string, string | undefined>>; appDb: string }) {
    if (env.NODE_ENV === 'test' || env.VITEST !== undefined) return undefined;
    return { path: join(dirname(appDb), 'observability.sqlite'), scenario: 'default', commit: 'release', capture: 'metadata' as const };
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

function sqliteTraceContributions({ loadModule }: { loadModule: LoadModule }) {
    return providerContributions({ loadModule, id: pluginId, schema: manifestSchema });
}

/** One bundled Jini provider plugin, admitted only when its entry matches the manifest digest. */
export async function providerContributions<Manifest extends { version: string; integrity: Readonly<Record<string, string>> }>(
    required: { loadModule: LoadModule; id: string; schema: z.ZodType<Manifest> }) {
    const manifestPath = createRequire(import.meta.url).resolve('@jini-ai/provider-plugins/' + required.id);
    const manifest = required.schema.parse(JSON.parse(readFileSync(manifestPath, 'utf8')));
    const entry = join(dirname(manifestPath), entryName);
    const digest = 'sha256-' + createHash('sha256').update(readFileSync(entry)).digest('hex');
    if (digest !== manifest.integrity[entryName]) throw new Error(required.id + ': server/index.mjs does not match its manifest digest');
    const plugin = pluginModule.parse(await required.loadModule({ moduleUrl: pathToFileURL(entry).href })).default;
    const capture = createPluginContributionCapture({ manifest: manifest as unknown as Parameters<typeof createPluginContributionCapture>[0]['manifest'] });
    await plugin.definition.setup({ providers: capture.providers });
    const registry = createPluginContributionRegistry({});
    // The headless plugin claims only providers. Sealing never creates a tool or invocation SDK.
    registry.replace({ contributions: capture.seal({ sdk: {} as PluginSdk }) });
    return { registry, version: manifest.version, manifest };
}

export function hasMethods({ port, methods }: { port: unknown; methods: readonly string[] }): boolean {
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
    /** The local store itself, for spans recorded with their own ids and times. */
    local: { port: ObservabilityPort; overrides: SpanOverrides; path: string; failedAt(): number | null };
}

type TraceBinding = {
    config?: TraceInput; traceMaxAgeMs?: number | null; openSqlite: OpenSqlite; loadModule?: LoadModule; appDb: string; projectRoot: string; clock: ClockPort;
    env: Readonly<Record<string, string | undefined>>; ownerToken: string; sessionTokens: readonly string[];
    /** Further sinks that receive the same spans as the local store. */
    fanOut?: readonly ObservabilityPort[];
};

/** A failing sink is skipped; the others and the request carry on. */
export function fanOut({ local, others = [] }: { local: ObservabilityPort; others?: readonly ObservabilityPort[] }): ObservabilityPort {
    return others.length ? combineObservabilityPorts({ ports: [local, ...others] }) : local;
}

/** A development trace that cannot start stops the boot. The always-on log never does. */
export async function bindSqliteTrace(required: TraceBinding): Promise<SqliteTrace | undefined> {
    if (!required.config) return;
    if (required.config.capture !== 'metadata') return openSqliteTrace({ ...required, config: required.config });
    return openSqliteTrace({ ...required, config: required.config }).catch(error => {
        createConsoleLogger({ prefix: '[sqlite trace]' }).warn({ message: 'The local trace log could not start' }, { error });
        return undefined;
    });
}

/** A trace path may name a new or empty file, or an earlier trace. Any other file is refused, read-only, so it stays as it was. */
function assertTraceDestination({ path }: { path: string }): void {
    if (!fileIdentity({ path })?.size) return;
    let tables: unknown[];
    try {
        const db = new Database(path, { readonly: true, fileMustExist: true });
        try { tables = db.prepare('SELECT name FROM sqlite_master').pluck().all(); }
        finally { db.close(); }
    } catch (error) { throw new Error('OM_TRACE_PATH could not be read as a trace file; choose a new file', { cause: error }); }
    if (tables.length && !['spans', 'tool_calls'].every(table => tables.includes(table)))
        throw new Error('OM_TRACE_PATH names a database that is not a trace file; choose a new or empty file');
}

/** The provider's codes for a failure that drops records; retention and close failures drop none. */
function lostRecords({ error }: { error: unknown }): boolean {
    return error instanceof Error && /^sqlite_trace_(open|migration|launch|batch)_failed$/.test(String(Reflect.get(error, 'code')));
}

type IncidentLogger = Parameters<typeof createErrorReporter>[0]['logger'];

/** A host may collect the server log, so an incident line has its id, step and class. The masked text is in the store. */
export function incidentLog({ logger }: { logger: IncidentLogger }): IncidentLogger {
    const textless = ({ meta = {} }: { meta?: Record<string, unknown> } = {}) => ({
        meta: Object.fromEntries(Object.entries(meta).filter(([key]) => key !== 'diagnostic')) });
    return { warn: (line, optional) => { logger.warn(line, textless(optional)); },
        error: (line, optional) => { logger.error(line, textless(optional)); } };
}

async function openSqliteTrace(required: TraceBinding & { config: TraceInput }): Promise<SqliteTrace> {
    assertTraceDestination(required.config);
    const exactSecrets = serverFailureSecrets(required);
    if (!required.loadModule) throw new Error('SQLite tracing needs the server plugin loader');
    const { registry, version } = await sqliteTraceContributions({ loadModule: required.loadModule });
    const logger = createConsoleLogger({ prefix: '[sqlite trace]' });
    let failedAt: number | null = null;
    const onFailure = ({ error }: { error: unknown }) => {
        if (lostRecords({ error })) failedAt = required.clock.now({});
        logger.warn({ message: 'SQLite trace provider failed' }, { error });
    };
    const providerHost = createPluginProviderHost({ contributions: registry, contracts: [
        { contract: 'ai_trace', validate: ({ provider }) => hasMethods({ port: provider, methods: ['record', 'flush', 'shutdown'] }) ? undefined : 'expected an AI trace sink' },
        { contract: 'observability', validate: ({ provider }) => hasMethods({ port: provider, methods: ['trackOperation', 'trackRequest', 'trackAgentRun', 'trackDbQuery', 'trackOutboundCall', 'metric', 'reportError'] }) ? undefined : 'expected an observability port' },
    ] }, { onError: onFailure });
    const open = traceOpener(required);
    const { path, scenario, commit = gitCommit(required), capture } = required.config;
    // `maskedErrors` below has already masked the text, so the store is asked to keep it.
    const input = { path, app: 'open-marketing', scenario, commit, errorText: 'redacted', capture, ...traceRetentionLimits({ capture, traceMaxAgeMs: required.traceMaxAgeMs }) };
    const factoryOptions = { open, exactSecrets, onFailure };
    const overrides = createSpanOverrides({ now: () => required.clock.now({}) });
    let ai: PluginProviderLease | undefined;
    let obs: PluginProviderLease | undefined;
    async function dispose() {
        await Promise.allSettled([ai?.dispose({}), obs?.dispose({})]);
        await providerHost.dispose({});
    }
    try {
        ai = await providerHost.initialize({ contract: 'ai_trace', id: providerId, input },
            { factoryOptions: { ...factoryOptions, resourceSampling: memorySampling } });
        obs = await providerHost.initialize({ contract: 'observability', id: providerId, input },
            { factoryOptions: { ...factoryOptions, ...overrides.factoryOptions } });
        if (!ai || !obs) throw new Error('SQLite trace provider leases unavailable');
        const sink = ai.port as AiTraceSink;
        const provider = obs.port as ObservabilityPort;
        const local = maskedErrors({ port: forLocalStore({ port: provider }) }, { exactSecrets });
        const observability = fanOut({ local, others: required.fanOut });
        const reporter = createErrorReporter({
            ids: { newId: () => mintToolErrorId({ randomHex: ({ bytes }) => randomBytes(bytes).toString('hex') }) },
            clock: { nowMs: () => required.clock.now({}) }, logger: incidentLog({ logger }), catalog: createErrorCatalog({ sentences: [], scopes: [] }),
            versions: { app: commit, jini: version }, observability,
        }, { redaction: { exactSecrets } });
        const tracker = createTracker({ observability });
        const assistant = createAssistantTrace({ ...required, exactSecrets, sink, observability, reporter, onFailure,
            recordStage: runStageRecorder({ port: local, overrides }) });
        return { tracker, assistant, dispose, local: { port: local, overrides, path: resolve(path), failedAt: () => failedAt } };
    } catch (error) {
        await dispose();
        throw error;
    }
}
