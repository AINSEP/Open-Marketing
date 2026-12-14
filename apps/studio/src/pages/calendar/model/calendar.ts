/** Pure Calendar page rules: tool bridging, refusal codes and the live-refresh trigger. */
import { z } from 'zod';
import type { AppError, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

/** Jini's mountCalendar calls invoke(name, input) positionally. Validate that boundary before dispatch. */
const pluginInvoke = z.function({ input: [z.string(), z.unknown()], output: z.unknown() });

/** The plugin page calls its own tool names; OM registers each one as `om_<name>`. */
const pluginTool = /^calendar_[a-z_]{1,40}$/;
/** Read tools never change what the calendar shows; every other completed om_calendar_* call might. */
const changingTool = /^(?:.*__)?om_calendar_(?!list_|get_)[a-z_]{1,40}$/;
const refusalCodes: Readonly<Partial<Record<AppError['code'], string>>> = { conflict: 'CHANGED', cancelled: 'ABORTED' };

/** Map an OM failure onto the refusal codes the plugin's copy table knows.
 * A Calendar tool names its own code in parentheses, so that code wins over the transport category. */
export function calendarRefusal({ error }: { error: AppError }): { error: string } {
    const named = /\(([A-Z_]{2,40})\)/.exec(error.message)?.[1];
    if (named) return { error: named };
    if (error.code === 'invalid_input' && /not found|no such/i.test(error.message)) return { error: 'NOT_FOUND' };
    return { error: refusalCodes[error.code] ?? 'CALENDAR_UNAVAILABLE' };
}

/** Bridge the plugin's invoke() onto OM's tool runner, so approval cards and pending polling apply.
 * Each call gets its own runner key: list and save calls overlap, and the runner refuses a second
 * call on a busy key. */
export function calendarInvoke(required: { api: Pick<StudioApiPort, 'tool' | 'operation' | 'approvalCard' | 'toolOperations'>; runtime: StudioRuntime; signal: AbortSignal }) {
    const context = { api: required.api, runtime: required.runtime, signal: required.signal };
    return pluginInvoke.implementAsync(async (name, input) => {
        if (!pluginTool.test(name)) return { error: 'CALENDAR_UNAVAILABLE' };
        const operations = required.api.toolOperations;
        if (!operations) return { error: 'CALENDAR_UNAVAILABLE' };
        const result = await operations.run({ ...context, name: 'om_' + name, input, schema: z.unknown(), target: required.runtime.ids.next({}) });
        return result.ok ? result.value : calendarRefusal({ error: result.error });
    });
}

/** Completed calendar writes from the chat dock that the mounted page has not refreshed for yet.
 * Seed `seen` from the snapshot at mount so earlier writes do not trigger a refresh. */
export function settledCalendarWrites(required: { tools: readonly { operationId: string; name: string; status: string }[]; seen: ReadonlySet<string> }): { seen: Set<string>; changed: boolean } {
    const seen = new Set(required.seen);
    let changed = false;
    for (const tool of required.tools) {
        if (tool.status !== 'completed' || !changingTool.test(tool.name) || seen.has(tool.operationId)) continue;
        seen.add(tool.operationId);
        changed = true;
    }
    return { seen, changed };
}

export type CalendarView = { kind: 'loading' } | { kind: 'ready' } | { kind: 'failed'; error: AppError; off: boolean };

/** Not installed (503) or not switched on (404) both send the owner to Agent Plugins. */
export function calendarFailure({ error }: { error: AppError }): CalendarView {
    return { kind: 'failed', error, off: error.code === 'invalid_input' || error.code === 'unavailable' };
}

export function calendarUnavailable({ message }: { message: string }): Outcome<never> {
    return { ok: false, error: { code: 'unavailable', message, retryable: false } };
}
