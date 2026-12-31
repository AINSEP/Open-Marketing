import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { digestArguments } from '@open-marketing/safety';
import { createHubspotFake } from '../../../development/e2e/fake-services/hubspot.mjs';
import { binding, context, openSync, value } from './contact-sync-host.js';

async function fixture(options: { legacy?: boolean } = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'crm-'));
    const fake = createHubspotFake();
    const faults = { status: 0, accepted: () => {} };
    async function respond(request: IncomingMessage, response: ServerResponse) {
        const body = await text(request);
        if (faults.status) {
            response.writeHead(faults.status).end('{}');
            return;
        }
        const result = await fake.fetch('https://api.hubapi.com' + request.url, { method: request.method,
            headers: { authorization: request.headers.authorization ?? '' }, body: body || undefined });
        if (request.method === 'PATCH' || result.status === 201) faults.accepted();
        response.writeHead(result.status, { 'content-type': 'application/json' }).end(await result.text());
    }
    const server = createServer(respond);
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing listener');
    const config = { file: join(dir, 'contacts.sqlite'), origin: 'http://127.0.0.1:' + address.port };
    let host = await openSync({ ...config, ...options });
    afterEachCleanup.push(async () => {
        if (host.native.open) host.native.close();
        server.close();
        await rm(dir, { recursive: true, force: true });
    });
    async function restart() {
        if (host.native.open) host.native.close();
        host = await openSync(config);
        return host;
    }
    async function interrupt() {
        host.native.close();
        const driver = fileURLToPath(new URL('./contact-sync-child.ts', import.meta.url));
        const child = spawn(process.execPath, ['--import', 'tsx', driver, config.file, config.origin], { timeout: 40000 });
        const errors = text(child.stderr);
        faults.accepted = () => { child.kill('SIGKILL'); };
        const exit = await once(child, 'exit');
        faults.accepted = () => {};
        expect(exit, await errors).toEqual([null, 'SIGKILL']);
        return restart();
    }
    return { host, restart, interrupt, faults, ...fake.state };
}

const afterEachCleanup: Array<() => Promise<void>> = [];
afterEach(async () => { for (const clean of afterEachCleanup.splice(0)) await clean(); });

type Host = Awaited<ReturnType<typeof openSync>>;
function cursor({ native }: Host) {
    return native.prepare('SELECT phase,position,revision FROM server_contact_sync_cursor').get();
}
async function add(host: Host, { email }: { email: string }) {
    return value({ result: await host.contacts.upsert({ context, identifiers: [{ kind: 'email', raw: email }] }) });
}

it('initializes only on use, pauses while disabled or removed, and resumes both page streams on disk', async () => {
    const f = await fixture();
    const { host } = f;
    host.plugin.enabled = false;
    expect(await host.read()).toMatchObject({ ok: false });
    expect(host.native.prepare("SELECT name FROM sqlite_master WHERE name LIKE 'server_contact_sync_%'").all()).toEqual([]);
    host.plugin.enabled = true;
    for (let i = 103; i < 128; i++) f.contacts.set(String(i), { id: String(i), properties: { email: i + '@example.test' } });
    const plan = await host.review();
    expect(plan).toMatchObject({ imports: 25, more: true });
    host.plugin.installed = false;
    expect(await host.commit(plan)).toMatchObject({ ok: false });
    expect(cursor(host)).toBeUndefined();
    expect(f.calls).toHaveLength(1);
    host.plugin.installed = true;
    expect(await host.commit(plan)).toMatchObject({ ok: true });
    expect(cursor(host)).toEqual({ phase: 'remote', position: '125', revision: 1 });
    const next = await f.restart();
    expect(await next.commit(plan)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await next.step()).toMatchObject({ imports: 2, more: true });
    next.plugin.enabled = false;
    expect(await next.read()).toMatchObject({ ok: false });
    next.plugin.enabled = true;
    expect(await next.step()).toMatchObject({ exports: 0, more: true });
    expect(cursor(next)).toMatchObject({ phase: 'local', revision: 3 });
    const last = await f.restart();
    expect(await last.step()).toMatchObject({ exports: 0, more: false });
    expect(last.native.prepare('SELECT count(*) AS n FROM server_contact_sync_map').get()).toEqual({ n: 27 });
    expect(await last.review()).toMatchObject({ imports: 0, skipped: 25 });
});

it('adopts the original ledger, binding digest, baseline and nonzero checkpoint without rebuilding either table', async () => {
    const f = await fixture({ legacy: true });
    const { native } = f.host;
    const email = 'prior@example.test';
    const { subjectId } = await add(f.host, { email });
    const key = value({ result: digestArguments({ arguments: [context.scope, binding] }) });
    const baseline = value({ result: digestArguments({ arguments: { email } }) });
    native.prepare('INSERT INTO server_contact_sync_map VALUES (?,?,?,?)').run(key, subjectId, '101', baseline);
    native.prepare('INSERT INTO server_contact_sync_cursor VALUES (?,?,?,?)').run(key, 'remote', '100', 12);
    const schema = "SELECT name,rootpage,sql FROM sqlite_master WHERE name LIKE 'server_contact_sync_%'";
    const before = native.prepare(schema).all();
    const ledger = 'SELECT * FROM om_schema_migrations ORDER BY version';
    const history = native.prepare(ledger).all();
    const next = await f.restart();
    expect(await next.review()).toMatchObject({ imports: 1, changes: [{ subjectId, remoteId: '101' }] });
    expect(next.native.prepare(schema).all()).toEqual(before);
    expect(next.native.prepare(ledger).all()).toEqual(history);
    expect(cursor(next)).toEqual({ phase: 'remote', position: '100', revision: 12 });
    expect(next.native.prepare('SELECT baseline FROM server_contact_sync_map').get()).toEqual({ baseline });
    await next.step();
    expect(cursor(next)).toMatchObject({ revision: 13 });
    expect(await next.contacts.resolve({ context, identifier: { kind: 'email', raw: 'grace@example.test' }, savedOnly: true })).toMatchObject({ value: { subjectId } });
});

it('keeps the checkpoint on rate limits and server errors and accepts a fresh review after recovery', async () => {
    const { host, faults } = await fixture();
    const plan = await host.review();
    for (const status of [429, 503]) {
        faults.status = status;
        expect(await host.commit(plan)).toMatchObject({ ok: false });
        expect(cursor(host)).toBeUndefined();
    }
    faults.status = 0;
    expect(await host.step()).toMatchObject({ imports: 2 });
});

it('reconciles a remote create after process death and refuses the same page twice', async () => {
    const f = await fixture();
    await add(f.host, { email: 'local@example.test' });
    await f.host.step();
    const plan = await f.host.review();
    expect(plan).toMatchObject({ exports: 1 });
    const next = await f.interrupt();
    expect(cursor(next)).toMatchObject({ phase: 'local', revision: 1 });
    expect(await next.commit(plan)).toMatchObject({ ok: true });
    expect(await next.commit(plan)).toMatchObject({ ok: false });
    expect(f.calls.filter(call => call.method === 'POST' && call.path.endsWith('/contacts'))).toHaveLength(1);
    expect(await next.review()).toMatchObject({ skipped: 3, conflicts: [] });
});
