import { isUnsentRefusal, unsentRefusal } from './unsent-refusal.js';
import { oauthClientStatusSchema, pluginSecretStatusSchema, parseBoundary, toolDescriptorSchema, addonToolEffectsSchema, type CallContext, type Outcome, conversionSettingsStatusSchema, setConversionSettingsSchema, mailProviderSelectionSchema, mailProviderSettingsSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { AddonDiscovery } from '@open-marketing/plugins';
import { preflightPackage, addonGuidanceInput, addonManagementTools, addonToolSchemas, integrationOAuthTools, loadAddonToolSources, invokeAddonManagementTool, invokeAddonTool, type AddonToolDependencies } from '../addon-tools.js';
import { isOwnerClick, toolPolicy, type OmToolDefinition } from '../om-tool-types.js';
import { redactAddonOutcome } from './addon-errors.js';
import { readMailProviderSummary, putMailProviderSettings, type ProviderReaders } from '../alerts/provider-settings.js';
import { serviceDefinition } from './service-definition.js';

export type AddonGuideDefinition = OmToolDefinition & { readonly pluginDiscovery?: AddonDiscovery };

/** Every instruction source is named `addon_<kind>_…`; management tools are `addons_…`. */
const guideNamePrefix = 'addon_';
const guidanceUnavailable = 'Could not read this add-on’s instructions. Check whether it is enabled in Add-ons.';

export async function appendAddonDefinitions(required: { context: CallContext; addons: AddonToolDependencies; definitions: OmToolDefinition[] }, optional: { name?: string } = {}): Promise<Outcome<readonly OmToolDefinition[]>> {
    const { definitions } = required;
    // A call for any other tool must not wait for every installed package to be described.
    if (optional.name !== undefined && !optional.name.startsWith(guideNamePrefix)) {
        definitions.push(...addonDefinitions({ dependencies: required.addons }));
        return { ok: true, value: definitions };
    }
    const unavailableSources = new Set<string>();
    const pluginSources = new Map<string, AddonDiscovery>();
    const dependencies = { ...required.addons, addons: { ...required.addons.addons, async describe(input: Parameters<AddonToolDependencies['addons']['describe']>[0]) {
        const described = await required.addons!.addons.describe(input);
        if (described.ok) {
            if (input.kind === 'agent-plugin' && described.value.discovery) pluginSources.set(input.id, described.value.discovery);
            return described;
        }
        unavailableSources.add(input.kind + ':' + input.id);
        return { ok: true as const, value: { effects: ['write'] } };
    } } };
    const loaded = await loadAddonToolSources({ context: required.context, dependencies });
    if (!loaded.ok) return redactAddonOutcome({ outcome: loaded });
    definitions.push(...addonDefinitions({ dependencies: required.addons }));
    const guides = loaded.value.map<AddonGuideDefinition>(source => ({
        ...source, capability: 'Installed ' + source.kind + ': ' + source.addonId,
        pluginDiscovery: source.kind === 'agent-plugin' ? pluginSources.get(source.addonId) : undefined,
        policy: 'read',
        unavailableReason: unavailableSources.has(source.kind + ':' + source.addonId) ? guidanceUnavailable
            : undefined, parse: input => parseBoundary({ schema: addonGuidanceInput, input: input.input }),
        invoke: async input => {
            const outcome = await invokeAddonTool({ ...input, sourceId: source.id, revision: source.revision, dependencies: required.addons }, { signal: input.signal });
            // Only OM's own request checks answer invalid_input; package failures arrive as unavailable.
            return !outcome.ok && outcome.error.code === 'invalid_input' ? outcome : redactAddonOutcome({ outcome }, { message: guidanceUnavailable });
        } }));
    definitions.push(...guides);
    return { ok: true, value: definitions };
}

const addonRoutes = { addons_list: 'addons', addons_install: 'addonInstall', addons_set_enabled: 'addonSetEnabled',
    addons_uninstall: 'addonUninstall', integrations_list: 'integrations', integrations_disconnect: 'integrationDisconnect',
    integrations_plugin_secret_status: 'integrationPluginSecretStatus', addons_package_files: undefined,
    integrations_plugin_secret_clear: undefined, integrations_oauth_client_clear: undefined,
    integrations_oauth_start: 'integrationOAuthStart', agent_plugin_connect: undefined, integrations_oauth_status: 'integrationOAuthStatus' } as const;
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
        capability: 'Add-on management: ' + name, policy: toolPolicy({ effects: tool.effects }), ownerRoute: addonRoutes[name],
        sideEffects: name === 'addons_set_enabled' ? 'local-preference' : undefined,
        ownerOnly: name === 'integrations_plugin_secret_clear' || name === 'integrations_oauth_client_clear' ? true : undefined,
        preflight: name === 'addons_install' ? input => preflightPackage({ ...input, dependencies }) : undefined,
        ...(name === 'addons_install' ? installApproval : {}),
        parse: input => parseBoundary({ schema, input: input.input }),
        invoke: async input => {
            // Dispatcher verified current caller authority. Only this secret-free summary read
            // uses trusted server identity, preserving the verified scope and trace IDs.
            const context: CallContext = name === 'integrations_list'
                ? { ...input.context, principal: { kind: 'service', serviceId: 'integration-summary' } } : input.context;
            const outcome = await invokeAddonManagementTool({ ...input, context, name, dependencies }, { signal: input.signal });
            const result = addonPublicResult({ name, outcome });
            return isUnsentRefusal({ result: outcome }) ? unsentRefusal({ result }) : result;
        } };
}

/** A package can run code, so only the owner's own click installs without a card. Chat text is not
 * read for intent: negations, questions and pasted text cannot be told apart from a request, and a
 * package chooses its own name. */
const installApproval: Pick<OmToolDefinition, 'requiresOwnerCard' | 'review'> = {
    requiresOwnerCard: input => !isOwnerClick(input),
    review: 'Installing this add-on can run code from its package.',
};

function addonPublicResult(required: { name: keyof typeof addonToolSchemas; outcome: Outcome<unknown> }): Outcome<unknown> {
    const { name, outcome } = required;
    if (!outcome.ok) return name === 'addons_install' && outcome.error.code === 'expired' ? outcome : redactAddonOutcome({ outcome });
    if (name === 'integrations_plugin_secret_clear') return parseBoundary({ schema: pluginSecretStatusSchema, input: outcome.value });
    if (name === 'integrations_oauth_client_clear') return parseBoundary({ schema: oauthClientStatusSchema, input: outcome.value });
    return outcome;
}

/** Bind the existing owner settings readers and writes.
 * @complexity O(1) definitions; service-owned catalog/storage reads retain their existing bounds.
 */
export function mailProviderDefinitions(required: { readers?: ProviderReaders }): OmToolDefinition[] {
    const readers = required.readers;
    if (!readers) return [];
    return [
        { ...serviceDefinition({ name: 'om_mail_provider_get', capability: `Show the workspace's selected email provider and saved sender.
Use when: You want to check which service is configured to send email or find available connections.
Don't use when: You need to verify the sender's domain — use om_email_readiness instead.
Arguments: The selected provider comes from the current workspace. A connected status refers to a saved connection, not verified delivery.
Returns: The selected provider, alertFrom and candidate statuses. Read selected to identify the current provider.
Side effects: None; read-only.
Fails when: Saved mail settings cannot be read (unavailable)`, policy: 'read', schema: z.strictObject({}),
            ownerRoute: 'mailProvider', outputSchema: mailProviderSettingsSchema,
            invoke: ({ context }) => readMailProviderSummary({ ...readers, context }) }),
            search: { keywords: ['email setup', 'mail connection', 'sender'],
                queries: ['Which email service is connected?', 'What sender am I currently using?'] } },
        { ...serviceDefinition({ name: 'om_mail_provider_set', capability: `Choose the connected mail provider and sender for the workspace.
Use when: You want to switch email sending service or set the From address.
Don't use when: You only need to inspect the current setup — use om_mail_provider_get instead.
Arguments: Use an already connected plugin ID from om_mail_provider_get. Omit alertFrom to preserve it or pass null to clear the override.
Returns: The saved provider selection and From address. Verify the domain separately with om_email_readiness.
Side effects: Changes local provider and sender preferences. It sends no email and grants no consent.
Fails when: The selected provider lacks a usable saved connection or the sender address is invalid (invalid_input), or the caller is unauthorized (forbidden)`, policy: 'write', schema: mailProviderSelectionSchema,
            ownerRoute: 'setMailProvider', outputSchema: mailProviderSelectionSchema,
            invoke: ({ context, value }) => putMailProviderSettings({ ...readers, context, ...value }) }),
            search: { keywords: ['change email provider', 'mail sender', 'connection'],
                queries: ['Can you switch my email provider?', 'Use this mail connection for my workspace.'] } },
    ];
}

/** Manifest-declared non-secret settings use the owner settings service.
 * @complexity O(1) catalog entries; bounded storage validation belongs to integrations.
 */
export function conversionSettingsDefinitions(required: { integrations?: AddonToolDependencies['integrations'] }): OmToolDefinition[] {
    const integrations = required.integrations;
    if (!integrations?.conversionSettings || !integrations.setConversionSettings) return [];
    return [
        serviceDefinition({ name: 'integrations_conversion_settings_get', capability: `Read the saved conversion tracking configuration for a plugin.
Use when: You want to see values such as conversion IDs, event settings or a pixel identifier when its plugin declares them.
Don't use when: You want to save different conversion settings — use integrations_conversion_settings_set instead.
Arguments: Use the installed plugin ID, not its connection ID.
Returns: An object with declaration and values. Read declaration before changing any settings.
Side effects: None; read-only.
Fails when: The caller is outside the owning workspace (forbidden) or the plugin configuration cannot be read (unavailable)`, policy: 'read', schema: setConversionSettingsSchema.pick({ pluginId: true }),
            ownerRoute: 'integrationConversionSettings', outputSchema: conversionSettingsStatusSchema,
            invoke: async ({ context, value, signal }) => integrations.conversionSettings!({ context, ...value }, { signal }) }),
        { ...serviceDefinition({ name: 'integrations_conversion_settings_set', capability: `Save the conversion settings declared by an installed plugin.
Use when: You want to update an ad platform conversion ID or another non-secret tracking setting.
Don't use when: You only want to inspect the currently saved tracking setup — use integrations_conversion_settings_get instead.
Arguments: Read declaration first with integrations_conversion_settings_get. Use the exact declared fields and formats.
Returns: The pluginId, declaration and saved values. Read values to verify the saved configuration.
Side effects: Changes local non-secret conversion settings. It does not create conversion events or grant consent.
Fails when: The supplied values do not match the declaration (invalid_input), the declaration is missing (forbidden), or the payload is too large (limit_exceeded)`, policy: 'write', schema: setConversionSettingsSchema,
            delegatedOwnerApproval: true, ownerRoute: 'setIntegrationConversionSettings', outputSchema: conversionSettingsStatusSchema,
            invoke: async ({ context, value: request, signal }) => integrations.setConversionSettings!({ context, request }, { signal }) }), ownerAssistantWrite: true },
    ];
}
