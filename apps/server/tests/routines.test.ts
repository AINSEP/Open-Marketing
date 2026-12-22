/** Reminders through the bundled Jini Scheduler: real plugin, store and timer service; fake time only. */
import * as filesystem from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { openRoutines } from '../src/composition/routines.js';
import { loadBundledScheduler } from '../src/composition/scheduler-package.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'routines', traceId: 'routines-trace' };
const require = createRequire(import.meta.url);
let stateRoot: string;
let native: Database.Database;
let sequence = 0;

beforeEach(async () => {
    stateRoot = await filesystem.mkdtemp(join(tmpdir(), 'om-routines-'));
    native = new Database(':memory:');
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
});
afterEach(async () => {
    vi.useRealTimers();
    native.close();
    await filesystem.rm(stateRoot, { recursive: true, force: true });
});

async function open() {
    const bundled = await loadBundledScheduler({ projectRoot: fileURLToPath(new URL('../../..', import.meta.url)),
        exists: async () => true, resolve: ({ specifier }) => require.resolve(specifier),
        readJson: async ({ path }) => JSON.parse(await filesystem.readFile(path, 'utf8')) as unknown,
        load: ({ moduleUrl }) => import(moduleUrl) });
    const observer = { observe() {} };
    const routines = await openRoutines({ plugin: bundled!.plugin, stateRoot, fs: filesystem, context, observer,
        openSqlite: ({ path }) => new Database(path),
        unit: bindServerDatabase({ native, context, observer }).unit, timeZone: 'Europe/Berlin',
        clock: { now: () => Date.now() }, ids: { next: () => 'routine-test-' + String(++sequence).padStart(4, '0') } });
    routines.start();
    return routines;
}

async function call(required: { routines: Awaited<ReturnType<typeof open>>; name: string; input: unknown }) {
    if (!required.routines.tools.ok) throw new Error(required.routines.tools.error.message);
    const tool = required.routines.tools.value.find(entry => entry.name === required.name)!;
    const result = await tool.invoke({ context, input: required.input });
    expect(result).toMatchObject({ ok: true });
}

const notices = () => (native.prepare('SELECT created_at, candidate FROM server_alert_notice ORDER BY created_at').all() as
    { created_at: number; candidate: string }[]).map(row => ({ at: new Date(row.created_at).toISOString(), ...JSON.parse(row.candidate) as { title: string; body: string } }));

it('puts one notice in the feed when a reminder is due, and none again after a restart', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    let routines = await open();
    await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Send the invoice', at: '2027-01-04T09:00:00Z' } } });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    await routines.stop({});
    routines = await open();
    await vi.advanceTimersByTimeAsync(600_000);
    await routines.stop({});
    expect(notices()).toMatchObject([{ title: 'Send the invoice', body: expect.stringContaining('Send the invoice') }]);
});

it('catches up once, saying when it was due, after the app was closed', async () => {
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
    let routines = await open();
    await call({ routines, name: 'om_scheduler_create', input: { remind: { text: 'Send the invoice', at: '2027-01-04T09:00:00Z' } } });
    await routines.stop({});
    vi.setSystemTime(Date.parse('2027-01-06T12:00:00Z'));
    routines = await open();
    await vi.advanceTimersByTimeAsync(600_000);
    await routines.stop({});
    expect(notices()).toMatchObject([{ body: expect.stringContaining('was due') }]);
});

it.each([
    { season: 'spring', from: '2027-03-21T12:00:00Z', first: '2027-03-22T08:00', second: '2027-03-29T07:00' },
    { season: 'autumn', from: '2027-10-24T12:00:00Z', first: '2027-10-25T07:00', second: '2027-11-01T08:00' },
])('keeps "every Monday at 9" on the wall clock across the $season change', async ({ from, first, second }) => {
    vi.useFakeTimers({ now: Date.parse(from) });
    const routines = await open();
    await call({ routines, name: 'om_scheduler_create', input: { name: 'Monday review',
        schedule: { kind: 'weekly', weekday: 1, time: '09:00', timezone: 'Europe/Berlin' },
        job: { kind: 'reminder', input: { text: 'Review last week' } } } });
    await vi.advanceTimersByTimeAsync(9 * 86_400_000);
    await routines.stop({});
    expect(notices().map(notice => notice.at.slice(0, 16))).toEqual([first, second]);
}, 30_000);
