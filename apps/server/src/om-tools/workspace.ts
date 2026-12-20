import { createHash } from 'node:crypto';
import { chartProviderCursorSchema, chartProviderPageSchema, idSchema, pageQuerySchema, memorySnapshotSchema, parseBoundary, recentEventsSchema, workspaceLanguageSchema, type Locale, type Outcome, type CallContext, type ChartProviderList } from '@open-marketing/contracts';
import { z } from 'zod';
import { type OwnerServices, readStudioSnapshot } from '../inbound/owner.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';
import { routes } from '../cli/http.js';

export function currentWorkspaceDefinitions() {
    const empty = z.strictObject({});
    return [
        { ...serviceDefinition({ name: 'om_workspace_current', capability: `Show the workspace and owner IDs for this session.
Use when: you need to identify the workspace in which tools will run.
Don't use when: you need to check whether the workspace has a provisioned record — use om_workspaces_list instead.
Arguments: Uses the current authenticated scope.
Returns: An object with workspaceId and ownerId for the active scope.
Side effects: None; read-only.
Fails when: The call includes unexpected arguments (invalid_input).`, schema: empty, policy: 'read',
            invoke: async ({ context }) => ({ ok: true, value: context.scope }) }),
            search: { keywords: ['current workspace', 'active', 'where am I'],
                queries: ['Which workspace am I in?', 'What\'s the name of this workspace?'] } },
    ];
}

/** The owner routes and tools share the same scoped language binding and boot-local buffer. */
export function workspaceSettingsDefinitions({ services }: { services: OwnerServices }) {
    return [
        { ...serviceDefinition({ name: 'om_workspace_language_get', capability: `Read the current workspace language preference.
Use when: you want to check the language used by this workspace.
Don't use when: you want to switch languages — use om_workspace_language_set instead.
Arguments: Uses the current workspace preference.
Returns: An object with locale, the saved language tag.
Side effects: None; read-only.
Fails when: The workspace language binding is unavailable (unavailable), or the call includes unexpected fields (invalid_input).`, policy: 'read', schema: z.strictObject({}),
            outputSchema: workspaceLanguageSchema, invoke: async ({ context }) => languageReceipt({
                result: await services.ownerLanguage?.read({ scope: context.scope }),
            }) }),
            search: { keywords: ['language', 'locale', 'preferences'],
                queries: ['Which locale is active here?', 'Is my workspace set to English?'] } },
        { ...serviceDefinition({ name: 'om_workspace_language_set', capability: `Change the current workspace language preference.
Use when: you want the workspace to use a different supported locale.
Don't use when: you only want to check the current setting — use om_workspace_language_get instead.
Arguments: Use a supported locale tag for this workspace.
Returns: An object with the locale returned by the preference writer.
Side effects: Updates the local workspace preference. Existing content is left as stored.
Fails when: The preference writer is unavailable (unavailable), or the locale fails input validation (invalid_input).`, policy: 'write', sideEffects: 'local-preference',
            schema: workspaceLanguageSchema, outputSchema: workspaceLanguageSchema, invoke: async ({ context, value }) => languageReceipt({
                result: await services.ownerLanguage?.write({ scope: context.scope, locale: value.locale }),
            }) }),
            search: { keywords: ['switch language', 'locale', 'preferences'],
                queries: ['Can you switch this workspace to French?', 'Set my workspace language to English.'] } },
        { ...serviceDefinition({ name: 'om_diagnostics_memory_get', capability: `Check Open Marketing's current memory and CPU usage.
Use when: the app feels slow or you want to inspect resource use and available warnings.
Don't use when: you need recent developer events — use om_dev_events_list instead.
Arguments: Takes a snapshot for the current local app session.
Returns: A diagnostic snapshot with resource measurements and warnings. Unmeasured values are null.
Side effects: None; read-only.
Fails when: The memory view is unavailable (unavailable), or its result or the request fails validation (invalid_input).`, policy: 'read',
            schema: z.strictObject({}), outputSchema: memorySnapshotSchema, invoke: async () => {
                if (!services.memory) return localFailure({ message: 'Memory view unavailable' });
                return parseBoundary({ schema: memorySnapshotSchema, input: await services.memory.get({ panelOpen: false }) });
            } }),
            search: { keywords: ['slow', 'RAM', 'CPU', 'memory usage'],
                queries: ['Why is this app using so much memory?', 'How much CPU is the assistant using?'] } },
        { ...serviceDefinition({ name: 'om_dev_events_list', capability: `Read recent developer events from this computer.
Use when: you are investigating an issue and want the local developer log.
Don't use when: you need resource measurements — use om_diagnostics_memory_get instead.
Arguments: Takes the last 25 entries available to the local event buffer.
Returns: An items array in oldest-first order within the returned batch.
Side effects: None; read-only.
Fails when: The local event buffer is unavailable (unavailable), or an invalid request or event snapshot fails validation (invalid_input).`, policy: 'read', schema: z.strictObject({}),
            outputSchema: recentEventsSchema, invoke: async () => {
                if (!services.recentEvents) return localFailure({ message: 'Local events unavailable' });
                const parsed = parseBoundary({ schema: recentEventsSchema, input: services.recentEvents.recent({}) });
                return parsed.ok ? { ok: true, value: { items: parsed.value.items.slice(-25) } } : parsed;
            } }),
            search: { keywords: ['developer log', 'debug', 'recent events'],
                queries: ['Can you show me the latest developer log?', 'What just happened in the local app?'] } },
    ];
}

function languageReceipt({ result }: { result?: Outcome<Locale> }): Outcome<{ locale: Locale }> {
    if (!result) return localFailure({ message: 'Workspace language unavailable' });
    return result.ok ? { ok: true, value: { locale: result.value } } : result;
}

export function accountBindingDefinitions({ services }: { services: Pick<OmFeatureServices, 'accountBindings'> }) {
    if (!services.accountBindings) return [];
    return [
        { ...serviceDefinition({ name: 'om_account_binding_get', capability: `Look up a workspace link for an external account.
Use when: you have a provider account ID and need its recorded connection in this workspace.
Don't use when: you want to create an account link — use om_account_bind instead.
Arguments: Use the provider's account ID as externalAccountId. Supply pluginId when you know the provider plugin.
Returns: An account binding with connectionId, or null if no match exists.
Side effects: None; read-only.
Fails when: The workspace is outside your scope (forbidden), the lookup is cancelled (cancelled), or account binding storage fails (unavailable).`, policy: 'read', schema: z.strictObject({ externalAccountId: idSchema.describe('Account ID assigned by the external provider.'), pluginId: idSchema.optional().describe('Plugin ID that identifies the provider when known.') }),
            invoke: ({ context, value, signal }) => services.accountBindings!.find({ context, ...value }, { signal }) }),
            search: { keywords: ['connected account', 'account mapping', 'linked'],
                queries: ['Is this ad account linked here?', 'Which workspace is this account bound to?'] } },
    ];
}

export function workspaceListDefinitions({ services }: { services: Pick<OmFeatureServices, 'workspaces'> }) {
    if (!services.workspaces) return [];
    return [
        { ...serviceDefinition({ name: "om_workspaces_list", capability: `Check whether the current workspace is provisioned.
Use when: you need the workspace record visible to the authenticated session.
Don't use when: you only need the active scope IDs — use om_workspace_current instead.
Arguments: This listing can show at most the current workspace. Pass a limit of 1 to check it.
Returns: An items array of workspace scopes and a null cursor.
Side effects: None; read-only.
Fails when: The listing is cancelled (cancelled), storage cannot be read (unavailable), or the query is invalid (invalid_input).`, policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.workspaces!.list({ context, query }, { signal }) }),
            search: { keywords: ['workspace list', 'available workspaces', 'provisioned workspace'],
                queries: ['What workspaces do I have?', 'Show me all my workspaces.'] } },
    ];
}

/** Named owner read models call their owning service directly and validate the CLI wire schema.
 * The dispatcher still admits the original caller; serviceDefinition projects read identity only.
 */
export function ownerReadDefinitions({ services }: { services: OwnerServices }) {
    const empty = z.strictObject({});
    return [
        { ...serviceDefinition({ name: 'om_status', capability: `Check whether the Open Marketing server is ready.
Use when: you need a quick check that the local server responds.
Don't use when: you want the Studio data behind the screen — use om_studio_snapshot instead.
Arguments: The responding server supplies its own status.
Returns: An object with ready and mode. This server reports true and local.
Side effects: None; read-only.
Fails when: The request supplies unexpected fields (invalid_input).`, schema: empty, policy: 'read', ownerRoute: 'status', outputSchema: routes.status.schema,
            invoke: async () => ({ ok: true, value: { ready: true, mode: 'local' } }) }),
            search: { keywords: ['server health', 'online', 'status'],
                queries: ['Is the server up?', 'Is Open Marketing running right now?'] } },
        { ...serviceDefinition({ name: 'om_studio_snapshot', capability: `Read the current Studio workspace snapshot.
Use when: you want the campaign, approval and allowance data currently available to Studio.
Don't use when: you only want to check that the local server responds — use om_status instead.
Arguments: The snapshot uses the authenticated workspace scope.
Returns: An object with workspace, rows, cards and allowance among its display fields. Read rows for the available records.
Side effects: None; read-only.
Fails when: The result exceeds the Studio display limit (limit_exceeded), or the snapshot fails boundary validation (invalid_input).`, schema: empty, policy: 'read', ownerRoute: 'snapshot', outputSchema: routes.snapshot.schema,
            invoke: ({ context }) => readStudioSnapshot({ services, context }) }),
            search: { keywords: ['studio state', 'app snapshot', 'workspace overview'],
                queries: ['What\'s currently in Studio?', 'Can you show me a snapshot of Studio?'] } },
    ];
}

export function chartProviderDefinitions(required: { chartProviders?: (required: { context: CallContext }) => Promise<Outcome<z.infer<typeof routes.chartProviders.schema>>> }) {
    const query = z.strictObject({ page: z.strictObject({ cursor: chartProviderCursorSchema.optional().describe('Continuation returned by the previous page.') }).optional().describe('Request a bounded page of chart providers.') });
    return [
        { ...serviceDefinition({ name: 'om_chart_providers_list', capability: `List the chart providers Studio can use.
Use when: you want to see which chart providers are available for the current workspace.
Don't use when: you need underlying Studio records — use om_studio_snapshot instead.
Arguments: Omit page for the inventory. Pass an empty page to start paginated reading.
Returns: The provider inventory, or a page with providers, revision and nextCursor. Reuse nextCursor for continuation.
Side effects: None; read-only.
Fails when: The chart service is missing (unavailable), the continuation is stale (conflict), or a provider exceeds the page bound (limit_exceeded).`,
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
