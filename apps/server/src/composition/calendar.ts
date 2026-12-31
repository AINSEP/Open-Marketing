import { createHash } from 'node:crypto';
import type Database from 'better-sqlite3';
import { z } from 'zod';
import { calendarRefusalDetail, toolDescriptorSchema, type AppError, type CallContext, type Outcome, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import { serviceDefinition, workspaceItemReview } from '../om-tools/service-definition.js';
import type { OmToolDefinition } from '../om-tool-types.js';
import { scheduleRange } from './organic-schedule-store.js';
import { localFailure } from './local-auth.js';

function scheduledPosts(scope: { context: CallContext; session: SqlSession }) {
    return { id: 'scheduled-posts', label: 'Scheduled posts',
        async list({ start, end, signal }: { start: string; end: string; signal: AbortSignal }) {
            signal.throwIfAborted();
            const rows = await scheduleRange({ ...scope, start: Date.parse(start), end: Date.parse(end) });
            return rows.map(({ scheduleId, scheduledAt, timeZone }) => ({
                id: scheduleId, title: 'Scheduled post', start: new Date(scheduledAt).toISOString(), timeZone, allDay: false,
            }));
        } };
}

/** The synchronous better-sqlite3 subset the Jini calendar store prepares its statements on. */
export type CalendarSqlite = Pick<Database.Database, 'exec' | 'prepare'>;
type CalendarInvocation = { invoke(required: { input: unknown; signal?: AbortSignal }): Promise<unknown> };
/** A calendar tool module's default export: unbound, it refuses; bound, it reads and writes one workspace store. */
export type CalendarToolModule = { withWorkspace(required: { store: unknown; timeZone: string; eventSources: ReturnType<typeof scheduledPosts>[] }): CalendarInvocation };

/** The Jini Calendar agent plugin as Open Marketing consumes it. `manifest` is the plugin's own
 * jini-agent-tools.json, `modules` maps each manifest `module` path to that file's default export,
 * and `createSqliteCalendarStore` comes from the plugin's lib/sqlite-store.mjs.
 * calendar-package.ts builds it from the installed package when OM bundles the Calendar.
 * TODO(jini-calendar-release): @jini-ai/agent-plugins 0.7.16 (OM's pin) does not ship the calendar, so
 * content/agent-plugins/calendar/package-source.json lands with the version bump that does.
 */
export type CalendarPlugin = {
    manifest: unknown;
    modules: Readonly<Record<string, CalendarToolModule>>;
    createSqliteCalendarStore(required: { db: CalendarSqlite; workspaceId: string }): unknown;
};

// The manifest belongs to the Jini package, so keys added in a later Jini release are ignored, not fatal.
// Jini 0.7.33 added `purpose` and `metadata`; OM reads `metadata.search` for tool search.
const searchSchema = z.object({ keywords: z.union([z.string().max(512), z.array(z.string().max(120)).max(20)]).optional(),
    queries: z.array(z.string().max(200)).max(5).optional() });
const toolEntrySchema = z.object({
    name: z.string().regex(/^calendar_[a-z_]{1,40}$/), description: z.string().min(1).max(1024),
    effect: z.enum(['read', 'write', 'destructive']), module: z.string().regex(/^tools\/[a-z-]{1,40}\.mjs$/),
    inputSchema: toolDescriptorSchema.shape.inputSchema,
    metadata: z.object({ search: searchSchema.optional() }).optional(),
});
const manifestSchema = z.object({ schemaVersion: z.literal(1), tools: z.array(toolEntrySchema).min(1).max(16) });
type ToolEntry = z.infer<typeof toolEntrySchema>;
const inputMaxBytes = 16_384;
// The plugin validates every field itself (keys, times, recurrence); OM bounds and shapes the envelope.
const inputSchema = z.record(z.string(), z.unknown()).refine(value => Buffer.byteLength(JSON.stringify(value)) <= inputMaxBytes, 'Calendar input exceeds 16 KiB');
const resultSchema = z.union([z.strictObject({ error: z.string().max(64) }), z.record(z.string(), z.unknown())]);
const storesMax = 64;
const refusals: Readonly<Record<string, { code: AppError['code']; message: string }>> = {
    NOT_FOUND: { code: 'invalid_input', message: 'No calendar event with that eventId exists in this workspace (NOT_FOUND). List events to get a current eventId.' },
    CHANGED: { code: 'conflict', message: 'The calendar event changed after it was read (CHANGED). Get it again and retry with its current etag.' },
    ABORTED: { code: 'cancelled', message: 'The calendar request was cancelled (ABORTED).' },
    EVENT_MISMATCH: { code: 'invalid_input', message: 'currentTitle or currentStart does not match that calendar event (EVENT_MISMATCH). Get the event again and pass its title and start.' },
    CALENDAR_UNAVAILABLE: { code: 'unavailable', message: 'Calendar storage is unavailable for this workspace (CALENDAR_UNAVAILABLE).' },
    CALENDAR_PAGE_UNAVAILABLE: { code: 'unavailable', message: 'Open Marketing cannot control the calendar page yet (CALENDAR_PAGE_UNAVAILABLE).' },
    SOURCE_PREFERENCES_UNAVAILABLE: { code: 'unavailable', message: 'Open Marketing does not save which calendar sources are shown yet (SOURCE_PREFERENCES_UNAVAILABLE).' },
    KIND_PREFERENCES_UNAVAILABLE: { code: 'unavailable', message: 'Open Marketing does not save which calendar item kinds are shown yet (KIND_PREFERENCES_UNAVAILABLE).' },
};

/** One plugin store per authenticated owner/workspace, keyed like add-on state roots. */
export function scopeKey(required: { context: CallContext }): string {
    return createHash('sha256').update(JSON.stringify([required.context.scope.ownerId, required.context.scope.workspaceId])).digest('hex');
}

// The shared tool result must be strict JSON. Host points can carry an explicit undefined end.
function calendarOutput(result: Record<string, unknown>) {
    if (!Array.isArray(result.events)) return result;
    const events = result.events.map(event => {
        if (!event || typeof event !== 'object' || Array.isArray(event)) return event;
        return Object.fromEntries(Object.entries(event).filter(([, value]) => value !== undefined));
    });
    return { ...result, events };
}

/** Map a plugin result to an Outcome. Plugin refusals carry only reviewed codes; any other code is shown as received.
 * @complexity O(result bytes) validation. */
function toOutcome(required: { result: unknown; missingIsEmpty?: boolean }): Outcome<unknown> {
    const parsed = resultSchema.safeParse(required.result);
    if (!parsed.success) return localFailure({ message: 'The calendar plugin returned an unexpected result (CALENDAR_RESULT_INVALID).' });
    if (typeof parsed.data.error !== 'string') return { ok: true, value: calendarOutput(parsed.data) };
    if (parsed.data.error === 'NOT_FOUND' && required.missingIsEmpty) return { ok: true, value: { found: false } };
    const code = /^[A-Z_]{1,40}$/.test(parsed.data.error) ? parsed.data.error : 'CALENDAR_UNAVAILABLE';
    const refusal = refusals[code] ?? { code: 'invalid_input' as const, message: 'The input is not valid (' + code + '). See the calendar skill for time, range and recurrence rules.' };
    // The assistant and the owner only see failure text that carries a declared marker.
    return localFailure({ code: refusal.code, message: calendarRefusalDetail + ' ' + refusal.message });
}

/** The bundled Jini Calendar's manifest name; the add-on catalog keys its trust verdict by it. */
export const calendarPluginId = 'calendar';

/** Bind the Jini Calendar tools to Open Marketing's server-owned SQLite connection, one store per workspace.
 * Invariant: the calendar store issues synchronous statements on `db`. Every store construction and
 * tool call therefore runs inside `unit.transaction`, which holds the connection's exclusive FIFO lease
 * and its open transaction, so no other caller's transaction can interleave with calendar statements.
 * The store creates its own `agent_plugin_calendar_*` tables on first use, inside that transaction.
 * @example bindCalendarTools({ plugin, db: native, unit: database.unit, timeZone: config.timezone });
 * @returns One om_calendar_* definition per manifest tool, or a failure naming the invalid plugin manifest.
 * @complexity O(tools) construction, no I/O; each call is one leased transaction plus the plugin's own query cost.
 */
export function bindCalendarTools(required: { plugin: CalendarPlugin; db: CalendarSqlite; unit: UnitOfWork; timeZone: string }): Outcome<readonly OmToolDefinition[]> {
    const manifest = manifestSchema.safeParse(required.plugin.manifest);
    if (!manifest.success) return localFailure({ message: 'The calendar plugin tool manifest is invalid (CALENDAR_MANIFEST_INVALID).' });
    const missing = manifest.data.tools.find(entry => typeof required.plugin.modules[entry.module]?.withWorkspace !== 'function');
    if (missing) return localFailure({ message: 'The calendar plugin is missing the tool module ' + missing.module + ' (CALENDAR_MODULE_MISSING).' });
    const stores = new Map<string, unknown>();
    const storeFor = ({ context }: { context: CallContext }) => {
        const key = scopeKey({ context });
        const store = stores.get(key) ?? required.plugin.createSqliteCalendarStore({ db: required.db, workspaceId: key });
        stores.delete(key);
        stores.set(key, store);
        const oldest = stores.keys().next().value;
        if (stores.size > storesMax && oldest !== undefined) stores.delete(oldest);
        return store;
    };
    const call = (input: { entry: ToolEntry; context: CallContext; value: unknown; signal?: AbortSignal; missingIsEmpty?: boolean }) => required.unit.transaction({ work: async ({ session }) => {
        const bound = required.plugin.modules[input.entry.module]!.withWorkspace({ store: storeFor(input), eventSources: [scheduledPosts({ context: input.context, session })], timeZone: required.timeZone });
        return toOutcome({ result: await bound.invoke({ input: input.value, signal: input.signal }), missingIsEmpty: input.missingIsEmpty });
    } });
    const getEntry = manifest.data.tools.find(entry => entry.name === 'calendar_get_event');
    return { ok: true, value: manifest.data.tools.map(entry => definition({ entry, getEntry, call })) };
}

function definition(required: { entry: ToolEntry; getEntry?: ToolEntry;
    call(input: { entry: ToolEntry; context: CallContext; value: unknown; signal?: AbortSignal; missingIsEmpty?: boolean }): Promise<Outcome<unknown>> }): OmToolDefinition {
    const { entry, getEntry, call } = required;
    const review = entry.effect === 'destructive' && getEntry ? {
        async prepareReview(input: { context: CallContext; value: Record<string, unknown>; signal?: AbortSignal }) {
            const found = await call({ entry: getEntry, context: input.context, value: { eventId: input.value.eventId }, signal: input.signal });
            if (!found.ok) return found;
            const event = (found.value as { event?: { title?: unknown } }).event;
            const title = input.value.scope === 'occurrence' ? 'Cancel this calendar occurrence?' : 'Delete this calendar event permanently?';
            return workspaceItemReview({ title, name: typeof event?.title === 'string' ? event.title : String(input.value.eventId), kind: 'Calendar event' });
        },
    } : {};
    const base = serviceDefinition({ name: 'om_' + entry.name, capability: entry.description.replace(/\.$/, ''), schema: inputSchema, policy: entry.effect,
        ...review, invoke: input => call({ entry, ...input, missingIsEmpty: entry.name === 'calendar_get_event' }) });
    // Expose the plugin's own input schema; the plugin re-validates every field at invoke time.
    return { ...base, inputSchema: entry.inputSchema, ...searchFields({ entry }) };
}

export function searchFields(required: { entry: Pick<ToolEntry, 'metadata'> }) {
    const search = required.entry.metadata?.search;
    if (!search) return {};
    const keywords = typeof search.keywords === 'string' ? [search.keywords] : search.keywords ?? [];
    return { search: { keywords, queries: search.queries ?? [] } };
}
