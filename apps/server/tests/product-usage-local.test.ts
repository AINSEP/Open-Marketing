/** Usage events saved on this computer, with no analytics service connected. Real stores in a
 * temporary folder; nothing leaves the machine. */
import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CallContext, Outcome, SqlSession } from '@open-marketing/contracts';
import { bootServer } from '../src/composition/index.js';
import { readLocalOwner } from '../src/composition/local-auth.js';
import { bindProductUsage, localUsageFile, localUsageRetention, type ProductUsageHost } from '../src/composition/product-analytics.js';
import { createNodeBootIo } from '../src/composition/serve.js';
import { removeStateRoot } from './state-root.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner', ownerId: 'owner' },
    correlationId: 'usage-correlation', traceId: 'usage-trace', runId: 'usage-run' };
const day = 24 * 60 * 60 * 1000;
const start = Date.UTC(2026, 0, 10, 12);

function settingsTable(): Pick<SqlSession, 'query'> {
    const rows = new Map<string, string>();
    return { async query<Row extends Record<string, unknown>>({ text, values = [] }: { text: string; values?: unknown[] }) {
        const key = JSON.stringify(values.slice(0, 3));
        if (text.startsWith('INSERT')) rows.set(key, String(values[3]));
        const value = rows.get(key);
        return { rows: (value === undefined ? [] : [{ value_json: value }]) as unknown as Row[], rowCount: null };
    } };
}

describe('usage events saved on this computer', () => {
    let directory: string;
    let host: ProductUsageHost | undefined;
    const db = settingsTable();
    const bind = async () => host = await bindProductUsage({ db, context, ids: { next: () => randomUUID() }, env: {},
        sources: () => undefined, trace: { path: join(directory, 'observability.sqlite') } });
    const range = () => ({ since: start - day, until: start + day });
    const at = ({ time }: { time: number }) => vi.setSystemTime(time);

    beforeEach(async () => {
        directory = await fs.mkdtemp(join(tmpdir(), 'om-product-usage-'));
        vi.useFakeTimers({ toFake: ['Date'] });
        at({ time: start });
    });
    afterEach(async () => {
        await host?.dispose({});
        host = undefined;
        vi.useRealTimers();
        await fs.rm(directory, { recursive: true, force: true });
    });

    it('reads an event back with its count, first seen and last seen for a time range', async () => {
        const usage = await bind();
        usage.track({ name: 'campaign_created', properties: { outcome: 'done' } });
        at({ time: start + 1000 });
        usage.track({ name: 'campaign_created', properties: { outcome: 'failed' } });
        // A refresh that finds no connected service keeps the local store bound.
        await usage.refresh({});
        at({ time: start + 2000 });
        usage.track({ name: 'campaign_created' });
        await expect(usage.read?.(range())).resolves.toEqual({ recording: true, truncated: false,
            rows: [{ name: 'campaign_created', count: 3, firstSeenAt: start, lastSeenAt: start + 2000, sampled: false }] });
        await expect(usage.read?.({ since: start + day, until: start + 2 * day })).resolves.toMatchObject({ rows: [] });
    });

    it('records nothing while the usage switch is off, also after a restart', async () => {
        const first = await bind();
        await first.setSettings({ enabled: false });
        first.track({ name: 'app_started' });
        await expect(first.read?.(range())).resolves.toEqual({ recording: false, truncated: false, rows: [] });
        await first.dispose({});
        const second = await bind();
        second.track({ name: 'app_started' });
        await second.setSettings({ enabled: true });
        await expect(second.read?.(range())).resolves.toEqual({ recording: true, truncated: false, rows: [] });
    });

    it('drops events past the age limit at the next launch', async () => {
        const first = await bind();
        first.track({ name: 'app_started' });
        await first.read?.(range());
        await first.dispose({});
        at({ time: start + localUsageRetention.maxAgeMs + day });
        const second = await bind();
        await vi.waitFor(async () => {
            await expect(second.read?.(range())).resolves.toMatchObject({ rows: [] });
        });
    });

    it('saves nothing without a local store', async () => {
        const usage = await bindProductUsage({ db, context, ids: { next: () => randomUUID() }, env: {}, sources: () => undefined });
        usage.track({ name: 'app_started' });
        expect(usage.read).toBeUndefined();
        await expect(fs.readdir(directory)).resolves.toEqual([]);
    });
});

function value<T>({ result }: { result: Outcome<T> }): T {
    if (!result.ok) throw new Error(result.error.message);
    return result.value;
}

async function fixture() {
    const directory = await fs.mkdtemp(join(tmpdir(), 'om-product-usage-boot-'));
    const studioRoot = join(directory, 'studio');
    const stateRoot = join(directory, 'state');
    await fs.mkdir(studioRoot);
    await fs.writeFile(join(studioRoot, 'index.html'), '<head><title>Usage fixture</title></head>');
    const projectRoot = fileURLToPath(new URL('../../../', import.meta.url));
    const refuse = async () => { throw new Error('No outside calls in this fixture'); };
    const io = createNodeBootIo({ projectRoot, studioRoot, ready() {} });
    const boot = () => bootServer({
        env: { NODE_ENV: 'test', OM_STATE_ROOT: stateRoot, OM_TRACE_PATH: join(directory, 'trace.sqlite') },
        io: { ...io, agentPlugins: { ...io.agentPlugins!, fetch: refuse }, addonFederation: { exchange: { send: refuse }, openStdio: refuse } },
        clock: { now: () => Date.now() }, ids: { next: () => randomUUID() }, observer: { observe() {} },
    });
    return { directory, stateRoot, boot };
}

it('serves saved events on the route the Observability page reads, and follows the usage switch', async () => {
    const f = await fixture();
    const boot = await f.boot();
    try {
        const server = value({ result: boot });
        const owner = value({ result: await readLocalOwner({ fs, stateRoot: f.stateRoot }) });
        const headers = { authorization: 'Bearer ' + owner.token, 'content-type': 'application/json' };
        const read = async () => (await fetch(new URL('/api/observability/data/product-usage', server.studioUrl), { headers })).json();
        await vi.waitFor(async () => expect(await read()).toMatchObject({ recording: true,
            rows: [{ name: 'app_started', count: 1, firstSeenAt: expect.any(Number), lastSeenAt: expect.any(Number) }] }));
        const off = await fetch(new URL('/api/workspace/usage-sharing', server.studioUrl),
            { method: 'POST', headers, body: JSON.stringify({ enabled: false }) });
        expect(off.status).toBe(200);
        expect(await read()).toMatchObject({ recording: false, rows: [{ name: 'app_started', count: 1 }] });
        expect(await server.stop({})).toEqual({ ok: true, value: undefined });
        const saved = new Database(join(f.directory, localUsageFile), { readonly: true, fileMustExist: true });
        try { expect(saved.prepare('SELECT name FROM product_events').all()).toEqual([{ name: 'app_started' }]); }
        finally { saved.close(); }
    } finally {
        if (boot.ok) await boot.value.stop({});
        await removeStateRoot({ path: f.directory });
    }
}, 60000);
