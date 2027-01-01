import { z } from 'zod';
import { listRoutineOccurrences, type createRoutineCommands, type Routine, type RoutineJobHandler, type RoutineService } from '@jini-ai/daemon';
import { schedulerRefusalDetail, toolDescriptorSchema, type AppError, type CallContext, type Outcome } from '@open-marketing/contracts';
import { unsentRefusal } from '../om-tools/unsent-refusal.js';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { fitsToolOutput } from '../om-tool-schema.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { searchFields } from './calendar.js';
import { localFailure } from './local-auth.js';
import type { StartAgentRun } from './routine-runs.js';

/** A scheduler tool module's default export, bound to one owner's command port. */
export type SchedulerToolModule = { withWorkspace(required: { scheduler: unknown; timeZone: string; now(): number }): {
    invoke(required: { input: unknown; signal?: AbortSignal }): Promise<unknown>;
    describeAffectedResources?(required: { input: unknown }): Promise<string[]> } };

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
const jobSchema = z.object({ input: z.record(z.string(), z.unknown()) });
const runJobSchema = z.object({ job: jobSchema.optional(), patch: z.object({ job: jobSchema.optional() }).optional() });
// Jini accepts these, but a run here starts over the chat path, which would silently drop them.
const unsupportedRunFields = {
    agentId: 'Scheduled runs use the default assistant; leave it out.',
    model: 'Scheduled runs use the default model; leave it out.',
    skillId: 'Ask for the skill by name inside job.input.prompt instead.',
};

function unsupportedRunField({ value }: { value: unknown }): string | undefined {
    const parsed = runJobSchema.safeParse(value);
    const input = parsed.success ? (parsed.data.job ?? parsed.data.patch?.job)?.input : undefined;
    const field = Object.entries(unsupportedRunFields).find(([name]) => input?.[name] !== undefined);
    return field && 'job.input.' + field[0] + ' is not supported. ' + field[1];
}
const codes: Readonly<Record<string, AppError['code']>> = { ABORTED: 'cancelled', SCHEDULER_UNAVAILABLE: 'unavailable', SCHEDULER_FAILED: 'unavailable' };

type CallInput = { entry: ToolEntry; context: CallContext; value: unknown; signal?: AbortSignal };

const day = 86_400_000;
const deleteNote = '.\nApproval: shows an approval card. To stop it for now but keep it, use om_scheduler_pause, which needs none';

/** Every assistant run costs the owner's AI account, so a saved one says how many to expect. */
function howOften({ saved, now }: { saved: unknown; now: number }): string {
    const routine = saved as Routine;
    if (routine.job?.kind !== 'agent-run' || !routine.enabled || routine.schedule.kind === 'once') return '';
    const count = ({ to }: { to: number }) => listRoutineOccurrences([routine], { from: now, to }).length;
    // A week is only walked for schedules that run at most daily, so frequent ones stay cheap.
    // Plus one so the run exactly a day from now is counted.
    const daily = count({ to: now + day + 1 });
    if (daily > 1) return ' Also say how often it runs and that this means about ' + daily + ' runs a day on their AI account.';
    // A week may contain zero or one monthly occurrence. Describe the actual slot instead of extrapolating.
    const weekly = count({ to: now + 7 * day });
    if (weekly > 1) return ' Also say this means ' + weekly + ' runs in the next seven days on their AI account.';
    const next = routine.nextRunAt == null ? undefined : new Date(routine.nextRunAt);
    return next ? ' Also say when the next run on their AI account is due. Convert ' + next.toISOString() + ' to the schedule time zone.' : '';
}

/** The assistant and the owner only see failure text that carries a declared marker; without it the reason is replaced. */
function schedulerRefusal({ message, code = 'invalid_input' }: { message: string; code?: AppError['code'] }): Outcome<never> {
    return localFailure({ code, message: (schedulerRefusalDetail + ' ' + message).replace(/\s+/g, ' ').slice(0, 1000) });
}

/** Map a plugin result to an Outcome. The plugin's refusal messages say what to fix, so they pass through.
 * @complexity O(result bytes). */
function toOutcome(required: { entry: ToolEntry; result: unknown; now: number }): Outcome<unknown> {
    const refused = z.object({ error: z.string().max(64), message: z.string() }).safeParse(required.result);
    if (refused.success) return schedulerRefusal({ code: codes[refused.data.error], message: refused.data.message.slice(0, 500) + ' (' + refused.data.error + ')' });
    const value = confirmingTools.has(required.entry.name)
        ? { saved: required.result, tellOwner: confirmToOwner + howOften({ saved: required.result, now: required.now }) } : required.result;
    if (!fitsToolOutput({ value })) return schedulerRefusal({ message: 'The schedule list or history is too long. Ask for one schedule by id, or use offset and limit.' });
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
    const bind = (input: Pick<CallInput, 'entry' | 'context'>) => required.plugin.modules[input.entry.module]!
        .withWorkspace({ scheduler: required.port(input), timeZone: required.timeZone, now: required.now });
    const call = async (input: CallInput) => {
        const unsupported = unsupportedRunField({ value: input.value });
        if (unsupported) return unsentRefusal({ result: schedulerRefusal({ message: unsupported }) });
        if (required.isScheduledRun?.({ runId: input.context.runId }) && startsMoreRuns(input))
            return unsentRefusal({ result: schedulerRefusal({ code: 'forbidden', message: refusedInScheduledRun }) });
        const bound = bind(input);
        return toOutcome({ entry: input.entry, now: required.now(), result: await bound.invoke({ input: input.value, signal: input.signal }) });
    };
    const review: Review = async input => deleteReview({ value: input.value, describe: () => bind(input).describeAffectedResources!({ input: input.value }) });
    return { ok: true, value: manifest.data.tools.map(entry => definition({ entry, call, review })) };
}

type Review = (input: { entry: ToolEntry; context: CallContext; value: unknown }) => ReturnType<NonNullable<OmToolDefinition['prepareReview']>>;

/** Deleting removes a schedule's history from view for good, so it asks first. */
async function deleteReview(required: { value: unknown; describe(): Promise<string[]> }): ReturnType<Review> {
    let named: string[];
    try { named = await required.describe(); }
    catch { return localFailure({ code: 'invalid_input', message: 'No schedule has that id. List schedules to get a current id.' }); }
    return { ok: true as const, value: {
        reviewTitle: 'Delete this schedule permanently?',
        reviewFacts: [
            { label: 'Schedule', value: named.join(', ') },
            { label: 'What happens', value: 'It will not run again, and its run history no longer shows. This cannot be undone.' },
        ] } };
}

function definition({ entry, call, review }: { entry: ToolEntry; call(input: CallInput): Promise<Outcome<unknown>>; review: Review }): OmToolDefinition {
    const deletes = entry.name === 'scheduler_delete';
    const base = serviceDefinition({ name: 'om_' + entry.name, capability: entry.description.replace(/\.$/, '') + (deletes ? deleteNote : ''), schema: inputSchema,
        policy: entry.effect, invoke: input => call({ entry, ...input }),
        ...(deletes ? { prepareReview: input => review({ entry, ...input }) } : {}) });
    // Model APIs reject a top-level oneOf. The plugin re-validates every field at invoke time.
    const { oneOf: _oneOf, ...schema } = entry.inputSchema;
    return { ...base, inputSchema: schema, ...searchFields({ entry }) };
}
