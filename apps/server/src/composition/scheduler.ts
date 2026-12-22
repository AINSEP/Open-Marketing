import { z } from 'zod';
import type { createRoutineCommands, RoutineJobHandler, RoutineService } from '@jini-ai/daemon';
import { toolDescriptorSchema, type AppError, type CallContext, type Outcome } from '@open-marketing/contracts';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { fitsToolOutput } from '../om-tool-schema.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { searchFields } from './calendar.js';
import { localFailure } from './local-auth.js';
import type { StartAgentRun } from './routine-runs.js';

/** A scheduler tool module's default export, bound to one owner's command port. */
export type SchedulerToolModule = { withWorkspace(required: { scheduler: unknown; timeZone: string; now(): number }): {
    invoke(required: { input: unknown; signal?: AbortSignal }): Promise<unknown> } };

/** The Jini Scheduler agent plugin as Open Marketing consumes it; scheduler-package.ts builds it. */
export type SchedulerPlugin = {
    manifest: unknown;
    modules: Readonly<Record<string, SchedulerToolModule>>;
    createReminderHandler(): RoutineJobHandler;
    createAgentRunHandler(required: { startRun: StartAgentRun }): RoutineJobHandler;
    createSchedulerPort(required: { commands: ReturnType<typeof createRoutineCommands>; service: RoutineService;
        actor: { principalId: string; workspaceId: string } }): unknown;
};

const searchSchema = z.object({ keywords: z.union([z.string().max(512), z.array(z.string().max(120)).max(20)]).optional(),
    queries: z.array(z.string().max(200)).max(5).optional() });
const toolEntrySchema = z.object({
    name: z.string().regex(/^scheduler_[a-z_]{1,40}$/), description: z.string().min(1).max(1024),
    effect: z.enum(['read', 'write', 'destructive']), module: z.string().regex(/^tools\/[a-z-]{1,40}\.mjs$/),
    inputSchema: toolDescriptorSchema.shape.inputSchema,
    metadata: z.object({ search: searchSchema.optional() }).optional(),
});
const manifestSchema = z.object({ schemaVersion: z.literal(1), tools: z.array(toolEntrySchema).min(1).max(16) });
type ToolEntry = z.infer<typeof toolEntrySchema>;
const inputSchema = z.record(z.string(), z.unknown()).refine(value => Buffer.byteLength(JSON.stringify(value)) <= 16_384, 'Scheduler input exceeds 16 KiB');
// Creating a schedule has no approval card, so the reply is the owner's only chance to catch a mistake.
const confirmToOwner = 'Tell the owner what will run, when or how often, in which time zone, and that they can ask you to pause it.';
const confirmingTools = new Set(['scheduler_create', 'scheduler_update', 'scheduler_resume']);
// A scheduled run that could schedule more assistant runs would multiply without anyone watching.
const createKind = z.object({ remind: z.unknown().optional(), job: z.object({ kind: z.string() }).optional() });
function startsMoreRuns({ entry, value }: { entry: ToolEntry; value: unknown }): boolean {
    if (entry.name === 'scheduler_update' || entry.name === 'scheduler_resume') return true;
    if (entry.name !== 'scheduler_create') return false;
    const input = createKind.safeParse(value);
    return !input.success || (!input.data.remind && input.data.job?.kind !== 'reminder');
}
const refusedInScheduledRun = 'A scheduled run can create plain reminders with "remind", but cannot create assistant runs or change or resume schedules. Tell the owner what to schedule.';
const codes: Readonly<Record<string, AppError['code']>> = { ABORTED: 'cancelled', SCHEDULER_UNAVAILABLE: 'unavailable', SCHEDULER_FAILED: 'unavailable' };

type CallInput = { entry: ToolEntry; context: CallContext; value: unknown; signal?: AbortSignal };

/** Map a plugin result to an Outcome. The plugin's refusal messages say what to fix, so they pass through.
 * @complexity O(result bytes). */
function toOutcome(required: { entry: ToolEntry; result: unknown }): Outcome<unknown> {
    const refused = z.object({ error: z.string().max(64), message: z.string() }).safeParse(required.result);
    if (refused.success) return localFailure({ code: codes[refused.data.error] ?? 'invalid_input', message: refused.data.message.slice(0, 500) + ' (' + refused.data.error + ')' });
    const value = confirmingTools.has(required.entry.name) ? { saved: required.result, tellOwner: confirmToOwner } : required.result;
    if (!fitsToolOutput({ value })) return localFailure({ code: 'invalid_input', message: 'The schedule list or history is too long. Ask for one schedule by id, or use offset and limit.' });
    return { ok: true, value };
}

/** Bind the Jini Scheduler tools to the owner's command port as om_scheduler_* definitions.
 * @example bindSchedulerTools({ plugin, port: context => port, timeZone, now });
 * @returns The definitions, or a failure naming the invalid plugin manifest.
 * @complexity O(tools) construction, no I/O.
 */
export function bindSchedulerTools(required: { plugin: SchedulerPlugin; port(input: { context: CallContext }): unknown;
    timeZone: string; now(): number; isScheduledRun?(input: { runId?: string }): boolean }): Outcome<readonly OmToolDefinition[]> {
    const manifest = manifestSchema.safeParse(required.plugin.manifest);
    if (!manifest.success) return localFailure({ message: 'The scheduler plugin tool manifest is invalid (SCHEDULER_MANIFEST_INVALID).' });
    const call = async (input: CallInput) => {
        if (required.isScheduledRun?.({ runId: input.context.runId }) && startsMoreRuns(input))
            return localFailure({ code: 'forbidden', message: refusedInScheduledRun });
        const bound = required.plugin.modules[input.entry.module]!.withWorkspace({ scheduler: required.port(input), timeZone: required.timeZone, now: required.now });
        return toOutcome({ entry: input.entry, result: await bound.invoke({ input: input.value, signal: input.signal }) });
    };
    return { ok: true, value: manifest.data.tools.map(entry => definition({ entry, call })) };
}

function definition({ entry, call }: { entry: ToolEntry; call(input: CallInput): Promise<Outcome<unknown>> }): OmToolDefinition {
    const base = serviceDefinition({ name: 'om_' + entry.name, capability: entry.description.replace(/\.$/, ''), schema: inputSchema,
        policy: entry.effect, invoke: input => call({ entry, ...input }) });
    // Model APIs reject a top-level oneOf. The plugin re-validates every field at invoke time.
    const { oneOf: _oneOf, ...schema } = entry.inputSchema;
    return { ...base, inputSchema: schema, ...searchFields({ entry }) };
}
