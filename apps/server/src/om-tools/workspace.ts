import { idSchema, pageQuerySchema, parseBoundary, recentEventsSchema, workspaceLanguageSchema, type Locale, type Outcome, type CallContext } from '@open-marketing/contracts';
import { z } from 'zod';
import { type OwnerServices, readStudioSnapshot } from '../inbound/owner.js';
import { localFailure } from '../composition/local-auth.js';
import type { OmFeatureServices } from './feature-services.js';
import { serviceDefinition } from './service-definition.js';
import { routes } from '../cli/http.js';

export function currentWorkspaceDefinitions() {
    const empty = z.strictObject({});
    return [
        serviceDefinition({ name: 'om_workspace_current', capability: 'Workspace current', schema: empty, policy: 'read',
            invoke: async ({ context }) => ({ ok: true, value: context.scope }) }),
    ];
}

/** The owner routes and tools share the same scoped language binding and boot-local buffer. */
export function workspaceSettingsDefinitions({ services }: { services: OwnerServices }) {
    return [
        serviceDefinition({ name: 'om_workspace_language_get', capability: 'Workspace language', policy: 'read', schema: z.strictObject({}),
            outputSchema: workspaceLanguageSchema, invoke: async ({ context }) => languageReceipt({
                result: await services.ownerLanguage?.read({ scope: context.scope }),
            }) }),
        serviceDefinition({ name: 'om_workspace_language_set', capability: 'Set workspace language', policy: 'write', ownerOnly: true,
            schema: workspaceLanguageSchema, outputSchema: workspaceLanguageSchema, invoke: async ({ context, value }) => languageReceipt({
                result: await services.ownerLanguage?.write({ scope: context.scope, locale: value.locale }),
            }) }),
        serviceDefinition({ name: 'om_dev_events_list', capability: 'Recent local Developer events (newest 25, oldest first)', policy: 'read', schema: z.strictObject({}),
            outputSchema: recentEventsSchema, invoke: async () => {
                if (!services.recentEvents) return localFailure({ message: 'Local events unavailable' });
                const parsed = parseBoundary({ schema: recentEventsSchema, input: services.recentEvents.recent({}) });
                return parsed.ok ? { ok: true, value: { items: parsed.value.items.slice(-25) } } : parsed;
            } }),
    ];
}

function languageReceipt({ result }: { result?: Outcome<Locale> }): Outcome<{ locale: Locale }> {
    if (!result) return localFailure({ message: 'Workspace language unavailable' });
    return result.ok ? { ok: true, value: { locale: result.value } } : result;
}

export function accountBindingDefinitions({ services }: { services: Pick<OmFeatureServices, 'accountBindings'> }) {
    if (!services.accountBindings) return [];
    return [
        serviceDefinition({ name: 'om_account_binding_get', capability: 'Account binding lookup', policy: 'read', schema: z.strictObject({ externalAccountId: idSchema, pluginId: idSchema.optional() }),
            invoke: ({ context, value, signal }) => services.accountBindings!.find({ context, ...value }, { signal }) }),
    ];
}

export function workspaceListDefinitions({ services }: { services: Pick<OmFeatureServices, 'workspaces'> }) {
    if (!services.workspaces) return [];
    return [
        serviceDefinition({ name: "om_workspaces_list", capability: "Workspace list", policy: "read", schema: pageQuerySchema,
            invoke: ({ context, value: query, signal }) => services.workspaces!.list({ context, query }, { signal }) }),
    ];
}

/** Named owner read models call their owning service directly and validate the CLI wire schema.
 * The dispatcher still admits the original caller; serviceDefinition projects read identity only.
 */
export function ownerReadDefinitions({ services }: { services: OwnerServices }) {
    const empty = z.strictObject({});
    return [
        serviceDefinition({ name: 'om_status', capability: 'Server status', schema: empty, policy: 'read', ownerRoute: 'status', outputSchema: routes.status.schema,
            invoke: async () => ({ ok: true, value: { ready: true, mode: 'local' } }) }),
        serviceDefinition({ name: 'om_studio_snapshot', capability: 'Studio snapshot', schema: empty, policy: 'read', ownerRoute: 'snapshot', outputSchema: routes.snapshot.schema,
            invoke: ({ context }) => readStudioSnapshot({ services, context }) }),
    ];
}

export function chartProviderDefinitions(required: { chartProviders?: (required: { context: CallContext }) => Promise<Outcome<z.infer<typeof routes.chartProviders.schema>>> }) {
    const empty = z.strictObject({});
    return [
        serviceDefinition({ name: 'om_chart_providers_list', capability: 'Chart provider inventory', schema: empty, policy: 'read', ownerRoute: 'chartProviders', outputSchema: routes.chartProviders.schema,
            invoke: async ({ context }) => required.chartProviders?.({ context }) ?? localFailure({ message: 'Chart providers unavailable' }) }),
    ];
}
