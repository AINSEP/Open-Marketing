/** Erasing a contact reaches scheduled reminders, assistant prompts and their notices: real Jini scheduler; fake time only. */
import * as filesystem from 'node:fs/promises';
import { readFileSync } from 'node:fs';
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
import { bundledScheduler } from '../src/composition/serve.js';
import type { OwnerRunPort } from '../src/ports.js';

const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' },
    principal: { kind: 'owner', ownerId: 'owner' }, correlationId: 'erasure', traceId: 'erasure-trace' };
const observer = { observe() {} };
let stateRoot: string;
let native: Database.Database;
let sequence = 0;

beforeEach(async () => {
    stateRoot = await filesystem.mkdtemp(join(tmpdir(), 'om-erasure-'));
    native = new Database(':memory:');
    native.exec(readFileSync(new URL('../migrations/0006_alerts.sql', import.meta.url), 'utf8'));
    native.exec(readFileSync(new URL('../migrations/0017_alert_redaction.sql', import.meta.url), 'utf8'));
    vi.useFakeTimers({ now: Date.parse('2027-01-04T08:00:00Z') });
});
afterEach(async () => {
    vi.useRealTimers();
    native.close();
    await filesystem.rm(stateRoot, { recursive: true, force: true });
});

const unit = () => bindServerDatabase({ native, context, observer }).unit;

async function open(required: { runs: OwnerRunPort; leaseTtlMs?: number } = { runs: {} as OwnerRunPort }) {
    const bundled = await bundledScheduler({ projectRoot: fileURLToPath(new URL('../../..', import.meta.url)) });
    const routines = await openRoutines({ runs: required.runs, plugin: bundled!.plugin, stateRoot, fs: filesystem, context, observer,
        leaseTtlMs: required.leaseTtlMs,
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
        { kind: 'phone', normalizedValue: '+14155550100' }] }),
        // Two addresses the contact no longer has: only their digests are kept.
        retainedDigests: async () => ({ ok: true, value: [{ kind: 'email', identifierDigest: 'old@example.test', keyVersion: 'v1' },
            { kind: 'phone', identifierDigest: '+14155550123', keyVersion: 'v1' }] }) },
    // Like the real digests: an email keeps its dots, a phone drops its spacing.
    addressDigest: ({ kind, value }: { kind: string; value: string }) =>
        kind === 'email' ? value.toLowerCase() : value.replace(/[\s().-]/g, ''),
    leads: { list: async () => ({ ok: true, value: { items: [{ manual: { name: 'Mark Hale' } }], cursor: null } }) },
    subjects: { answers: async () => ({ ok: true, value: [] }) },
} as unknown as Pick<Parameters<typeof eraseScheduledMentions>[0], 'contacts' | 'leads' | 'subjects' | 'addressDigest'>;
const erase = (required: { routines: Routines }) => eraseScheduledMentions({ ...sources, context, subjectId: 'subject',
    subjectIds: ['subject'], unit: unit() }, { schedules: required.routines.erase });

it('removes the name, email and phone from schedules and leaves other text alone, also when run twice', async () => {
    const start = vi.fn();
    // The entire week still runs on fake time, with fewer lease renewals against SQLite.
    const routines = await open({ runs: { start } as unknown as OwnerRunPort, leaseTtlMs: 3_600_000 });
    await remind({ routines, text: 'Call Mark  Hale on (415) 555-0100', at: '2027-02-01T09:00:00Z' });
    await remind({ routines, text: 'Call Ada King on +1 415 555 0199', at: '2027-02-02T09:00:00Z' });
    await remind({ routines, text: 'Mark the invoice as paid', at: '2027-02-03T09:00:00Z' });
    await call({ routines, name: 'om_scheduler_create', input: { name: 'Follow up',
        schedule: { kind: 'weekly', weekday: 1, time: '09:00', timezone: 'Europe/Berlin' },
        job: { kind: 'agent-run', input: { prompt: 'Email mark.hale@example.test about renewal', notifyWhen: 'always' } } } });

    for (let attempt = 0; attempt < 2; attempt += 1) {
        expect(await erase({ routines })).toBe('clear');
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

it('also removes an address the contact no longer has, matched by its digest', async () => {
    const routines = await open();
    await remind({ routines, text: 'Chase Old@example.test or +1 (415) 555-0123', at: '2027-02-01T09:00:00Z' });
    expect(await erase({ routines })).toBe('clear');
    expect(await call({ routines, name: 'om_scheduler_list', input: {} })).not.toMatch(/old@example|555-0123/i);
    await routines.stop({});
});

it('erases a name found on a later page of the contact’s leads', async () => {
    const routines = await open();
    try {
        await remind({ routines, text: 'Call Robin Example', at: '2027-02-01T09:00:00Z' });
        const firstPage = (await sources.leads.list({ context, query: { subjectId: 'subject', page: { limit: 100 } } }));
        if (!firstPage.ok) throw new Error('Expected lead fixtures');
        const list: typeof sources.leads.list = async ({ query }) => ({ ok: true, value: query.page.cursor
            ? { items: [{ ...firstPage.value.items[0]!, manual: { ...firstPage.value.items[0]!.manual!, name: 'Robin Example' } }], cursor: null }
            : { items: Array.from({ length: 100 }, () => firstPage.value.items[0]!), cursor: 'next-page' } });

        expect(await eraseScheduledMentions({ ...sources, leads: { list }, context, subjectId: 'subject', subjectIds: ['subject'], unit: unit() },
            { schedules: routines.erase })).toBe('clear');
        expect(await call({ routines, name: 'om_scheduler_list', input: {} })).not.toContain('Robin Example');
    } finally { await routines.stop({}); }
});

it('cleans a fired reminder\'s notice and run history, so nothing is left to name the person', async () => {
    const routines = await open();
    await remind({ routines, text: 'Call Mark Hale', at: '2027-01-04T09:00:00Z' });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    expect(await erase({ routines })).toBe('clear');
    expect(JSON.stringify(native.prepare('SELECT candidate FROM server_alert_notice').all())).not.toContain('Mark Hale');
    expect(storedWords()).not.toContain('Mark Hale');
    await routines.stop({});
});

/** Jini's own file, read directly: nothing lists a finished run's words or a deleted schedule. */
function stored(required: { sql: string }): unknown[] {
    const db = new Database(join(stateRoot, 'routines.sqlite'));
    try { return db.prepare(required.sql).all(); }
    finally { db.close(); }
}
const storedWords = () => JSON.stringify([stored({ sql: 'SELECT name,prompt,job_json FROM jini_routines' }),
    stored({ sql: 'SELECT summary,error FROM jini_routine_runs' }), stored({ sql: 'SELECT text FROM jini_routine_run_entries' })]);

it('erases a finished run and a deleted schedule that name the person, and leaves other schedules', async () => {
    const routines = await open();
    await remind({ routines, text: 'Call Mark Hale', at: '2027-01-04T09:00:00Z' });
    await remind({ routines, text: 'Call Ada King', at: '2027-01-04T09:00:00Z' });
    await remind({ routines, text: 'Send Mark Hale the quote', at: '2027-02-01T09:00:00Z' });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    const db = new Database(join(stateRoot, 'routines.sqlite'));
    db.prepare(`UPDATE jini_routines SET deleted_at=?,enabled=0,next_run_at=NULL
        WHERE name || prompt || COALESCE(job_json,'') LIKE '%quote%'`).run(Date.now());
    db.close();
    expect(storedWords()).toContain('the quote');

    const matcher = createPersonMatcher({ emails: [], phones: [], names: ['Mark Hale'] });
    expect(await routines.erase({ matcher })).toEqual({ left: 0, waiting: false });
    expect(storedWords()).not.toContain('Mark Hale');
    expect(storedWords()).not.toContain('the quote');
    expect(storedWords()).toContain('Call Ada King');
    await routines.stop({});
});

it('stays unfinished while the scheduler still has records naming the person', async () => {
    expect(await eraseScheduledMentions({ ...sources, context, subjectId: 'subject', subjectIds: ['subject'], unit: unit() },
        { schedules: async () => ({ left: 1, waiting: false }) })).toBe('remaining');
});

it('waits for a run under way that names the person, then finishes once it has ended', async () => {
    const routines = await open();
    await remind({ routines, text: 'Call Mark Hale', at: '2027-01-04T09:00:00Z' });
    await vi.advanceTimersByTimeAsync(3_600_000 + 60_000);
    const setStatus = ({ status }: { status: string }) => {
        const db = new Database(join(stateRoot, 'routines.sqlite'));
        try { db.prepare("UPDATE jini_routine_runs SET status=?,summary='Call Mark Hale'").run(status); } finally { db.close(); }
    };
    setStatus({ status: 'running' });
    expect(await erase({ routines })).toBe('waiting');
    setStatus({ status: 'succeeded' });
    expect(await erase({ routines })).toBe('clear');
    expect(storedWords()).not.toContain('Mark Hale');
    await routines.stop({});
});

// A failed participant would hold back the contact, form and lead purges that run after it.
it('reports a scheduler failure as unchecked, not failed', async () => {
    expect(await eraseScheduledMentions({ ...sources, context, subjectId: 'subject', subjectIds: ['subject'], unit: unit() },
        { schedules: async () => { throw new Error('store unavailable'); } }))
        .toBe('unchecked');
});

it('matches only whole details', () => {
    const matcher = createPersonMatcher({ emails: ['mark.hale@example.test'], phones: ['+14155550100'], names: ['Mark', 'Mark Hale'] });
    expect(matcher.scrub({ text: 'Mark the date, Mark Haley, xmark.hale@example.test, order 141555501009' }))
        .toBe('Mark the date, Mark Haley, xmark.hale@example.test, order 141555501009');
    expect(matcher.scrub({ text: 'MARK HALE <Mark.Hale@example.test>.' })).toBe('[—] <[—]>.');
});
