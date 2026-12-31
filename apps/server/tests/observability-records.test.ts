/** Launch records, clean stops and clearing, against a booted server and its real local trace files. */
import { spawn, type ChildProcess } from 'node:child_process';
import { access, writeFile } from 'node:fs/promises';
import { hostname, homedir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, expect, it, vi } from 'vitest';
import { recordStopBy } from '../src/composition/crash-channel.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import * as fs from 'node:fs/promises';
import { createFixture } from './boot-fixture.js';

const cleanups: (() => Promise<unknown>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

type Fixture = Awaited<ReturnType<typeof createFixture>>;
async function fixtureRoot() {
    const fixture = await createFixture({});
    cleanups.push(() => fixture.close());
    return fixture;
}

function launches({ fixture }: { fixture: Fixture }) {
    const db = new Database(join(fixture.stateRoot, 'observability.sqlite'), { readonly: true, fileMustExist: true });
    try { return db.prepare('SELECT * FROM launches ORDER BY started_at').all() as Record<string, unknown>[]; }
    finally { db.close(); }
}

async function owner({ fixture, studioUrl }: { fixture: Fixture; studioUrl: string }) {
    const token = await readLocalOwner({ fs, stateRoot: fixture.stateRoot });
    if (!token.ok) throw new Error(token.error.message);
    const origin = new URL(studioUrl).origin;
    const headers = { authorization: 'Bearer ' + token.value.token, 'content-type': 'application/json' };
    const read = async (path: { path: string }) => (await fetch(origin + '/api/observability/data' + path.path, { headers })).json() as Promise<Record<string, unknown[]>>;
    return { origin, headers, read };
}

/** A real server process from source, as the desktop runs it (with its IPC channel). */
async function serve({ fixture, env }: { fixture: Fixture; env?: Record<string, string | undefined> }) {
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const inherited = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(VITEST|NODE_ENV|OM_)/.test(name)));
    const child = spawn(process.execPath, ['--import', 'tsx', join(projectRoot, 'apps/server/src/composition/serve.ts')], {
        cwd: projectRoot, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
        env: { ...inherited, OM_STATE_ROOT: fixture.stateRoot, OM_APP_VERSION: '9.9.9', OM_PORT: '0', ...env } });
    cleanups.push(async () => { child.kill('SIGKILL'); });
    let output = '';
    child.stderr!.on('data', chunk => { output += String(chunk); });
    await new Promise<void>((resolve, reject) => {
        child.stdout!.on('data', chunk => { output += String(chunk); if (output.includes('OM_READY ')) resolve(); });
        child.once('exit', code => reject(new Error('Server exited ' + code + ': ' + output.slice(-2000))));
    });
    return child;
}
const exited = ({ child }: { child: ChildProcess }) => new Promise<void>(resolve => { child.once('exit', () => resolve()); });
/** The launch row is queued, so wait until the file holds it. */
const recorded = ({ fixture }: { fixture: Fixture }) => vi.waitFor(() => { expect(launches({ fixture })).toHaveLength(1); }, { timeout: 20000 });

it('records one launch per server start with the app, system and computer, and no names or paths', async () => {
    const fixture = await fixtureRoot();
    const started = await fixture.start({ env: { OM_APP_VERSION: '1.2.3' } });
    if (!started.ok) throw new Error(started.error.message);
    await recorded({ fixture });
    await started.value.stop({});
    const [launch, ...others] = launches({ fixture });
    expect(others).toEqual([]);
    expect(launch).toMatchObject({ app_version: '1.2.3', commit: '1.2.3', role: 'daemon', arch: process.arch, os: process.platform,
        node_version: process.versions.node, electron_version: null, memory_bytes: expect.any(Number), stopped_at: expect.any(Number) });
    const text = JSON.stringify(launch);
    for (const secret of [hostname(), userInfo().username, homedir(), fixture.directory]) if (secret.length > 3) expect(text).not.toContain(secret);
});

it('links startup steps to the computer and version and times HTTP listener binding once', async () => {
    const fixture = await fixtureRoot();
    const started = await fixture.start({ env: { OM_APP_VERSION: '1.2.3' } });
    if (!started.ok) throw new Error(started.error.message);
    const { read } = await owner({ fixture, studioUrl: started.value.studioUrl });
    await recorded({ fixture });
    const launch = launches({ fixture })[0]!;
    const steps = await vi.waitFor(async () => {
        const page = await read({ path: '/startup?since=0&until=' + Date.now() });
        expect(page.rows).toContainEqual(expect.objectContaining({ name: 'readiness' }));
        return page.rows as Record<string, unknown>[];
    }, { timeout: 20000 });
    expect.soft(steps.filter(step => step.name === 'HTTP listener')).toHaveLength(1);
    for (const step of steps) expect(step).toMatchObject({ launchId: launch.launch_id,
        appVersion: '1.2.3', computerModel: launch.computer_model, os: process.platform, arch: process.arch });
});

it('groups desktop and server startup by launch and measures elapsed time including overlapping steps', async () => {
    const fixture = await fixtureRoot();
    // Jini's launch identity belongs to the process, so the first start needs its own process.
    const first = await serve({ fixture, env: { OM_APP_VERSION: '1.0' } });
    await recorded({ fixture });
    first.kill('SIGTERM');
    await exited({ child: first });
    fixture.advance({ milliseconds: Date.now() - fixture.clock.now({}) });
    const now = fixture.clock.now({});
    const second = await fixture.start({ env: { OM_APP_VERSION: '2.0', OM_DESKTOP_STARTUP: JSON.stringify({ startedAt: now - 123, endedAt: now }) } });
    if (!second.ok) throw new Error(second.error.message);
    const { read } = await owner({ fixture, studioUrl: second.value.studioUrl });
    const page = await vi.waitFor(async () => {
        const result = await read({ path: '/startup?limit=2000&since=0&until=' + Date.now() });
        expect((result.rows as Rows).filter(row => row.name === 'readiness')).toHaveLength(2);
        return result;
    }, { timeout: 20000 });
    expect(page.launches).toHaveLength(2);
    const groups = page.launches as { launchId: string; appVersion: string; totalMs: number; steps: Rows }[];
    expect(groups.map(group => group.appVersion)).toEqual(['2.0', '1.0']);
    expect(groups[0]!.steps).toContainEqual(expect.objectContaining({ role: 'main', durationMs: 123 }));
    for (const group of groups) expect(group.steps.every(step => step.launchId === group.launchId)).toBe(true);
    // Only the stopped process has flushed every queued step by the time of both reads.
    const { launchId, totalMs, steps } = groups[1]!;
    expect(totalMs).toBe(Math.max(...steps.map(step => Number(step.startedAt) + Number(step.durationMs))) - Math.min(...steps.map(step => Number(step.startedAt))));
    const limited = await read({ path: '/startup?appVersion=1.0&limit=1&since=0&until=' + Date.now() });
    expect(limited.rows).toHaveLength(1);
    expect(limited.launches).toMatchObject([{ launchId, totalMs, stepCount: steps.length }]);
}, 120000);
type Rows = Record<string, unknown>[];

it('stamps browser-mode timings with the app version and known commit', async () => {
    const fixture = await fixtureRoot();
    const { version } = JSON.parse(await fs.readFile(new URL('../../desktop/package.json', import.meta.url), 'utf8'));
    const commit = '1234567890abcdef1234567890abcdef12345678';
    const child = await serve({ fixture, env: { OM_SIGNIN_CHANNEL: 'launcher', OM_APP_VERSION: undefined, OM_TRACE_COMMIT: commit } });
    await recorded({ fixture });
    child.kill('SIGTERM');
    await exited({ child });
    expect(launches({ fixture })[0]).toMatchObject({ app_version: version, commit });
    const db = new Database(join(fixture.stateRoot, 'observability.sqlite'), { readonly: true });
    try {
        expect(db.prepare('SELECT DISTINCT s."commit", l.app_version FROM spans s JOIN launches l USING (launch_id)').all())
            .toEqual([{ commit, app_version: version }]);
    } finally { db.close(); }
}, 120000);

it.each(['SIGTERM', 'SIGINT', 'SIGHUP'] as const)('records a clean stop on %s', async signal => {
    const fixture = await fixtureRoot();
    const child = await serve({ fixture });
    await recorded({ fixture });
    child.kill(signal);
    await exited({ child });
    expect(launches({ fixture })[0]!.stopped_at).toEqual(expect.any(Number));
}, 120000);

it('records a clean stop when the desktop app asks over its channel', async () => {
    const fixture = await fixtureRoot();
    const child = await serve({ fixture, env: { OM_DESKTOP_PID: String(process.pid) } });
    await recorded({ fixture });
    child.send({ om: 'stop' });
    await exited({ child });
    expect(launches({ fixture })[0]!.stopped_at).toEqual(expect.any(Number));
}, 120000);

it('shows a killed server on the next start as a crash with its version and computer, filtered by version', async () => {
    const fixture = await fixtureRoot();
    const child = await serve({ fixture });
    await recorded({ fixture });
    child.kill('SIGKILL');
    await exited({ child });
    const started = await fixture.start({ env: { OM_APP_VERSION: '10.0.0' } });
    if (!started.ok) throw new Error(started.error.message);
    const { read } = await owner({ fixture, studioUrl: started.value.studioUrl });
    await vi.waitFor(async () => { expect((await read({ path: '/crashes?appVersion=9.9.9' })).rows).toHaveLength(1); }, { timeout: 20000 });
    expect((await read({ path: '/crashes?appVersion=9.9.9' })).rows![0]).toMatchObject({ appVersion: '9.9.9', role: 'daemon' });
    expect((await read({ path: '/crashes?appVersion=10.0.0' })).rows).toEqual([]);
    expect((await read({ path: '/errors?appVersion=10.0.0' })).rows).toEqual([]);
    expect(await read({ path: '/timings/launches?appVersion=9.9.9' })).toMatchObject({ launches: [{ appVersion: '9.9.9' }] });
}, 120000);

const rows = ({ file, table }: { file: string; table: string }) => {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try { return (db.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get() as { count: number }).count; }
    finally { db.close(); }
};

const newestEvent = ({ file }: { file: string }) => {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try { return (db.prepare('SELECT COALESCE(MAX(at), 0) AS at FROM product_events').get() as { at: number }).at; }
    finally { db.close(); }
};
const eventsUpTo = ({ file, at }: { file: string; at: number }) => {
    const db = new Database(file, { readonly: true, fileMustExist: true });
    try { return (db.prepare('SELECT COUNT(*) AS count FROM product_events WHERE at <= ?').get(at) as { count: number }).count; }
    finally { db.close(); }
};

/** The owner's browser signs in through the one-time link and keeps a cookie. */
async function signIn({ studioUrl }: { studioUrl: string }) {
    const signedIn = await fetch(studioUrl, { redirect: 'manual' });
    return { origin: new URL(studioUrl).origin, cookie: signedIn.headers.get('set-cookie')!.split(';')[0]!, 'content-type': 'application/json' };
}

/** A server with recorded spans, errors, usage events and old crash files. */
async function recordedServer() {
    const fixture = await fixtureRoot();
    const started = await fixture.start({ env: { OM_APP_VERSION: '1.2.3' } });
    if (!started.ok) throw new Error(started.error.message);
    const session = await owner({ fixture, studioUrl: started.value.studioUrl });
    const trace = join(fixture.stateRoot, 'observability.sqlite');
    const usage = join(fixture.stateRoot, 'product-usage.sqlite');
    for (const name of ['server-crash.json', 'agent-crash.json']) await writeFile(join(fixture.stateRoot, name), '{}');
    started.value.observability.reportError({ error: new Error('Recorded before the clear'), context: { operation: 'fixture.run' } });
    // Turning the switch on is itself a usage event.
    await fetch(session.origin + '/api/workspace/usage-sharing', { method: 'POST', headers: session.headers, body: '{"enabled":true}' });
    await fetch(session.origin + '/api/status', { headers: session.headers });
    await vi.waitFor(() => { expect(rows({ file: trace, table: 'errors' })).toBeGreaterThan(0); expect(rows({ file: usage, table: 'product_events' })).toBeGreaterThan(0); }, { timeout: 20000 });
    return { fixture, started: started.value, session, trace, usage, seeded: newestEvent({ file: usage }) };
}

async function expectCleared({ fixture, started, trace, usage, seeded }: Awaited<ReturnType<typeof recordedServer>>) {
    expect(eventsUpTo({ file: usage, at: seeded })).toBe(0);
    for (const name of ['server-crash.json', 'agent-crash.json']) await expect(access(join(fixture.stateRoot, name))).rejects.toThrow();
    expect(launches({ fixture })).toHaveLength(1);
    const db = new Database(trace, { readonly: true });
    try { expect(db.prepare("SELECT COUNT(*) AS count FROM errors WHERE message LIKE '%before the clear%'").get()).toEqual({ count: 0 }); }
    finally { db.close(); }
    started.observability.reportError({ error: new Error('Recorded after the clear'), context: { operation: 'fixture.run' } });
    await vi.waitFor(() => { expect(rows({ file: trace, table: 'errors' })).toBeGreaterThan(0); }, { timeout: 20000 });
}

it('clears the recorded data over HTTP for the owner only', async () => {
    const server = await recordedServer();
    const url = server.session.origin + '/api/observability/data/clear';
    const { cookie, origin: signedOrigin } = await signIn({ studioUrl: server.started.studioUrl });
    // Locked mode: a request with no credential is not the owner.
    const { origin } = server.session;
    expect((await fetch(origin + '/api/settings/local-access', { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: '{"localAccess":"locked"}' })).status).toBe(200);
    expect((await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })).status).toBe(401);
    expect(rows({ file: server.usage, table: 'product_events' })).toBeGreaterThan(0);
    expect((await fetch(url, { method: 'POST', headers: { cookie, 'content-type': 'application/json' }, body: '{}' })).status).toBe(403);
    const response = await fetch(url, { method: 'POST', headers: { cookie, origin: signedOrigin, 'content-type': 'application/json' }, body: '{}' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ removed: expect.any(Number) });
    await expectCleared(server);
}, 120000);

it('clears through the assistant tool only after its approval card', async () => {
    const server = await recordedServer();
    const { origin, headers } = server.session;
    const post = async (request: { path: string; body: unknown }) => (await fetch(origin + request.path, { method: 'POST', headers, body: JSON.stringify(request.body) })).json() as Promise<{ value: Record<string, string> }>;
    const pending = await post({ path: '/api/tools/call', body: { name: 'om_observability_clear_trace', input: {}, operationId: 'clear-records' } });
    expect(pending.value).toMatchObject({ status: 'pending', cardId: expect.any(String) });
    expect(rows({ file: server.usage, table: 'product_events' })).toBeGreaterThan(0);
    await expect(access(join(server.fixture.stateRoot, 'server-crash.json'))).resolves.toBeUndefined();
    const card = await (await fetch(origin + '/api/safety/approvals/' + pending.value.cardId, { headers })).json() as { value: Record<'cardId' | 'operationId' | 'argumentsDigest', string> };
    const { cardId, operationId, argumentsDigest } = card.value;
    const signedIn = await signIn({ studioUrl: server.started.studioUrl });
    const answered = await fetch(origin + '/api/safety/approvals/' + cardId + '/answer', { method: 'POST', headers: signedIn,
        body: JSON.stringify({ cardId, operationId, argumentsDigest, choice: 'allow' }) });
    expect(answered.status).toBe(200);
    // The answer returns before the clear has run, and the crash notes are removed after the saved events.
    await vi.waitFor(async () => {
        for (const name of ['server-crash.json', 'agent-crash.json']) await expect(access(join(server.fixture.stateRoot, name))).rejects.toThrow();
    }, { timeout: 20000 });
    await expectCleared(server);
}, 120000);

it('records the clean stop before the desktop app would force a slow one', async () => {
    const order: string[] = [];
    let release = () => {};
    const stopping = recordStopBy({ trace: { dispose: async () => { order.push('recorded'); release(); } },
        work: () => new Promise<void>(resolve => { release = () => { order.push('stopped'); resolve(); }; }) }, { afterMs: 20 });
    await stopping;
    expect(order).toEqual(['recorded', 'stopped']);
});
