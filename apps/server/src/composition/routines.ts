import { createHash } from 'node:crypto';
import { join } from 'node:path';
import type Database from 'better-sqlite3';
import { createRoutineCommands, RoutineService, type RoutineDeliveryPort } from '@jini-ai/daemon';
import { createSqliteRoutineStore } from '@jini-ai/daemon/routines/sqlite';
import { openSqliteConnection } from '@jini-ai/db/sqlite';
import type { CallContext, ClockPort, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { appendAlerts } from '../alerts/index.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { bindSchedulerTools, type SchedulerPlugin } from './scheduler.js';
import { localFailure, type LocalFilesystem } from './local-auth.js';

type RoutinesInput = { plugin: SchedulerPlugin; stateRoot: string; fs: LocalFilesystem; context: CallContext;
    unit: UnitOfWork; clock: ClockPort; ids: IdPort; observer: ObserverPort; timeZone: string;
    openSqlite(input: { path: string }): Database.Database };
const unavailable = { reason: 'ROUTINE_UNAVAILABLE', message: 'ROUTINE_UNAVAILABLE: the scheduler is not available.' };

/** A due result becomes one notice in the app's alert feed, keyed by run so a redelivery adds nothing.
 * A desktop notification channel belongs here, after the notice is stored. */
function feedDelivery(required: Pick<RoutinesInput, 'context' | 'unit' | 'clock' | 'ids'>): RoutineDeliveryPort {
    return { async deliver({ routine, run, text }) {
        const dedupKey = createHash('sha256').update(JSON.stringify(['routine', run.id])).digest('hex');
        const title = routine.name.slice(0, 200) || 'Reminder';
        const appended = await appendAlerts({ context: required.context, unit: required.unit, clock: required.clock, ids: required.ids,
            candidates: [{ kind: 'reminder', dedupKey, title, body: text.slice(0, 4000) || title }] });
        // Jini records the failure and retries one-time reminders.
        if (!appended.ok) throw new Error(appended.error.message);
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
    const db = openSqliteConnection({ filePath, open: () => required.openSqlite({ path: filePath }) });
    await required.fs.chmod(filePath, 0o600);
    const { context } = required;
    const now = () => required.clock.now({});
    const newId = () => required.ids.next({});
    const scope = createHash('sha256').update(JSON.stringify([context.scope.ownerId, context.scope.workspaceId])).digest('hex');
    const { store, persistence } = createSqliteRoutineStore({ db, scope }, { now, newId, holderId: newId() });
    const service = new RoutineService({ persistence, store, handlers: [required.plugin.createReminderHandler()],
        delivery: feedDelivery(required) }, { now, newId, holderId: newId(),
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
        port: input => required.plugin.createSchedulerPort({ commands, service,
            actor: { principalId: input.context.scope.ownerId, workspaceId: input.context.scope.workspaceId } }) });
    return {
        tools: tools.ok ? tools : localFailure<readonly OmToolDefinition[]>({ message: tools.error.message }),
        service,
        start() { service.start(); },
        async stop(_required: Record<string, never>): Promise<Outcome<void>> {
            try { await service.stop({}); }
            finally { db.close(); }
            return { ok: true, value: undefined };
        },
    };
}
