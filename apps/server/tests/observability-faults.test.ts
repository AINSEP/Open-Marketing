/** What the Observability reads answer for faults seen in real use: crashes, browser errors, releases,
 * process load and errors that must stay apart. */
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterEach, expect, it, vi } from 'vitest';
import { createAgentCrashRecorder, keepDesktopCrashes } from '../src/composition/crash-channel.js';
import { bindObservability } from '../src/composition/observability.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { keepError, keepPageError } from '../src/observability/errors.js';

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
