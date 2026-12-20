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
        { ...serviceDefinition({ name: 'om_workspace_current', capability: 'Show the workspace you are using', schema: empty, policy: 'read',
            invoke: async ({ context }) => ({ ok: true, value: context.scope }) }),
            search: { keywords: ['current workspace', 'active', 'where am I'],
                queries: ['Which workspace am I in?', 'What\'s the name of this workspace?'] } },
    ];
}

/** The owner routes and tools share the same scoped language binding and boot-local buffer. */
export function workspaceSettingsDefinitions({ services }: { services: OwnerServices }) {
    return [
        { ...serviceDefinition({ name: 'om_workspace_language_get', capability: 'Show the workspace language', policy: 'read', schema: z.strictObject({}),
            outputSchema: workspaceLanguageSchema, invoke: async ({ context }) => languageReceipt({
                result: await services.ownerLanguage?.read({ scope: context.scope }),
            }) }),
            search: { keywords: ['language', 'locale', 'preferences'],
                queries: ['What language is this workspace set to?', 'Is my workspace set to English?'] } },
        { ...serviceDefinition({ name: 'om_workspace_language_set', capability: 'Change the workspace language', policy: 'write', sideEffects: 'local-preference',
            schema: workspaceLanguageSchema, outputSchema: workspaceLanguageSchema, invoke: async ({ context, value }) => languageReceipt({
                result: await services.ownerLanguage?.write({ scope: context.scope, locale: value.locale }),
            }) }),
            search: { keywords: ['switch language', 'locale', 'preferences'],
                queries: ['Can you switch this workspace to French?', 'Set my workspace language to English.'] } },
        { ...serviceDefinition({ name: 'om_diagnostics_memory_get', capability: 'Show how much memory and CPU Open Marketing is using. Includes warnings. Unmeasured values are null', policy: 'read',
            schema: z.strictObject({}), outputSchema: memorySnapshotSchema, invoke: async () => {
                if (!services.memory) return localFailure({ message: 'Memory view unavailable' });
                return parseBoundary({ schema: memorySnapshotSchema, input: await services.memory.get({ panelOpen: false }) });
            } }),
            search: { keywords: ['slow', 'RAM', 'CPU', 'memory usage'],
                queries: ['Why is this app using so much memory?', 'How much CPU is the assistant using?'] } },
        { ...serviceDefinition({ name: 'om_dev_events_list', capability: 'Show recent developer events from this computer. Returns up to 25, oldest first within the batch', policy: 'read', schema: z.strictObject({}),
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
        { ...serviceDefinition({ name: 'om_account_binding_get', capability: 'Check whether an external account is linked to this workspace', policy: 'read', schema: z.strictObject({ externalAccountId: idSchema, pluginId: idSchema.optional() }),
            invoke: ({ context, value, signal }) => services.accountBindings!.find({ context, ...value }, { signal }) }),
            search: { keywords: ['connected account', 'account mapping', 'linked'],
                queries: ['Is this ad account linked here?', 'Which workspace is this account bound to?'] } },
    ];
}

export function workspaceListDefinitions({ services }: { services: Pick<OmFeatureServices, 'workspaces'> }) {
    if (!services.workspaces) return [];
    return [
        { ...serviceDefinition({ name: "om_workspaces_list", capability: 'Show the workspaces you can access', policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.workspaces!.list({ context, query }, { signal }) }),
            search: { keywords: ['workspace list', 'available workspaces'],
                queries: ['What workspaces do I have?', 'Show me all my workspaces.'] } },
    ];
}

/** Named owner read models call their owning service directly and validate the CLI wire schema.
 * The dispatcher still admits the original caller; serviceDefinition projects read identity only.
 */
export function ownerReadDefinitions({ services }: { services: OwnerServices }) {
    const empty = z.strictObject({});
    return [
        { ...serviceDefinition({ name: 'om_status', capability: 'Check whether Open Marketing is running', schema: empty, policy: 'read', ownerRoute: 'status', outputSchema: routes.status.schema,
            invoke: async () => ({ ok: true, value: { ready: true, mode: 'local' } }) }),
            search: { keywords: ['server health', 'online', 'status'],
                queries: ['Is the server up?', 'Is Open Marketing running right now?'] } },
        { ...serviceDefinition({ name: 'om_studio_snapshot', capability: 'Show the current state of Studio', schema: empty, policy: 'read', ownerRoute: 'snapshot', outputSchema: routes.snapshot.schema,
            invoke: ({ context }) => readStudioSnapshot({ services, context }) }),
            search: { keywords: ['studio state', 'app snapshot'],
                queries: ['What\'s currently in Studio?', 'Can you show me a snapshot of Studio?'] } },
    ];
}

export function chartProviderDefinitions(required: { chartProviders?: (required: { context: CallContext }) => Promise<Outcome<z.infer<typeof routes.chartProviders.schema>>> }) {
    const query = z.strictObject({ page: z.strictObject({ cursor: chartProviderCursorSchema.optional() }).optional() });
    return [
        { ...serviceDefinition({ name: 'om_chart_providers_list', capability: 'Show the available chart providers. Pass page: {} and reuse nextCursor for more results',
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
