import { diagnosticClearDefinitions } from './diagnostic-clear.js';
import { productUsageSettingsSchema } from '@open-marketing/contracts';
import { observabilityAppVersionSchema, observabilitySummarySchema, observabilityWindowSchema, traceDetailSchema, traceIdSchema } from '@open-marketing/contracts';
import { createHash } from 'node:crypto';
import { chartProviderCursorSchema, chartProviderPageSchema, idSchema, pageQuerySchema, memorySnapshotSchema, parseBoundary, recentEventsSchema, workspaceLanguageSchema, type Locale, type Outcome, type CallContext, type ChartProviderList } from '@open-marketing/contracts';
import { z } from 'zod';
import { type OwnerServices, readStudioSnapshot } from '../inbound/owner.js';
import { localFailure } from '../composition/local-auth.js';
import { readWorkspaceTime, type WorkspaceClock } from '../composition/local-calendar.js';
import type { OmFeatureServices } from './feature-services.js';
import { diagnosticExportDefinitions } from './diagnostic-export.js';
import { serviceDefinition } from './service-definition.js';
import { routes } from '../cli/http.js';

export function currentWorkspaceDefinitions({ workspaceClock }: { workspaceClock?: WorkspaceClock }) {
    const empty = z.strictObject({});
    return [
        { ...serviceDefinition({ name: 'om_workspace_current', capability: `Show the current workspace and its date, time and time zone.
Use when: You need to identify the active workspace or resolve a relative date or time.
Don't use when: You want to browse other workspaces — use om_workspaces_list instead.
Arguments: The authenticated session supplies the active workspace.
Returns: ownerId, workspaceId, nowIso, nowEpochMs, timeZone, localDate and localWeekday. Use the local date and time zone for relative scheduling.
Side effects: None; read-only.
Fails when: Unexpected arguments are supplied to this zero-input lookup (invalid_input)`, schema: empty, policy: 'read',
            invoke: async ({ context }) => ({ ok: true, value: { ...context.scope, ...(workspaceClock && readWorkspaceTime(workspaceClock)) } }) }),
            search: { keywords: ['current workspace', 'active', 'where am I'],
                queries: ['Which workspace am I in?', 'What\'s the name of this workspace?'] } },
    ];
}

const observabilityToolInput = z.strictObject({ appVersion: observabilityAppVersionSchema.optional().describe('Only the records of one app release, for example 0.1.6; all releases when omitted.'), window: observabilityWindowSchema.optional().describe('How far back to summarize: 1h, 24h (default), 7d, 30d or all kept records.'),
    traceId: traceIdSchema.optional().describe('Trace ID of one slow example, to see that request step by step.') });

/** The owner routes and tools share the same scoped language binding and boot-local buffer. */
export function workspaceSettingsDefinitions({ services }: { services: OwnerServices }) {
    return [
        { ...serviceDefinition({ name: 'om_workspace_language_get', capability: `Show the saved language for this workspace.
Use when: You want to check the locale used by the app and assistant.
Don't use when: You need to change the saved locale — use om_workspace_language_set instead.
Arguments: The lookup uses the active workspace. An unset locale defaults to English.
Returns: An object with locale. Read it to identify the current language setting.
Side effects: None; read-only.
Fails when: The workspace language preference cannot be read (unavailable)`, policy: 'read', schema: z.strictObject({}),
            outputSchema: workspaceLanguageSchema, invoke: async ({ context }) => languageReceipt({
                result: await services.ownerLanguage?.read({ scope: context.scope }),
            }) }),
            search: { keywords: ['language', 'locale', 'preferences'],
                queries: ['What language is this workspace set to?', 'Is my workspace set to English?'] } },
        { ...serviceDefinition({ name: 'om_workspace_language_set', capability: `Change the workspace language preference.
Use when: You want Studio or future assistant turns to use a different available language.
Don't use when: You only want to check the existing preference — use om_workspace_language_get instead.
Arguments: Use a supported locale code for the requested language.
Returns: An object with the saved locale. Read locale to confirm the choice.
Side effects: Updates the saved language. It does not translate existing messages or records.
Fails when: The locale is unsupported (invalid_input) or the language preference cannot be saved (unavailable)`, policy: 'write', sideEffects: 'local-preference',
            schema: workspaceLanguageSchema, outputSchema: workspaceLanguageSchema, invoke: async ({ context, value }) => languageReceipt({
                result: await services.ownerLanguage?.write({ scope: context.scope, locale: value.locale }),
            }) }),
            search: { keywords: ['switch language', 'locale', 'preferences'],
                queries: ['Can you switch this workspace to French?', 'Set my workspace language to English.'] } },
        ...usageSharingDefinitions({ services }),
        ...diagnosticExportDefinitions({ settings: services.observability?.exportSettings }),
        ...diagnosticClearDefinitions({ clear: services.observability?.clear }),
        { ...serviceDefinition({ name: 'om_diagnostics_memory_get', capability: `Show the app's local memory and CPU use.
Use when: The app seems slow or you want to inspect resource use by the app, server or agent.
Don't use when: You are looking for recent errors or developer events — use om_dev_events_list instead.
Arguments: The tool uses the current computer's diagnostics. Unmeasured values are returned as null.
Returns: A snapshot with total and process groups. Inspect memoryWarning and cpuWarning for warnings.
Side effects: None; read-only.
Fails when: The local memory diagnostics view is unavailable (unavailable) or its output fails validation (invalid_input)`, policy: 'read',
            schema: z.strictObject({}), outputSchema: memorySnapshotSchema, invoke: async () => {
                if (!services.memory) return localFailure({ message: 'Memory view unavailable' });
                return parseBoundary({ schema: memorySnapshotSchema, input: await services.memory.get({ panelOpen: false }) });
            } }),
            search: { keywords: ['slow', 'RAM', 'CPU', 'memory usage'],
                queries: ['Why is this app using so much memory?', 'How much CPU is the assistant using?'] } },
        { ...serviceDefinition({ name: 'om_observability_summary', capability: `Show how long pages, requests, database queries and jobs took: the speed and errors on the Observability page.
Use when: Someone says a page or action is slow, or asks for response times, percentiles or failures.
Don't use when: You need current memory or CPU readings — use om_diagnostics_memory_get instead.
Arguments: window is 1h, 24h (default), 7d, 30d or all. Pass appVersion to select one release. Pass traceId from a slow example to see that one request step by step.
Returns: Groups with count, failures, p50Ms, p90Ms, p95Ms, p99Ms and slowest trace ids, slowest p95 first; or one trace's spans.
Side effects: None; read-only.
Fails when: The timing records are not available (unavailable)`, policy: 'read', schema: observabilityToolInput,
            invoke: async ({ value }) => {
                if (!services.observability) return localFailure({ message: 'Timing records unavailable' });
                if (value.traceId) return parseBoundary({ schema: traceDetailSchema, input: services.observability.trace({ traceId: value.traceId }) });
                const summary = await services.observability.summary({ window: value.window ?? '24h', appVersion: value.appVersion });
                // The tool answer stays small enough to read; the screen shows every group.
                return parseBoundary({ schema: observabilitySummarySchema, input: { ...summary, groups: summary.groups.slice(0, 50) } });
            } }),
            search: { keywords: ['observability', 'diagnostics', 'speed', 'errors', 'slow', 'performance', 'response time', 'latency', 'p95', 'trace'],
                queries: ['Why is this page so slow?', 'How long do my pages take to load?'] } },
        { ...serviceDefinition({ name: 'om_dev_events_list', capability: `Show recent local developer events.
Use when: You want to see what just happened in the app or check recent diagnostic events.
Don't use when: You need current memory or CPU readings — use om_diagnostics_memory_get instead.
Arguments: Uses the local event buffer, with the most recent 25 events at most.
Returns: An items array in oldest-first order within the batch.
Side effects: None; read-only.
Fails when: The local developer event feed is not bound (unavailable)`, policy: 'read', schema: z.strictObject({}),
            outputSchema: recentEventsSchema, invoke: async () => {
                if (!services.recentEvents) return localFailure({ message: 'Local events unavailable' });
                const parsed = parseBoundary({ schema: recentEventsSchema, input: services.recentEvents.recent({}) });
                return parsed.ok ? { ok: true, value: { items: parsed.value.items.slice(-25) } } : parsed;
            } }),
            search: { keywords: ['developer log', 'debug', 'recent events'],
                queries: ['Can you show me the latest developer log?', 'What just happened in the local app?'] } },
    ];
}

/** The same switch Settings shows. Off stops the local record and any connected analytics service. */
function usageSharingDefinitions({ services }: { services: OwnerServices }) {
    const usage = services.usage;
    if (!usage) return [];
    return [
        { ...serviceDefinition({ name: 'om_usage_sharing_get', capability: `Show whether anonymous usage of the app is recorded.
Use when: The user asks whether the app records or sends how they use it.
Don't use when: You mean visitor tracking on the user's public pages — use om_tracking_readiness instead.
Arguments: None.
Returns: enabled. True means screens and actions are counted, never typed text or personal details.
Side effects: None; read-only.
Fails when: The setting cannot be read (unavailable)`, policy: 'read', schema: z.strictObject({}),
            outputSchema: productUsageSettingsSchema, invoke: async () => ({ ok: true as const, value: usage.settings({}) }) }),
            search: { keywords: ['anonymous usage', 'product analytics', 'telemetry'],
                queries: ['Is my usage of this app being recorded or shared?', 'Do you send analytics about how I use Open Marketing?'] } },
        { ...serviceDefinition({ name: 'om_usage_sharing_set', capability: `Turn recording of anonymous app usage on or off.
Use when: The user asks to stop or restart recording or sharing how they use the app.
Don't use when: You want to change visitor tracking on public pages — use Tracking setup instead.
Arguments: enabled false stops it, true allows it.
Returns: enabled, the saved choice.
Side effects: Saves the switch. Off stops new usage events at once; it does not delete ones already sent.
Fails when: The setting cannot be saved (unavailable)`, policy: 'write', sideEffects: 'local-preference',
            schema: productUsageSettingsSchema, outputSchema: productUsageSettingsSchema,
            invoke: async ({ value }) => ({ ok: true as const, value: await usage.setSettings(value) }) }),
            search: { keywords: ['anonymous usage', 'stop analytics', 'opt out'],
                queries: ['Stop recording how I use the app.', 'Turn anonymous usage recording back on.'] } },
    ];
}

function languageReceipt({ result }: { result?: Outcome<Locale> }): Outcome<{ locale: Locale }> {
    if (!result) return localFailure({ message: 'Workspace language unavailable' });
    return result.ok ? { ok: true, value: { locale: result.value } } : result;
}

export function accountBindingDefinitions({ services }: { services: Pick<OmFeatureServices, 'accountBindings'> }) {
    if (!services.accountBindings) return [];
    return [
        { ...serviceDefinition({ name: 'om_account_binding_get', capability: `Look up the workspace binding for an external account.
Use when: You want to find which saved integration connection owns a particular account ID.
Don't use when: You need to link a newly discovered account — use om_account_bind instead.
Arguments: Use the exact external account ID. Omit it when unknown. Include the pluginId when it could match multiple providers.
Returns: A binding or null. Use connectionId and externalAccountId for later calls.
Side effects: None; read-only.
Fails when: The account ID matches multiple providers without a plugin filter (conflict), or workspace access is denied (forbidden)`, policy: 'read', schema: z.strictObject({ externalAccountId: idSchema.or(z.literal('')).optional().describe('Account ID assigned by the external platform, if known.'), pluginId: idSchema.optional().describe('Plugin ID to disambiguate account IDs shared by providers.') }),
            invoke: async ({ context, value: { externalAccountId, pluginId }, signal }) => externalAccountId
                ? services.accountBindings!.find({ context, externalAccountId, pluginId }, { signal })
                : { ok: true, value: null } }),
            search: { keywords: ['connected account', 'account mapping', 'linked'],
                queries: ['Is this ad account linked here?', 'Which workspace is this account bound to?'] } },
    ];
}

export function workspaceListDefinitions({ services }: { services: Pick<OmFeatureServices, 'workspaces'> }) {
    if (!services.workspaces) return [];
    return [
        { ...serviceDefinition({ name: "om_workspaces_list", capability: `List workspaces the current owner can access.
Use when: You need to find a saved workspace ID or see which workspaces are available.
Don't use when: You need only the active workspace — use om_workspace_current instead.
Arguments: Pass cursor from the returned page to continue the list.
Returns: A workspace page. Use workspaceId from an entry to identify that workspace.
Side effects: None; read-only.
Fails when: Workspace listing is cancelled (cancelled) or the backing directory cannot be read (unavailable)`, policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.workspaces!.list({ context, query }, { signal }) }),
            search: { keywords: ['workspace list', 'available workspaces', 'find workspace ID'],
                queries: ['What workspaces do I have?', 'Show me all my workspaces.'] } },
    ];
}

/** Named owner read models call their owning service directly and validate the CLI wire schema.
 * The dispatcher still admits the original caller; serviceDefinition projects read identity only.
 */
export function ownerReadDefinitions({ services }: { services: OwnerServices }) {
    const empty = z.strictObject({});
    return [
        { ...serviceDefinition({ name: 'om_status', capability: `Check whether the local Open Marketing server responds.
Use when: You need a quick local server health check.
Don't use when: You want the workspace's campaigns, approvals and activity — use om_studio_snapshot instead.
Arguments: This check uses the connected server and takes no parameters.
Returns: ready and mode. A successful response reports ready true in local mode.
Side effects: None; read-only.
Fails when: Unexpected parameters are supplied to this health check (invalid_input)`, schema: empty, policy: 'read', ownerRoute: 'status', outputSchema: routes.status.schema,
            invoke: async () => ({ ok: true, value: { ready: true, mode: 'local' } }) }),
            search: { keywords: ['server health', 'online', 'status'],
                queries: ['Is the server up?', 'Is Open Marketing running right now?'] } },
        { ...serviceDefinition({ name: 'om_studio_snapshot', capability: `Read a data snapshot of the current Studio workspace.
Use when: You want an overview of the workspace, campaign rows, approvals and generation allowance.
Don't use when: You only need to check whether the server is available — use om_status instead.
Arguments: The current workspace determines all records included in the snapshot.
Returns: A workspace projection with rows, cards, allowance and contributions. Use rows for the visible campaign data.
Side effects: None; read-only.
Fails when: The Studio snapshot exceeds its display limit (limit_exceeded) or an underlying read fails`, schema: empty, policy: 'read', ownerRoute: 'snapshot', outputSchema: routes.snapshot.schema,
            invoke: ({ context }) => readStudioSnapshot({ services, context }) }),
            search: { keywords: ['studio state', 'app snapshot', 'workspace overview'],
                queries: ['What\'s currently in Studio?', 'Can you show me a snapshot of Studio?'] } },
    ];
}

export function chartProviderDefinitions(required: { chartProviders?: (required: { context: CallContext }) => Promise<Outcome<z.infer<typeof routes.chartProviders.schema>>> }) {
    const query = z.strictObject({ page: z.strictObject({ cursor: chartProviderCursorSchema.optional().describe('Exact cursor from the previous provider page.') }).optional().describe('Opt in to paginated results and optionally continue a previous page.') });
    return [
        { ...serviceDefinition({ name: 'om_chart_providers_list', capability: `List available chart rendering providers and their capabilities.
Use when: You need to see the chart styles and providers Studio can render.
Don't use when: You are ready to present retrieved data as a chart — use assistant_render_ui instead.
Arguments: Pass page as an empty object for a paged response and pass nextCursor to continue.
Returns: Providers with their supported chart types. A paged response includes nextCursor for continuation.
Side effects: None; read-only.
Fails when: The chart inventory has changed since the cursor was issued (conflict) or is unavailable (unavailable)`,
            schema: query, policy: 'read', ownerRoute: 'chartProviders', async invoke({ context, value }) {
                const result = await required.chartProviders?.({ context }) ?? localFailure({ message: 'Chart providers unavailable' });
                if (!result.ok) return result;
                const inventory = parseBoundary({ schema: routes.chartProviders.schema, input: result.value });
                return inventory.ok && value.page ? chartPage({ inventory: inventory.value, cursor: value.page.cursor }) : inventory;
            } }),
            search: { keywords: ['chart types', 'chart providers', 'visualization'],
                queries: ['What tools can draw charts here?', 'Which chart providers are available?'] } },
    ];
}

function chartPage({ inventory, cursor }: { inventory: ChartProviderList; cursor?: z.infer<typeof chartProviderCursorSchema> }): Outcome<unknown> {
    const revision = createHash('sha256').update(JSON.stringify(inventory)).digest('hex');
    const offset = cursor?.offset ?? 0;
    if (cursor && (cursor.revision !== revision || offset >= inventory.providers.length))
        return localFailure({ code: 'conflict', message: 'Chart inventory cursor is stale; start a new list' });
    const providers: ChartProviderList['providers'] = [];
    let bytes = 256; // Revision, continuation and JSON fields.
    for (const provider of inventory.providers.slice(offset)) {
        bytes += Buffer.byteLength(JSON.stringify(provider)) + 1;
        if (bytes >= 60000) break;
        providers.push(provider);
    }
    const next = offset + providers.length;
    if (!providers.length && next < inventory.providers.length) return localFailure({ code: 'limit_exceeded', message: 'Chart provider exceeds the page bound' });
    return parseBoundary({ schema: chartProviderPageSchema, input: { providers, revision, nextCursor: next < inventory.providers.length ? { revision, offset: next } : null } });
}
