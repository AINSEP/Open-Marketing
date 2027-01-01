import type { Reporter } from '../observability/evidence.js';
import { databaseUses } from './media-use.js';
import { deletedSchedules } from '../storage/deleted-schedule-store.js';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { createRoutineCommands, RoutineService, type RoutineDeliveryPort } from '@jini-ai/daemon';
import { createSqliteRoutineStore, migrateJiniRoutines } from '@jini-ai/daemon/routines/sqlite';
import { sqliteKernel } from '@jini-ai/db/kernel/sqlite';
import { runMigrations } from '@jini-ai/db/migrate';
import type { CallContext, ClockPort, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { appendAlerts } from '../alerts/index.js';
import { openDurableSqlite } from '../storage/durable-sqlite.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { agentRunHandler, createRoutineRuns, routineNoticeKey } from './routine-runs.js';
import { timedRoutine } from '../observability/jobs.js';
import type { Timing } from '../observability/timing.js';
import { bindSchedulerTools, type SchedulerPlugin } from './scheduler.js';
import { eraseFromSchedules } from './schedule-erasure.js';
import type { ScheduleErasurePort } from './privacy-schedules.js';
import type { OwnerRunPort } from '../ports.js';
import { localFailure, type LocalFilesystem } from './local-auth.js';

type RoutinesInput = { plugin: SchedulerPlugin; stateRoot: string; fs: LocalFilesystem; context: CallContext;
    unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort; timeZone: string; runs: OwnerRunPort;
    openSqlite(input: { path: string }): Database.Database;
    reporter?: Reporter;
    jobSpan?: Timing['job'];
    /** A host advancing a simulated clock can use a longer renewal interval. */
    leaseTtlMs?: number;
    /** The desktop app's system notification; absent without the desktop. */
    notify?(input: { id: string; title: string; body: string }): void };
const unavailable = { reason: 'ROUTINE_UNAVAILABLE', message: 'ROUTINE_UNAVAILABLE: the scheduler is not available.' };

/** A due result becomes one notice in the app's alert feed, keyed by run so a redelivery adds nothing.
 * A due reminder also reaches the desktop, after the notice is stored. */
function feedDelivery(required: Pick<RoutinesInput, 'context' | 'unit' | 'clock' | 'ids' | 'notify'>,
    agentRuns: Pick<ReturnType<typeof createRoutineRuns>, 'delivery'>): RoutineDeliveryPort {
    return { async deliver({ routine, run, text }) {
        const dedupKey = routineNoticeKey({ runId: run.id });
        const agentRun = agentRuns.delivery({ runId: run.id });
        const late = agentRun?.late ? 'This ran late because the app was closed or asleep.\n' : '';
        const title = routine.name.slice(0, 200) || 'Reminder';
        const body = (late + text).slice(0, 4000) || title;
        const appended = await appendAlerts({ context: required.context, unit: required.unit, clock: required.clock, ids: required.ids,
            candidates: [{ kind: 'reminder', dedupKey, title, body,
                ...(agentRun?.conversationId ? { conversationId: agentRun.conversationId } : {}) }] });
        // Jini records the failure and retries one-time reminders.
        if (!appended.ok) throw new Error(appended.error.message);
        // Nothing inserted means a redelivery the owner has already been told about.
        if (appended.value > 0 && routine.job?.kind === 'reminder') required.notify?.({ id: dedupKey, title, body });
        return { ref: dedupKey };
    } };
}

/** Jini's durable scheduler over its own database file, started and stopped with the server.
 * It sleeps until the next due time; there is no polling loop here.
 * @example const routines = await openRoutines({ plugin, stateRoot, fs, context, unit, clock, ids, observer, timeZone }); routines.start();
 * @complexity O(schedules) at start; each fire is Jini's own cost.
 */
export async function openRoutines(required: RoutinesInput) {
    const filePath = join(required.stateRoot, 'routines.sqlite');
    const db = openDurableSqlite({ filePath, open: () => required.openSqlite({ path: filePath }) });
    await required.fs.chmod(filePath, 0o600);
    // The store only checks the schema history; the host creates and upgrades its tables.
    await migrateJiniRoutines({ kernel: sqliteKernel<unknown>({ source: db }), runMigrations });
    const { context } = required;
    const now = () => required.clock.now({});
    const newId = () => required.ids.next({});
    const scope = createHash('sha256').update(JSON.stringify([context.scope.ownerId, context.scope.workspaceId])).digest('hex');
    const { store, persistence } = createSqliteRoutineStore({ db, scope }, { now, newId, holderId: newId() });
    const agentRuns = createRoutineRuns(required);
    const handlers = [required.plugin.createReminderHandler(), agentRunHandler({ create: required.plugin.createAgentRunHandler, startRun: agentRuns.start })]
        .map(handler => timedRoutine({ handler }, { job: required.jobSpan }));
    const service = new RoutineService({ persistence, store, handlers, delivery: feedDelivery(required, agentRuns) }, { now, newId, holderId: newId(), leaseTtlMs: required.leaseTtlMs,
        log: () => required.observer.observe({ operation: 'server.routines', outcome: 'unavailable',
            correlationId: context.correlationId, traceId: context.traceId }) });
    const actor = { principalId: context.scope.ownerId, workspaceId: context.scope.workspaceId };
    const commands = createRoutineCommands({ store, service, target: { mode: 'create_each_run' },
        access: async input => input.actor.principalId === actor.principalId && input.actor.workspaceId === actor.workspaceId,
        availability: () => 'ready', onCommandCommitted: () => undefined,
        refusals: { starting: unavailable, 'desktop-only': unavailable, 'assistant-off': unavailable, 'other-window': unavailable, error: unavailable,
            forbidden: { reason: 'ROUTINE_FORBIDDEN', message: 'ROUTINE_FORBIDDEN: these schedules belong to another workspace.' },
            missing: { reason: 'ROUTINE_NOT_FOUND', message: 'ROUTINE_NOT_FOUND: no schedule has that id. List schedules to get a current id.' } } });
    const tools = bindSchedulerTools({ plugin: required.plugin, timeZone: required.timeZone, now,
        isScheduledRun: agentRuns.isScheduledRun,
        port: input => required.plugin.createSchedulerPort({ commands, service,
            actor: { principalId: input.context.scope.ownerId, workspaceId: input.context.scope.workspaceId } }) });
    return {
        tools: tools.ok ? tools : localFailure<readonly OmToolDefinition[]>({ message: tools.error.message }),
        service,
        isScheduledRun: agentRuns.isScheduledRun,
        /** Routine instructions can name a Library file, and this database is separate from the app's. */
        mentions: databaseUses({ query: async ({ text, values = [] }) => ({
            rows: db.prepare(text).all(...values.length ? [Object.fromEntries(values.map((value, index) => [index + 1, value]))] : []) }) }).mentions,
        erase: ((input) => eraseFromSchedules({ matcher: input.matcher,
            scheduler: { store, persistence, service, deleted: () => deletedSchedules({ scope, query: ({ text, values }) => db.prepare(text).all(...values) }) } })) satisfies ScheduleErasurePort,
        start() { service.start(); },
        async stop(_required: Record<string, never>): Promise<Outcome<void>> {
            try {
                await service.stop({});
                // Cancelled runs still have to record what they did not do.
                await agentRuns.settled({});
            }
            finally { db.close(); }
            return { ok: true, value: undefined };
        },
    };
}
