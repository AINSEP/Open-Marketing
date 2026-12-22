/** Removes an erased person from the scheduler through Jini's store. Jini cannot rewrite run entries,
 * finished runs or deleted schedules, so matches there are counted and reported, never claimed removed. */
import type { Routine, RoutineRun, RoutineService } from '@jini-ai/daemon';
import type { createSqliteRoutineStore } from '@jini-ai/daemon/routines/sqlite';
import { erasedMark, type PersonMatcher } from './person-matcher.js';

type Scheduler = ReturnType<typeof createSqliteRoutineStore> & { service: Pick<RoutineService, 'rescheduleOne' | 'cancelRun'> };
type Scrub = { scheduler: Scheduler; matcher: PersonMatcher };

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

/** Scrubs live schedules and returns how many run records still name the person.
 * @complexity O(schedules + runs kept by Jini). */
export async function eraseFromSchedules(required: Scrub): Promise<{ left: number }> {
    const { scheduler, matcher } = required;
    for (const routine of await scheduler.store.list()) await scrubRoutine({ ...required, routine });
    scrubPendingDeliveries(required);
    let left = 0;
    for (const routine of await scheduler.store.list()) {
        for (const run of await allRuns({ scheduler, routineId: routine.id })) {
            if (await runStillMentions({ scheduler, matcher, run })) left += 1;
        }
    }
    return { left };
}
