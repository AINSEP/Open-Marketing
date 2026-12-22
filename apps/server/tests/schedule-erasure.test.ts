/** Erasing a contact reaches scheduled reminders, assistant prompts and their notices: real Jini scheduler; fake time only. */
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
import { createPersonMatcher } from '../src/composition/person-matcher.js';
import { eraseScheduledMentions } from '../src/composition/privacy-schedules.js';
import { openRoutines } from '../src/composition/routines.js';
import { loadBundledScheduler } from '../src/composition/scheduler-package.js';
import type { OwnerRunPort } from '../src/ports.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'erasure', traceId: 'erasure-trace' };
const require = createRequire(import.meta.url);
const observer = { observe() {} };
let stateRoot: string;
let native: Database.Database;
let sequence = 0;

beforeEach(async () => {
    stateRoot = await filesystem.mkdtemp(join(tmpdir(), 'om-erasure-'));
    native = new Database(':memory:');
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
});
afterEach(async () => {
    vi.useRealTimers();
    native.close();
    await filesystem.rm(stateRoot, { recursive: true, force: true });
});

const unit = () => bindServerDatabase({ native, context, observer }).unit;

async function open(required: { runs: OwnerRunPort } = { runs: {} as OwnerRunPort }) {
    const bundled = await loadBundledScheduler({ projectRoot: fileURLToPath(new URL('../../..', import.meta.url)),
        exists: async () => true, resolve: ({ specifier }) => require.resolve(specifier),
        readJson: async ({ path }) => JSON.parse(await filesystem.readFile(path, 'utf8')) as unknown,
        load: ({ moduleUrl }) => import(moduleUrl) });
    const routines = await openRoutines({ runs: required.runs, plugin: bundled!.plugin, stateRoot, fs: filesystem, context, observer,
        openSqlite: ({ path }) => new Database(path), unit: unit(), timeZone: 'Europe/Berlin',
        clock: { now: () => Date.now() }, ids: { next: () => 'erasure-test-' + String(++sequence).padStart(4, '0') } });
    routines.start();
    return routines;
}
type Routines = Awaited<ReturnType<typeof open>>;

async function call(required: { routines: Routines; name: string; input: unknown }) {
    if (!required.routines.tools.ok) throw new Error(required.routines.tools.error.message);
    const tool = required.routines.tools.value.find(entry => entry.name === required.name)!;
    const result = await tool.invoke({ context, input: required.input });
    expect(result).toMatchObject({ ok: true });
    return JSON.stringify(result);
}
const remind = (required: { routines: Routines; text: string; at: string }) =>
    call({ routines: required.routines, name: 'om_scheduler_create', input: { remind: { text: required.text, at: required.at } } });

/** The stored records erasure reads: one contact with an email, a phone and the name given on a manual lead. */
const sources = {
    contacts: { identifiersFor: async () => ({ ok: true, value: [{ kind: 'email', normalizedValue: 'mark.hale@example.test' },
        { kind: 'phone', normalizedValue: '+14155550100' }] }) },
    leads: { list: async () => ({ ok: true, value: { items: [{ manual: { name: 'Mark Hale' } }], cursor: null } }) },
    subjects: { answers: async () => ({ ok: true, value: [] }) },
} as unknown as Pick<Parameters<typeof eraseScheduledMentions>[0], 'contacts' | 'leads' | 'subjects'>;
const erase = (required: { routines: Routines }) => eraseScheduledMentions({ ...sources, context, subjectId: 'subject',
    subjectIds: ['subject'], unit: unit() }, { schedules: required.routines.erase });

it('removes the name, email and phone from schedules and leaves other text alone, also when run twice', async () => {
    const start = vi.fn();
    const routines = await open({ runs: { start } as unknown as OwnerRunPort });
    await remind({ routines, text: 'Call Mark  Hale on (415) 555-0100', at: '2027-02-01T09:00:00Z' });
    await remind({ routines, text: 'Call Ada King on +1 415 555 0199', at: '2027-02-02T09:00:00Z' });
    await remind({ routines, text: 'Mark the invoice as paid', at: '2027-02-03T09:00:00Z' });
    await call({ routines, name: 'om_scheduler_create', input: { name: 'Follow up',
        schedule: { kind: 'weekly', weekday: 1, time: '09:00', timezone: 'Europe/Berlin' },
        job: { kind: 'agent-run', input: { prompt: 'Email mark.hale@example.test about renewal', notifyWhen: 'always' } } } });

    for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await erase({ routines })).toMatchObject({ ok: true, value: { complete: true } });
    }
    const listed = await call({ routines, name: 'om_scheduler_list', input: {} });
    expect(listed).not.toMatch(/Mark\s+Hale|mark\.hale|555-0100/);
    expect(listed).toContain('Call Ada King on +1 415 555 0199');
    expect(listed).toContain('Mark the invoice as paid');
    // The assistant run that was about them is paused, so its Monday turn never starts.
    await vi.advanceTimersByTimeAsync(8 * 86_400_000);
    expect(start).not.toHaveBeenCalled();
    await routines.stop({});
}, 30_000);

it('stays unfinished while a fired reminder and its notice still name the person', async () => {
    const routines = await open();
    await remind({ routines, text: 'Call Mark Hale', at: '2027-01-04T09:00:00Z' });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    expect(await erase({ routines })).toMatchObject({ ok: true, value: { complete: false } });
    await routines.stop({});
});

// A failed participant would hold back the contact, form and lead purges that run after it.
it('reports a scheduler failure as unfinished, not failed', async () => {
    expect(await eraseScheduledMentions({ ...sources, context, subjectId: 'subject', subjectIds: ['subject'], unit: unit() },
        { schedules: async () => { throw new Error('store unavailable'); } }))
        .toEqual({ ok: true, value: { complete: false, removedCount: 0 } });
});

it('matches only whole details', () => {
    const matcher = createPersonMatcher({ emails: ['mark.hale@example.test'], phones: ['+14155550100'], names: ['Mark', 'Mark Hale'] });
    expect(matcher.scrub('Mark the date, Mark Haley, xmark.hale@example.test, order 141555501009'))
        .toBe('Mark the date, Mark Haley, xmark.hale@example.test, order 141555501009');
    expect(matcher.scrub('MARK HALE <Mark.Hale@example.test>.')).toBe('[—] <[—]>.');
});
