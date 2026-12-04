import { oauthClientStatusSchema, pluginSecretStatusSchema, idSchema, parseBoundary, toolDescriptorSchema, addonToolEffectsSchema, type CallContext, type Outcome, conversionSettingsStatusSchema, setConversionSettingsSchema, mailProviderSelectionSchema, mailProviderSettingsSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { preflightPackage, addonManagementTools, addonToolSchemas, integrationOAuthTools, loadAddonToolSources, invokeAddonManagementTool, invokeAddonTool, type AddonToolDependencies } from '../addon-tools.js';
import { toolPolicy, type OmToolDefinition } from '../om-tool-types.js';
import { redactAddonOutcome } from './addon-errors.js';
import { readMailProviderSummary, putMailProviderSettings, type ProviderReaders } from '../alerts/provider-settings.js';
import { serviceDefinition } from './service-definition.js';

export async function appendAddonDefinitions(required: { context: CallContext; addons: AddonToolDependencies; definitions: OmToolDefinition[] }): Promise<Outcome<readonly OmToolDefinition[]>> {
    const { definitions } = required;
    const unavailableSources = new Set<string>();
    const dependencies = { ...required.addons, addons: { ...required.addons.addons, async describe(input: Parameters<AddonToolDependencies['addons']['describe']>[0]) {
        const described = await required.addons!.addons.describe(input);
        if (described.ok) return described;
        unavailableSources.add(input.kind + ':' + input.id);
        return { ok: true as const, value: { effects: ['write'] } };
    } } };
    const loaded = await loadAddonToolSources({ context: required.context, dependencies });
    if (!loaded.ok) return redactAddonOutcome({ outcome: loaded });
    definitions.push(...addonDefinitions({ dependencies: required.addons }));
    for (const source of loaded.value) definitions.push({ ...source, capability: 'Installed ' + source.kind + ': ' + source.addonId,
        policy: 'read', sideEffects: 'none',
        unavailableReason: unavailableSources.has(source.kind + ':' + source.addonId) ? 'Installed add-on unavailable; check its package metadata'
            : undefined, parse: input => parseBoundary({ schema: z.strictObject({ skill: idSchema.optional() }), input: input.input }),
        invoke: async input => redactAddonOutcome({ outcome: await invokeAddonTool({ ...input, sourceId: source.id, revision: source.revision, dependencies: required.addons! }, { signal: input.signal }) }) });
    return { ok: true, value: definitions };
}

const addonRoutes = { addons_list: 'addons', addons_install: 'addonInstall', addons_set_enabled: 'addonSetEnabled',
    addons_uninstall: 'addonUninstall', integrations_list: 'integrations', integrations_disconnect: 'integrationDisconnect',
    integrations_plugin_secret_status: 'integrationPluginSecretStatus', addons_package_files: undefined,
    integrations_plugin_secret_clear: undefined, integrations_oauth_client_clear: undefined,
    integrations_oauth_start: 'integrationOAuthStart', agent_plugin_connect: undefined, integrations_oauth_status: 'integrationOAuthStatus' } as const;
const managementSideEffects = {
    addons_list: 'none',
    addons_install: 'local',
    addons_package_files: 'none',
    integrations_plugin_secret_clear: 'local',
    integrations_oauth_client_clear: 'local',
    addons_set_enabled: 'local',
    addons_uninstall: 'local',
    integrations_list: 'none',
    integrations_disconnect: 'external',
    agent_plugin_connect: 'local',
    integrations_plugin_secret_status: 'none',
    integrations_oauth_start: 'local',
    integrations_oauth_status: 'none',
} as const satisfies Record<keyof typeof addonToolSchemas, NonNullable<OmToolDefinition['sideEffects']>>;

/** D2 owns installation/lifecycle and credential custody; all management calls use its one seam.
 * After dispatcher admission, only secret-free integration listing uses trusted service identity;
 * the verified scope and trace IDs survive, while mutations retain the caller's identity.
 */
function addonDefinitions(required: { dependencies: AddonToolDependencies }): OmToolDefinition[] {
    return [...addonManagementTools, ...integrationOAuthTools].map(tool => bindAddonDefinition({ ...required, tool }));
}

function bindAddonDefinition(required: { dependencies: AddonToolDependencies; tool: typeof addonManagementTools[number] }): OmToolDefinition {
    const { tool, dependencies } = required;
    const name = tool.name as keyof typeof addonToolSchemas;
    const schema: z.ZodType = addonToolSchemas[name];
    return { ...tool, effects: addonToolEffectsSchema.parse(tool.effects), inputSchema: toolDescriptorSchema.shape.inputSchema.parse(tool.inputSchema), revision: '1',
        capability: 'Add-on management: ' + name, policy: toolPolicy({ effects: tool.effects }), sideEffects: managementSideEffects[name], ownerRoute: addonRoutes[name],
        ownerOnly: name === 'integrations_plugin_secret_clear' || name === 'integrations_oauth_client_clear' ? true : undefined,
        preflight: name === 'addons_install' ? input => preflightPackage({ ...input, dependencies }) : undefined,
        parse: input => parseBoundary({ schema, input: input.input }),
        invoke: async input => {
            // Dispatcher verified current caller authority. Only this secret-free summary read
            // uses trusted server identity, preserving the verified scope and trace IDs.
            const context: CallContext = name === 'integrations_list'
                ? { ...input.context, principal: { kind: 'service', serviceId: 'integration-summary' } } : input.context;
            const outcome = await invokeAddonManagementTool({ ...input, context, name, dependencies }, { signal: input.signal });
            return addonPublicResult({ name, outcome });
        } };
}

function addonPublicResult(required: { name: keyof typeof addonToolSchemas; outcome: Outcome<unknown> }): Outcome<unknown> {
    const { name, outcome } = required;
    if (!outcome.ok) return name === 'addons_install' && outcome.error.code === 'expired' ? outcome : redactAddonOutcome({ outcome });
    if (name === 'integrations_plugin_secret_clear') return parseBoundary({ schema: pluginSecretStatusSchema, input: outcome.value });
    if (name === 'integrations_oauth_client_clear') return parseBoundary({ schema: oauthClientStatusSchema, input: outcome.value });
    return outcome;
}

/** Bind existing settings readers; each select/clear requires a fresh authenticated owner card.
 * @complexity O(1) definitions; service-owned catalog/storage reads retain their existing bounds.
 */
export function mailProviderDefinitions(required: { readers?: ProviderReaders }): OmToolDefinition[] {
    const readers = required.readers;
    if (!readers) return [];
    return [
        serviceDefinition({ name: 'om_mail_provider_get', sideEffects: 'none', capability: 'Mail provider selection', policy: 'read', schema: z.strictObject({}),
            ownerRoute: 'mailProvider', outputSchema: mailProviderSettingsSchema,
            invoke: ({ context }) => readMailProviderSummary({ ...readers, context }) }),
        serviceDefinition({ name: 'om_mail_provider_set', sideEffects: 'local', capability: 'Mail provider selection', policy: 'write', schema: mailProviderSelectionSchema,
            ownerOnly: true, ownerRoute: 'setMailProvider', outputSchema: mailProviderSelectionSchema,
            invoke: ({ context, value }) => putMailProviderSettings({ ...readers, context, ...value }) }),
    ];
}

/** Manifest-declared non-secret settings use the existing exact owner approval continuation.
 * @complexity O(1) catalog entries; bounded storage validation belongs to integrations.
 */
export function conversionSettingsDefinitions(required: { integrations?: AddonToolDependencies['integrations'] }): OmToolDefinition[] {
    const integrations = required.integrations;
    if (!integrations?.conversionSettings || !integrations.setConversionSettings) return [];
    return [
        serviceDefinition({ name: 'integrations_conversion_settings_get', sideEffects: 'none', capability: 'Conversion settings', policy: 'read', schema: setConversionSettingsSchema.pick({ pluginId: true }),
            ownerRoute: 'integrationConversionSettings', outputSchema: conversionSettingsStatusSchema,
            invoke: async ({ context, value, signal }) => integrations.conversionSettings!({ context, ...value }, { signal }) }),
        serviceDefinition({ name: 'integrations_conversion_settings_set', sideEffects: 'local', capability: 'Conversion settings', policy: 'write', schema: setConversionSettingsSchema,
            ownerOnly: true, ownerRoute: 'setIntegrationConversionSettings', outputSchema: conversionSettingsStatusSchema,
            invoke: async ({ context, value: request, signal }) => integrations.setConversionSettings!({ context, request }, { signal }) }),
    ];
}
