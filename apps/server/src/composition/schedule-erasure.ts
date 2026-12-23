/** Removes an erased person from the scheduler through Jini's store: live schedules are rewritten, finished
 * runs and deleted schedules are erased. What still names the person is counted, never claimed removed. */
import type { Routine, RoutineRun, RoutineService } from '@jini-ai/daemon';
import type { createSqliteRoutineStore } from '@jini-ai/daemon/routines/sqlite';
import { erasedMark, type PersonMatcher } from './person-matcher.js';

type DeletedSchedule = { id: string; words: unknown };
type Scheduler = ReturnType<typeof createSqliteRoutineStore> & { service: Pick<RoutineService, 'rescheduleOne' | 'cancelRun'>;
    deleted(): readonly DeletedSchedule[] };
type Schedule = { routineId: string; deleted: boolean; ownWords: boolean };
type Naming = Schedule & { runs: readonly RoutineRun[]; naming: readonly RoutineRun[] };
export type ScheduleErasure = { left: number; waiting: boolean };
type DeletedRow = { id: string; name: string; prompt: string; job: string | null; delivery: string | null };
type Scrub = { scheduler: Scheduler; matcher: PersonMatcher };

/** Jini's store lists only live schedules, so deleted ones are read from its table. Drop this when it can
 * list them.
 * @example deletedSchedules({ db, scope }) // [{ id, words: ['Call Ada', ...] }] */
export function deletedSchedules(required: { db: Parameters<typeof createSqliteRoutineStore>[0]['db']; scope: string }): DeletedSchedule[] {
    const rows = required.db.prepare(`SELECT id,name,prompt,job_json AS job,delivery_json AS delivery FROM jini_routines
        WHERE scope=? AND deleted_at IS NOT NULL`).all(required.scope) as DeletedRow[];
    return rows.map(row => ({ id: row.id, words: [row.name, row.prompt, JSON.parse(row.job ?? 'null'), JSON.parse(row.delivery ?? 'null')] }));
}

/** A reminder with nothing left to say, or any assistant run about the person, must not fire again. */
function mustPause(required: { routine: Routine; matcher: PersonMatcher }): boolean {
    const { routine, matcher } = required;
    if (routine.job?.kind !== 'reminder') return true;
    const text = JSON.stringify((matcher.scrubValue({ value: routine.job.input }) as { text?: unknown } | undefined)?.text ?? '');
    return !/[\p{L}\p{N}]/u.test(text.split(erasedMark).join(''));
}

async function allRuns(required: { scheduler: Scheduler; routineId: string }): Promise<RoutineRun[]> {
    const runs: RoutineRun[] = [];
    let cursor: string | null = null;
    do {
        const page: Awaited<ReturnType<Scheduler['store']['listRuns']>> =
            await required.scheduler.store.listRuns({ routineId: required.routineId }, { limit: 50, cursor });
        runs.push(...page.items);
        cursor = page.nextCursor ?? null;
    } while (cursor);
    return runs;
}

async function scrubRoutine(required: Scrub & { routine: Routine }): Promise<void> {
    const { scheduler, matcher, routine } = required;
    const before = { name: routine.name, prompt: routine.prompt, ...(routine.job ? { job: routine.job } : {}) };
    if (!matcher.mentions({ value: before })) return;
    // A run already under way still holds the old words.
    if (routine.job?.kind !== 'reminder') {
        for (const run of await allRuns({ scheduler, routineId: routine.id })) {
            if (run.status === 'running' || run.status === 'queued') await scheduler.service.cancelRun({ routineId: routine.id, runId: run.id });
        }
    }
    // Paused first: a failure after this leaves the old words in place, so the next attempt finds them again.
    if (mustPause({ routine, matcher })) {
        await scheduler.store.setEnabled({ id: routine.id, enabled: false });
        scheduler.service.rescheduleOne({ routineId: routine.id });
    }
    await scheduler.store.update({ id: routine.id, patch: matcher.scrubValue({ value: before }) });
}

/** Results still waiting to be delivered would otherwise put the details into a new notice. */
function scrubPendingDeliveries({ scheduler, matcher }: Scrub): void {
    for (const run of scheduler.persistence.listPendingDeliveryRuns?.() ?? []) {
        const before = { summary: run.summary, error: run.error, ...(run.refs ? { refs: run.refs } : {}) };
        if (matcher.mentions({ value: before })) scheduler.persistence.updatePendingDelivery?.({ id: run.id, patch: matcher.scrubValue({ value: before }) });
    }
}

async function runStillMentions(required: Scrub & { run: RoutineRun }): Promise<boolean> {
    const entries = await required.scheduler.store.listRunEntries?.({ runId: required.run.id }) ?? [];
    return required.matcher.mentions({ value: [required.run, entries] });
}

async function namingRuns(required: Scrub & { runs: readonly RoutineRun[] }): Promise<RoutineRun[]> {
    const naming: RoutineRun[] = [];
    for (const run of required.runs) {
        if (await runStillMentions({ ...required, run })) naming.push(run);
    }
    return naming;
}

/** Every schedule still naming the person: in a run record, or in the words a deleted schedule kept. */
async function stillNaming(required: Scrub): Promise<Naming[]> {
    const { scheduler, matcher } = required;
    const schedules: Schedule[] = [
        ...(await scheduler.store.list()).map(routine => ({ routineId: routine.id, deleted: false, ownWords: false })),
        ...scheduler.deleted().map(row => ({ routineId: row.id, deleted: true, ownWords: matcher.mentions({ value: row.words }) })),
    ];
    const found: Naming[] = [];
    for (const schedule of schedules) {
        const runs = await allRuns({ scheduler, routineId: schedule.routineId });
        const naming = await namingRuns({ ...required, runs });
        if (schedule.ownWords || naming.length) found.push({ ...schedule, runs, naming });
    }
    return found;
}

/** Jini refuses to erase a run still under way or waiting to be delivered. */
function busyRuns(required: { scheduler: Scheduler }): (run: RoutineRun) => boolean {
    const pending = new Set((required.scheduler.persistence.listPendingDeliveryRuns?.() ?? []).map(run => run.id));
    return run => run.status === 'running' || run.status === 'queued' || pending.has(run.id);
}

/** Busy runs wait for a later pass. */
async function eraseFinished(required: Scrub): Promise<void> {
    const { scheduler } = required;
    const records = await stillNaming(required);
    const busy = busyRuns({ scheduler });
    const routineIds = records.filter(record => record.deleted && !record.runs.some(busy)).map(record => record.routineId);
    const runIds = records.filter(record => !record.deleted).flatMap(record => record.naming.filter(run => !busy(run)).map(run => run.id));
    if (routineIds.length || runIds.length) await scheduler.store.erase?.({ routineIds, runIds });
}

/** Scrubs live schedules, erases finished records and returns how many still name the person. `waiting` means a
 * busy run holds some of them back, so a later pass can still remove them.
 * @complexity O(schedules, deleted ones too + runs kept by Jini). */
export async function eraseFromSchedules(required: Scrub): Promise<ScheduleErasure> {
    const { scheduler } = required;
    for (const routine of await scheduler.store.list()) await scrubRoutine({ ...required, routine });
    scrubPendingDeliveries(required);
    await eraseFinished(required);
    const remaining = await stillNaming(required);
    const busy = busyRuns({ scheduler });
    return { waiting: remaining.some(record => record.runs.some(busy)),
        left: remaining.reduce((total, record) => total + record.naming.length + Number(record.ownWords), 0) };
}
