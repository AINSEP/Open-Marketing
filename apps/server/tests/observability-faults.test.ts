/** What the Observability reads answer for faults seen in real use: crashes, browser errors, releases,
 * process load and errors that must stay apart. */
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentCrashRecorder, keepDesktopCrashes } from '../src/composition/crash-channel.js';
import { bindObservability } from '../src/composition/observability.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { keepError, keepPageError } from '../src/observability/errors.js';
import type { CallContext } from '@open-marketing/contracts';
import { createSqlJobRepo } from '@open-marketing/jobs';
import Database from 'better-sqlite3';
import { alertEvaluationJob } from '../src/alerts/index.js';
import { bindServerDatabase } from '../src/composition/database.js';
import { loadMigrations, migrateConnectorVault } from '../src/composition/migrations.js';
import { formRetryPolicy } from '../src/composition/forms.js';
import { createRoutineRuns } from '../src/composition/routine-runs.js';
import { createFormWorkers } from '../src/composition/workers.js';
import { timedRoutine } from '../src/observability/jobs.js';
import { explainFailure } from '../src/observability/reader.js';
import { runMigrations } from '../src/platform/jini-compat/db/src/index.js';
import type { OwnerRunPort } from '../src/ports.js';
import { createRecentEvents } from '../src/recent-events.js';
import { bindOwnerLanguage } from '../src/owner-language.js';
import { createModelDirectory } from '../src/model-catalog.js';
import { installedProvider } from './model-provider.fixture.js';
import { timeDatabase } from '../src/observability/database-timing.js';
import { withRouteFaults } from '../src/composition/route-faults.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { vi.useRealTimers(); for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

async function directory() {
    const path = await mkdtemp(join(tmpdir(), 'om-faults-'));
    cleanups.push(() => rm(path, { recursive: true, force: true }));
    return path;
}

async function observe({ root, version = '1.0.0', agentUsage }: { root: string; version?: string;
    agentUsage?: () => Promise<{ pid: number; rssBytes: number; cpuPercent: number | null } | undefined> }) {
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const io = createNodeBootIo({ projectRoot, studioRoot: root, ready() {} });
    const observability = await bindObservability({ config: { path: join(root, 'observability.sqlite'), scenario: 'default', commit: 'release', capture: 'metadata' },
        openSqlite: io.openSqlite, loadModule: io.loadPluginModule, appDb: join(root, 'app.sqlite'), projectRoot,
        clock: { now: () => Date.now() }, env: { OM_APP_VERSION: version }, ownerToken: 'o'.repeat(32), sessionTokens: [], ...(agentUsage && { agentUsage }) });
    cleanups.push(() => observability.dispose());
    const read = async ({ path, query = {} }: { path: string; query?: Record<string, string> }) => {
        const response = await observability.service.readDiagnostics!({ request: { method: 'GET', path: '/api/observability/data' + path, query } });
        return { status: response!.status, body: response!.body as { rows: Record<string, unknown>[]; error: { code: string; message: string } } & Record<string, never> };
    };
    const rows = async (required: { path: string; query?: Record<string, string> }) => (await read(required)).body.rows;
    return { observability, read, rows };
}
const until = ({ check }: { check: () => Promise<void> }) => vi.waitFor(check, { timeout: 20000, interval: 100 });

it('lists a killed agent and a lost window as crashes, naming the process and why, not as server errors', async () => {
    const root = await directory();
    const { observability, rows } = await observe({ root });
    createAgentCrashRecorder({ stateRoot: root, clock: { now: () => Date.now() }, crashes: observability.crashes, local: observability.localPort })
        ({ reason: 'SIGKILL', exitCode: null });
    let deliver: (input: { message: unknown }) => void = () => {};
    keepDesktopCrashes({ crashes: observability.crashes, port: observability.localPort!,
        channel: { send() {}, onMessage: ({ listener }) => { deliver = listener; return () => {}; } } });
    deliver({ message: { om: 'crash', t: 'renderer', reason: 'oom', exitCode: 9 } });
    await until({ check: async () => { expect(await rows({ path: '/crashes' })).toHaveLength(2); } });
    expect(await rows({ path: '/crashes' })).toEqual(expect.arrayContaining([
        expect.objectContaining({ role: 'agent', reason: 'SIGKILL', appVersion: '1.0.0' }),
        expect.objectContaining({ role: 'renderer', reason: 'oom', exitCode: 9 })]));
    expect((await rows({ path: '/errors' })).filter(row => String(row.message).includes('ProcessGone') && row.origin !== 'crash')).toEqual([]);
});

it('reads a browser error as a browser error and keeps its masked message', async () => {
    const root = await directory();
    const { observability, rows } = await observe({ root });
    keepPageError({ port: observability.port, event: { kind: 'error', name: 'studio.uncaught_error', at: Date.now(), screen: 'observability',
        errorCode: 'uncaught_error', errorName: 'TypeError', location: 'index.js:4:9', errorMessage: 'no user person@example.test in list' } });
    keepPageError({ port: observability.port, event: { kind: 'error', name: 'studio.uncaught_error', at: Date.now(), screen: 'observability',
        errorCode: 'unhandled_rejection', errorName: 'RangeError', location: 'index.js:9:1' } });
    await until({ check: async () => { expect(await rows({ path: '/errors', query: { origins: 'page,window' } })).toHaveLength(2); } });
    const messages = (await rows({ path: '/errors', query: { origins: 'page,window' } })).map(row => row.message).sort();
    expect(messages).toEqual(['observability: RangeError at index.js:9:1', 'observability: no user [REDACTED:email] in list']);
    expect(await rows({ path: '/errors', query: { excludeOrigins: 'page,window' } })).toEqual([]);
});

it('compares two releases by app version and explains a missing or identical pair', async () => {
    const root = await directory();
    const script = fileURLToPath(new URL('./observe-release.fixture.ts', import.meta.url));
    for (const version of ['1.0.0', '2.0.0']) await promisify(execFile)(process.execPath, ['--import', 'tsx', script, root, version], { timeout: 30000 });
    const { read } = await observe({ root, version: '3.0.0' });
    const versions = await read({ path: '/versions' });
    expect(versions.status).toBe(200);
    expect(versions.body.rows.map(row => row.appVersion)).toEqual(['2.0.0', '1.0.0']);
    const compare = (query: Record<string, string>) => read({ path: '/versions/comparison', query: { releaseKind: 'version', ...query } });
    const invalid = await compare({ baseline: '1.0.0', candidate: '2.0.0', since: '20', until: '10' });
    expect.soft(invalid).toMatchObject({ status: 400, body: { error: { message: expect.stringMatching(/time range/i) } } });
    const commits = await read({ path: '/commits' });
    expect.soft(commits).toMatchObject({ status: 200, body: { rows: [{ commit: 'release' }], truncated: false } });
    const compared = await compare({ baseline: '1.0.0', candidate: '2.0.0' });
    expect(compared.status).toBe(200);
    expect(compared.body).toMatchObject({ baseline: { timingCount: expect.any(Number) } });
    for (const side of ['baseline', 'candidate'] as const) expect((compared.body as unknown as Record<string, { timingCount: number }>)[side]!.timingCount).toBeGreaterThan(0);
    const refusedPairs: Record<string, string>[] = [{ baseline: '1.0.0', candidate: '1.0.0' }, { baseline: '1.0.0' }];
    for (const query of refusedPairs) {
        const refused = await compare(query);
        expect(refused).toMatchObject({ status: 400, body: { error: { code: 'invalid_input', message: 'Enter two different app versions to compare.' } } });
    }
});

it('records processor share and machine load for the server and a running agent', async () => {
    const root = await directory();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { rows } = await observe({ root, agentUsage: async () => ({ pid: 4242, rssBytes: 2048, cpuPercent: 150 }) });
    await vi.advanceTimersByTimeAsync(65_000);
    vi.useRealTimers();
    await until({ check: async () => { expect((await rows({ path: '/resources/samples' })).filter(row => row.role === 'agent').length).toBeGreaterThan(0); } });
    const samples = await rows({ path: '/resources/samples' });
    expect(samples.find(row => row.role === 'agent')).toMatchObject({ pid: 4242, rss: 2048, cpuCores: 1.5 });
    const server = samples.filter(row => row.role === 'daemon');
    expect(server.some(row => typeof row.cpuCores === 'number')).toBe(true);
    if (process.platform !== 'win32') expect(samples.every(row => typeof row.machineLoad1 === 'number')).toBe(true);
});

it('groups thrown errors by where they were thrown, not only by the operation that saw them', async () => {
    const root = await directory();
    const { observability, rows } = await observe({ root });
    function readingFailed() { return new TypeError('read failed'); }
    function writingFailed() { return new TypeError('write failed'); }
    for (const error of [readingFailed(), writingFailed()]) keepError({ port: observability.port, operation: 'job.run', error });
    await until({ check: async () => { expect(await rows({ path: '/errors' })).toHaveLength(2); } });
});

it('keeps distinct messages apart when the class and operation match and there is no stack', async () => {
    const root = await directory();
    const { observability, rows } = await observe({ root });
    for (const message of ['read failed', 'write failed', 'read failed']) {
        const error = Object.assign(new TypeError(message), { stack: undefined });
        keepError({ port: observability.port, operation: 'job.run', error });
    }
    await until({ check: async () => {
        expect(await rows({ path: '/errors' })).toEqual(expect.arrayContaining([
            expect.objectContaining({ message: 'read failed', count: 2 }),
            expect.objectContaining({ message: 'write failed', count: 1 }),
        ]));
    } });
});

type Fixture = Awaited<ReturnType<typeof observe>>;
const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'fixture', traceId: 'fixture' };
const scope = context.scope;
const email = 'person@example.test';

/** The server's own tables, with the timing the running server puts on its handle. */
async function appDatabase({ observability }: Fixture) {
    const native = new Database(':memory:');
    cleanups.push(async () => native.close());
    timeDatabase({ native, sink: observability.timing.query, reporter: observability.reporter });
    const database = bindServerDatabase({ native, context, observer: { observe() {} } });
    await migrateConnectorVault({ kernel: database.kernel, clock: { now: Date.now } });
    await runMigrations({ pool: database.pool, migrations: await loadMigrations({ readSql: ({ path }) => readFile(new URL('../../../' + path, import.meta.url), 'utf8') }) });
    return { native, database };
}

/** The workspace language is saved and read by the code the server uses, over a table that has changed under it. */
async function databaseFaults({ fixture, native, database }: Awaited<ReturnType<typeof appDatabase>> & { fixture: Fixture }) {
    const language = bindOwnerLanguage({ db: database.workspace, reporter: fixture.observability.reporter });
    expect(await language.write({ scope, locale: 'en' })).toMatchObject({ ok: true });
    expect(await language.read({ scope })).toEqual({ ok: true, value: 'en' });
    expect(() => native.prepare('INSERT INTO om_owner_settings(owner_id, workspace_id, key, value_json) SELECT owner_id, workspace_id, key, ? FROM om_owner_settings')
        .run(JSON.stringify(email))).toThrow(/UNIQUE/);
    native.exec('ALTER TABLE om_owner_settings RENAME COLUMN value_json TO renamed');
    expect((await language.read({ scope })).ok).toBe(false);
    native.exec('DROP TABLE om_owner_settings');
    expect((await language.write({ scope, locale: 'en' })).ok).toBe(false);
}

async function modelFault({ observability }: Fixture) {
    let now = 0;
    const directory = createModelDirectory({ now: () => now, reporter: observability.reporter,
        integrations: { access: vi.fn().mockResolvedValue({ ok: true, value: { accessToken: 'fixture-token' } }) },
        lookup: vi.fn().mockResolvedValueOnce([{ id: 'old', label: 'Old', efforts: [] }]).mockRejectedValue(new TypeError('no answer for ' + email)) });
    const input = { context, pluginId: 'openai', connectionId: 'one', declaration: installedProvider({ provider: 'openai' }) };
    await directory.read(input);
    now = 300_000;
    expect(await directory.read(input)).toMatchObject([{ id: 'old' }]);
}

/** A queued weekly report that is not due, run by the server's worker from its real outbox. */
async function workerFault({ fixture, database }: Pick<Awaited<ReturnType<typeof appDatabase>>, 'database'> & { fixture: Fixture }) {
    const clock = { now: Date.now };
    let sequence = 0;
    const ids = { next: () => 'fault-' + String(++sequence).padStart(4, '0') };
    const worker = createFormWorkers({ context, clock, ids, observer: { observe() {} }, unit: database.unit, jobSpan: fixture.observability.timing.job,
        forms: { async accept() { throw new Error('Unexpected submission'); } }, schedule() { throw new Error('Unexpected worker scheduling'); },
        alerts: { async sources() { throw new Error('Unexpected sources'); } } });
    const job = alertEvaluationJob({ context, slot: 4_000_000_000 });
    expect(await createSqlJobRepo({ database: database.unit, clock, ids, retryPolicy: formRetryPolicy }).enqueue({ context, job })).toMatchObject({ ok: true });
    expect(await worker.processOne()).toMatchObject({ kind: 'completed' });
    await worker.stop({});
}

/** A scheduled assistant run the scheduler stopped. */
async function scheduledRunFault({ fixture, database }: Pick<Awaited<ReturnType<typeof appDatabase>>, 'database'> & { fixture: Fixture }) {
    const { timing, reporter } = fixture.observability;
    const stopping = new AbortController();
    const runs = { start: async () => ({ ok: true, value: { runId: 'run', status: 'pending', conversationId: 'chat' } }),
        events: async () => { stopping.abort(Object.assign(new Error('lease moved for ' + email), { cancelSource: 'lease_lost' })); return { ok: true, value: { runId: 'run', status: 'running', events: [] } }; },
        cancel: async () => ({ ok: true, value: {} }) } as unknown as OwnerRunPort;
    const agent = createRoutineRuns({ runs, context, unit: database.unit, reporter, clock: { now: Date.now }, ids: { next: () => 'routine-notice' } });
    const handler = timedRoutine({ handler: { kind: 'agent-run', start: agent.start } as never }, { job: timing.job });
    await handler.start({ routine: { id: 'daily', name: 'Daily' }, runId: 'routine-fixture', input: { prompt: 'Check', notifyWhen: 'always' }, catchUp: false, slotAt: null,
        signal: stopping.signal } as never).completion;
}

const requestFaults = async ({ observability: { timing, port, localPort } }: Fixture) => {
    const request = { method: 'GET' as const, path: '/api/assistant/settings' };
    const fault = withRouteFaults({ handle: vi.fn(), faults: new Map([['http.modelCatalog', 'unavailable']]) });
    await timing.request({ request, run: () => fault(request) });
    await timing.request({ request: { method: 'POST', path: '/api/runs/fixture/navigation' }, run: async () => ({ status: 403, rule: 'sandbox_navigation', body: {} }) });
    const events = createRecentEvents({}, { captured: ({ event }) => keepPageError({ port, local: localPort, event }) });
    events.capture({ event: { kind: 'error', name: 'studio.uncaught_error', at: Date.now(), screen: 'observability',
        errorCode: 'unhandled_rejection', errorName: 'RangeError', location: 'index.js:9:1' } });
};

it('explains planted failures of the server\'s own work from saved records alone', async () => {
    const root = await directory();
    const fixture = await observe({ root });
    const app = await appDatabase(fixture);
    const { database } = app;
    await fixture.observability.timing.request({ request: { method: 'POST', path: '/api/workspace/language' }, run: async () => {
        await databaseFaults({ fixture, ...app });
        await modelFault(fixture);
        return { status: 200, body: {} };
    } });
    await requestFaults(fixture);
    await workerFault({ fixture, database });
    await scheduledRunFault({ fixture, database });
    await fixture.observability.dispose();

    const path = join(root, 'observability.sqlite');
    const db = new Database(path, { readonly: true });
    const traces = db.prepare<[], { trace_id: string }>('SELECT trace_id FROM errors WHERE trace_id IS NOT NULL GROUP BY trace_id ORDER BY min(occurred_at)').all();
    const jobId = db.prepare<[], { job_id: string }>("SELECT job_id FROM job_runs WHERE name='alerts.evaluate'").get()!.job_id;
    expect(JSON.stringify([db.prepare('SELECT * FROM errors').all(), db.prepare('SELECT * FROM spans').all()])).not.toContain(email);
    // A browser's error belongs to no server trace.
    expect(db.prepare('SELECT message FROM errors WHERE trace_id IS NULL').all()).toEqual([{ message: 'observability: RangeError at index.js:9:1' }]);
    db.close();
    const explained = traces.map(({ trace_id: trace }) => explainFailure({ path, trace })).join('\n');
    for (const cause of ['SQLITE_CONSTRAINT_PRIMARYKEY run: UNIQUE constraint failed: om_owner_settings.owner_id, om_owner_settings.workspace_id, om_owner_settings.key',
        'prepare: no such column: value_json', 'transaction_failed read: ', 'prepare: no such table: om_owner_settings', 'transaction_failed write: ', 'list failed, stale fallback: no answer for [REDACTED:email]',
        'Fault injected by OM_FAULT', 'sandbox_navigation', 'Evaluation is not due', 'lease_lost: lease moved for [REDACTED:email]']) expect.soft(explained).toContain(cause);
    expect(explained).toMatch(/recovered +db.language/);
    expect(explained).toMatch(/cancelled +job.run[\s\S]*canceled +agent-run attempt 1/);

    const entry = fileURLToPath(new URL('../src/cli/explain-failure.ts', import.meta.url));
    const cli = async ({ args }: { args: string[] }) => (await promisify(execFile)(process.execPath, ['--import', 'tsx', entry, path, ...args])).stdout;
    const [job, run] = await Promise.all([cli({ args: ['--job', jobId] }), cli({ args: ['--run', 'routine-fixture'] })]);
    expect(job).toMatch(/final failure +job.run alerts.evaluate.*Evaluation is not due/);
    expect(job).toMatch(/failed attempt +alerts.evaluate attempt 1 +invalid_input/);
    expect(run).toContain('lease_lost');
}, 30_000);
