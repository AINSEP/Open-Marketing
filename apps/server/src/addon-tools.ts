/** Additive sources consumed by the assistant's ONE catalog/dispatcher; no policy or tool registry. */
import { isUnsentRefusal, unsentRefusal } from './om-tools/unsent-refusal.js';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { pluginSecretQuerySchema, addonListRequestSchema, addonToolSourceSchema, boundedJsonSchema,
    addonUploadSchema, disconnectIntegrationSchema, idSchema, installAddonToolSchema, pageQuerySchema, parseBoundary,
    setAddonEnabledSchema, uninstallAddonSchema } from '@open-marketing/contracts';
import type { AddonKind, AddonSummary, AddonToolSource, CallContext, CallOptions, ObserverPort, Outcome, Page, PageQuery } from '@open-marketing/contracts';
import type { Addons } from './addons.js';
import { addonBoundary, addonFailure } from './addons.js';
import type { Integrations, OAuthVerification } from './integrations.js';
import { packageFilesInput, pagePackageFiles } from './addon-package-files.js';
import type { createPackageInspection } from './addon-package-files.js';
import { localFailure } from './composition/local-auth.js';
import { oauthStartSchema, oauthStatusQuerySchema } from './integration-oauth-contracts.js';

export type AddonToolDependencies = { addons: Addons; integrations: Pick<Integrations, 'list' | 'disconnect'> & Partial<Pick<Integrations, 'startOAuth' | 'oauthStatus' | 'pluginSecretStatus' | 'conversionSettings' | 'setConversionSettings' | 'setPluginSecret' | 'setOAuthClient'>>;
    verifyOAuth?(required: Parameters<Integrations['access']>[0], optional?: CallOptions): Promise<Outcome<OAuthVerification>>;
    packageFiles?: ReturnType<typeof createPackageInspection>;
    packages?(input: { context: CallContext; id: string }): Promise<{
        name: string; size: number; packageKind: 'zip' | 'files'; bytes(): Promise<Uint8Array | null | undefined>;
    } | undefined>;
    hasRunPackage?(input: { context: CallContext; id: string; name: string }): Promise<boolean>;
    observer: ObserverPort };
const clearInput = z.strictObject({ pluginId: idSchema.describe('Installed plugin whose saved configuration will be cleared.') });
/** Shared input schemas for management descriptors and the server catalog parser. */
export const addonToolSchemas = {
    addons_list: addonListRequestSchema,
    addons_install: installAddonToolSchema,
    addons_package_files: packageFilesInput,
    integrations_plugin_secret_clear: clearInput,
    integrations_oauth_client_clear: clearInput,
    addons_set_enabled: setAddonEnabledSchema,
    addons_uninstall: uninstallAddonSchema,
    integrations_list: pageQuerySchema,
    integrations_plugin_secret_status: pluginSecretQuerySchema,
    integrations_disconnect: disconnectIntegrationSchema,
    integrations_oauth_start: oauthStartSchema,
    agent_plugin_connect: oauthStartSchema,
    integrations_oauth_status: oauthStatusQuerySchema,
} as const;
export type AddonManagementToolName = keyof typeof addonToolSchemas;

/** The dispatcher authorizes these reads and mutations. Install accepts inline data or a scoped upload reference. */
export const addonManagementTools = [
    { name: 'addons_list', description: `List installed add-ons and whether each one is enabled.
Use when: You want to find an installed skill or plugin or check its activation state.
Don't use when: You want to inspect the files inside one package — use addons_package_files instead.
Arguments: Filter by package kind when known. Pass cursor from the previous page for more results.
Returns: A page of add-on summaries in items. Use each id and kind with package management commands.
Side effects: None; read-only.
Fails when: The list query is invalid (invalid_input) or the add-on inventory service is unavailable (unavailable).`, effects: ['read'] },
    { name: 'addons_install', description: `Install an add-on from a folder upload or ZIP package.
Use when: You have a package ready to add to the workspace.
Don't use when: The package is already installed and just needs activating — use addons_set_enabled instead. To read an existing add-on’s instructions, search for it and use its read-only tool.
Arguments: For a ZIP attached to this turn, use upload.kind attachmentRef and pass its exact ref.id and ref.name.
Returns: An installed add-on summary with id, kind and enabled state. Use those identifiers to inspect it.
Side effects: Installs and enables a new package, after the owner approves a card because packages can run code. It does not connect it to a vendor account.
Fails when: The attachment expired (expired), the package is invalid (invalid_input), or installation cannot be completed (unavailable).`, effects: ['write'] },
    { name: 'addons_package_files', description: `List files in an installed add-on or read a specific package file.
Use when: You want to inspect the package's visible contents or read a known relative path.
Don't use when: You need to find which add-ons are installed — use addons_list instead.
Arguments: Use kind and id from addons_list. Continue with offset from nextOffset for a file listing.
Returns: A file page or the selected file content. Check truncated to identify a scan limit.
Side effects: None; read-only.
Fails when: The package file query is invalid (invalid_input) or the package inspection service is not available (unavailable).`, effects: ['read'] },
    { name: 'integrations_plugin_secret_clear', description: `Clear an installed plugin's saved secret configuration.
Use when: The owner wants to remove secret settings for a particular plugin.
Don't use when: You only need to check whether a secret exists — use integrations_plugin_secret_status instead.
Arguments: Use the installed plugin ID and obtain exact owner approval. Never include a secret value.
Returns: A status object with configured indicating whether secrets are configured.
Side effects: Clears the plugin secret configuration. It does not uninstall the plugin or display the secret.
Fails when: The owner or declared secret fields are missing (forbidden), or secret configuration handling is unavailable (unavailable).`, effects: ['destructive'] },
    { name: 'integrations_oauth_client_clear', description: `Clear the saved OAuth app configuration for an installed plugin.
Use when: You want to remove the stored OAuth app ID and credentials before setting up a new app.
Don't use when: You want to remove a saved account connection — use integrations_disconnect instead.
Arguments: Use pluginId from the installed add-on. The owner must approve the exact clear action.
Returns: A secret-free app status object indicating whether the client remains configured.
Side effects: Clears the plugin's local OAuth client configuration. It does not uninstall the plugin.
Fails when: The plugin has no permitted OAuth client form or owner authority (forbidden), or OAuth configuration is unavailable (unavailable).`,
        search: { keywords: ['clear OAuth client', 'remove app ID', 'reset OAuth app', 'client credentials'],
            queries: ['Forget the existing OAuth app configuration for this plugin.', 'Clear my saved client settings so I can replace them.'] }, effects: ['destructive'] },
    { name: 'addons_set_enabled', description: `Turn one installed add-on on or off.
Use when: You want to disable a plugin temporarily or reactivate it without reinstalling.
Don't use when: You want to remove its installed files — use addons_uninstall instead.
Arguments: Take kind and id from addons_list. Pass enabled false to turn it off.
Returns: The updated add-on summary. Read enabled to confirm its activation state.
Side effects: Updates the package's activation state. Its installed files are retained.
Fails when: The requested kind or ID is invalid (invalid_input) or lifecycle management cannot update the package (unavailable).`,
        search: { keywords: ['disable extension', 'turn off plugin', 'enable add-on', 'activation toggle'],
            queries: ['Switch this add-on off temporarily.', 'Enable the plugin I already installed.'] }, effects: ['write'] },
    { name: 'addons_uninstall', description: `Remove an installed add-on and close its sessions.
Use when: You want to take an extension or skill out of this installation completely.
Don't use when: You only want to turn the package off for now — use addons_set_enabled instead.
Arguments: Identify the add-on with kind and id from addons_list and review the removal.
Returns: A removal receipt with kind, id and removed set to true.
Side effects: Disables the add-on, closes its sessions and removes installed bytes. It does not revoke access at the provider's web site.
Fails when: The removal input is invalid (invalid_input) or package removal fails (unavailable).`,
        search: { keywords: ['uninstall plugin', 'remove add-on', 'delete extension', 'remove package'],
            queries: ['Take this installed add-on out of the workspace.', 'Delete the installed plugin files.'] }, effects: ['destructive'] },
    { name: 'integrations_list', description: `List saved provider connections without secret values.
Use when: You want to find a connection ID or see which account integrations are saved or disconnected.
Don't use when: You need to check an ongoing browser sign-in — use integrations_oauth_status instead.
Arguments: Reuse cursor from the prior page if there are more entries.
Returns: A page of connection summaries in items. Use connectionId in scoped integration commands.
Side effects: None; read-only.
Fails when: The integration page input is invalid (invalid_input) or the connection store cannot be read (unavailable).`, effects: ['read'] },
    { name: 'integrations_disconnect', description: `Disconnect a saved provider integration from the workspace.
Use when: You want the workspace to stop using credentials associated with one connection.
Don't use when: You want to clear the provider's OAuth application configuration — use integrations_oauth_client_clear instead.
Arguments: Use the exact connectionId from integrations_list. Do not supply an account ID or secret.
Returns: A secret-free integration summary with a disconnected status.
Side effects: Revokes the saved connection locally. The installed plugin and provider account are retained.
Fails when: The connection is protected (forbidden) or revocation cannot be verified in the receipt (protocol_mismatch).`,
        search: { keywords: ['disconnect account', 'remove connection', 'unlink integration'],
            queries: ['Disconnect the provider from this workspace.', 'Remove the saved account connection.'] }, effects: ['destructive'] },
].map(definition => ({ ...definition, inputSchema: z.toJSONSchema(addonToolSchemas[definition.name as AddonManagementToolName], { io: 'input' }) }));

/** Integration tools expose sign-in progress and secret configuration status, never codes or values. */
export const integrationOAuthTools = [
    { name: 'agent_plugin_connect', description: `Prepare browser sign-in or check a saved agent plugin connection.
Use when: You want to connect an installed plugin and check if it already has a usable saved connection.
Don't use when: You only want to inspect the status of an existing sign-in — use integrations_oauth_status instead.
Arguments: Use the plugin ID from the installed add-on list. The owner completes sign-in in the browser.
Returns: A saved connection verification status or waiting-for-sign-in with a browser URL. A later scoped vendor read needs separate authorization.
Side effects: May enable the plugin with a saved connection or create a browser sign-in challenge. It does not return an API key.
Fails when: Several saved connections match the plugin (conflict) or a sign-in service is unavailable (unavailable).`, effects: ['write'] },
    { name: 'integrations_plugin_secret_status', description: `Check whether a plugin's required secret settings are configured.
Use when: You are diagnosing a connection problem and want to confirm that its local secret settings exist.
Don't use when: You need to remove those settings — use integrations_plugin_secret_clear instead.
Arguments: Use the installed plugin ID. Enter secrets in owner settings or CLI stdin.
Returns: A configured boolean. It never displays secret values.
Side effects: None; read-only.
Fails when: The secret status service is unavailable (unavailable) or the supplied plugin identifier is invalid (invalid_input).`, effects: ['read'] },
    { name: 'integrations_oauth_start', description: `Start a secure browser sign-in for an installed integration.
Use when: The owner needs to authorize an account connection with a configured OAuth provider.
Don't use when: You already have a sign-in transaction to check — use integrations_oauth_status instead.
Arguments: Use the installed plugin ID. Give the owner the generated browser URL. Never collect sign-in codes in chat.
Returns: An OAuth challenge containing a browser URL and transactionId. Use transactionId to check progress.
Side effects: Starts a sign-in transaction. The connection is saved only after the owner completes the callback.
Fails when: The OAuth app or callback is unavailable (unavailable), or the request is out of owner scope (forbidden).`,
        search: { keywords: ['start OAuth', 'browser login', 'authorize integration', 'provider sign-in'],
            queries: ['Open the browser authorization page for this provider.', 'Begin connecting this installed integration.'] }, effects: ['write'] },
    { name: 'integrations_oauth_status', description: `Check provider setup or the progress of an OAuth sign-in.
Use when: You want to see whether the owner finished authorizing an integration or check its exact callback setup.
Don't use when: You need to begin a new browser sign-in — use integrations_oauth_start instead.
Arguments: Pass transactionId from the started sign-in, or pluginId from installed add-ons to check setup before starting.
Returns: A secret-free transaction status or plug-in setup summary. Read status before treating a credential as saved.
Side effects: None; read-only.
Fails when: The setup or status service is unavailable (unavailable), or the lookup arguments are malformed (invalid_input).`,
        search: { keywords: ['OAuth progress', 'callback status', 'sign-in completed', 'integration setup'],
            queries: ['Check whether the account authorization went through.', 'Show the callback setup for this plugin.'] }, effects: ['read'] },
].map(definition => ({ ...definition, inputSchema: z.toJSONSchema(addonToolSchemas[definition.name as AddonManagementToolName], { io: 'input' }) }));

/** Connection help is a pointer, deliberately excluded from the callable management tools. */
export const integrationConnectHelp = { page: '/addons/integrations', cli: 'om integrations connect --token-stdin' } as const;

export const addonGuidanceInput = z.strictObject({ skill: idSchema.optional().describe('Exact skill name listed on the package’s guidance tool.'),
    file: z.string().min(1).max(256).optional().describe('Reference file to read for the selected agent plugin skill, such as references/<route>.json or a .md guide the instructions name. A wrong path returns the ones that exist.') });
/** The only package files guidance hands out; anything else is answered with this list. */
export const guidanceFile = /^references\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.(?:json|md)$/;

const addonSkillMetadata = z.object({ name: idSchema, description: z.string().max(4096) });
const sourceKinds = { skill: 'Standalone skill', plugin: 'Plugin', 'agent-plugin': 'Agent plugin' } as const;

/** Called only AFTER the assistant dispatcher authorizes this exact management call.
 * Owner HTTP uses the same lifecycle, authenticated independently at ingress.
 * @example await invokeAddonManagementTool({ context, name: 'addons_list', input: { limit: 25 }, dependencies });
 */
export async function invokeAddonManagementTool(required: { context: CallContext; name: string; input: unknown; dependencies: AddonToolDependencies }, optional?: CallOptions): Promise<Outcome<unknown>> {
    async function run(): Promise<Outcome<unknown>> {
        switch (required.name) {
            case 'addons_list': return parseAndInvoke({ schema: addonListRequestSchema, input: required.input,
                invoke: ({ value: query }) => required.dependencies.addons.list({ context: required.context, query }, optional) });
            case 'addons_install': return parseAndInvoke({ schema: installAddonToolSchema, input: required.input,
                invoke: ({ value: request }) => installPackage({ ...required, request }, optional) });
            case 'addons_package_files': return parseAndInvoke({ schema: packageFilesInput, input: required.input, invoke: async ({ value: query }) => {
                const listing = await required.dependencies.packageFiles?.({ context: required.context, query: { kind: query.kind, id: query.id } });
                return listing?.ok ? pagePackageFiles({ listing: listing.value, query }) : listing ?? addonFailure({ code: 'unavailable' });
            } });
            case 'integrations_plugin_secret_clear': return parseAndInvoke({ schema: clearInput, input: required.input,
                invoke: async ({ value }) => required.dependencies.integrations.setPluginSecret?.({ context: required.context, request: { ...value, values: null } }, optional) ?? unsentRefusal({ result: addonFailure({ code: 'unavailable' }) }) });
            case 'integrations_oauth_client_clear': return parseAndInvoke({ schema: clearInput, input: required.input,
                invoke: async ({ value }) => required.dependencies.integrations.setOAuthClient?.({ context: required.context, request: { ...value, client: null } }, optional) ?? unsentRefusal({ result: addonFailure({ code: 'unavailable' }) }) });
            case 'addons_set_enabled': return parseAndInvoke({ schema: setAddonEnabledSchema, input: required.input,
                invoke: ({ value: request }) => required.dependencies.addons.setEnabled({ context: required.context, request }, optional) });
            case 'addons_uninstall': return parseAndInvoke({ schema: uninstallAddonSchema, input: required.input,
                invoke: ({ value: request }) => required.dependencies.addons.uninstall({ context: required.context, request }, optional) });
            case 'integrations_list': return parseAndInvoke({ schema: pageQuerySchema, input: required.input,
                invoke: ({ value: query }) => required.dependencies.integrations.list({ context: required.context, query }, optional) });
            case 'integrations_plugin_secret_status': return parseAndInvoke({ schema: pluginSecretQuerySchema, input: required.input,
                invoke: async ({ value }) => required.dependencies.integrations.pluginSecretStatus?.({ context: { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } }, ...value }, optional) ?? addonFailure({ code: 'unavailable' }) });
            case 'integrations_disconnect': return parseAndInvoke({ schema: disconnectIntegrationSchema, input: required.input,
                invoke: ({ value: request }) => required.dependencies.integrations.disconnect({ context: required.context, request }, optional) });
            // Dispatcher already checked current agent authority and the owner's write grant.
            case 'agent_plugin_connect': return parseAndInvoke({ schema: oauthStartSchema, input: required.input,
                invoke: ({ value }) => connectHostedPlugin({ dependencies: required.dependencies, context: required.context, pluginId: value.pluginId }, optional) });
            case 'integrations_oauth_start': return parseAndInvoke({ schema: oauthStartSchema, input: required.input,
                invoke: async ({ value: request }) => required.dependencies.integrations.startOAuth?.({ context: { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } }, request }, optional) ?? unsentRefusal({ result: addonFailure({ code: 'unavailable' }) }) });
            case 'integrations_oauth_status': return parseAndInvoke({ schema: oauthStatusQuerySchema, input: required.input,
                invoke: async ({ value }) => required.dependencies.integrations.oauthStatus?.({ context: { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } }, ...value }, optional) ?? addonFailure({ code: 'unavailable' }) });
            case 'integrations_connect': return { ok: true, value: integrationConnectHelp };
            default: return addonFailure({ code: 'invalid_input' });
        }
    }
    // The add-on boundary validates and copies errors, so carry the local refusal across that copy.
    let refused = false;
    const result = await addonBoundary({ ...required, operation: 'addons.management', run: async () => {
        const outcome = await run();
        refused = isUnsentRefusal({ result: outcome });
        return outcome;
    } }, optional);
    return refused ? unsentRefusal({ result }) : result;
}

type InstallToolInput = z.infer<typeof installAddonToolSchema>;
type PackageCall = { context: CallContext; dependencies: AddonToolDependencies };

async function attachedPackage(required: PackageCall & { ref: { id: string; name: string } }) {
    const { context, ref, dependencies } = required;
    if (!await dependencies.hasRunPackage?.({ context, ...ref })) return;
    const row = await dependencies.packages?.({ context, id: ref.id });
    if (row?.name === ref.name) return row;
}
function missingPackage(): Outcome<never> {
    return localFailure({ code: 'expired', message: 'Package attachment unavailable. Attach the package again.' });
}
export async function preflightPackage(required: PackageCall & { input: unknown }): Promise<Outcome<void>> {
    const parsed = parseBoundary({ schema: installAddonToolSchema, input: required.input });
    if (!parsed.ok) return parsed;
    const upload = parsed.value.upload;
    if (upload.kind === 'attachmentRef' && !await attachedPackage({ ...required, ref: upload.ref })) return missingPackage();
    return { ok: true, value: undefined };
}

async function installPackage(required: PackageCall & { request: InstallToolInput }, options?: CallOptions): Promise<Outcome<AddonSummary>> {
    const { context, dependencies, request } = required;
    if (request.upload.kind !== 'attachmentRef') return dependencies.addons.install({ context, request: { ...request, upload: request.upload } }, options);
    const row = await attachedPackage({ ...required, ref: request.upload.ref });
    if (!row) return missingPackage();
    const bytes = await row.bytes();
    if (!bytes || bytes.length !== row.size) return missingPackage();
    const upload = row.packageKind === 'zip' ? { kind: 'zip', base64: Buffer.from(bytes).toString('base64') }
        : JSON.parse(new TextDecoder().decode(bytes));
    const parsed = parseBoundary({ schema: addonUploadSchema, input: upload });
    return parsed.ok ? dependencies.addons.install({ context, request: { kind: request.kind, upload: parsed.value } }, options) : parsed;
}
async function parseAndInvoke<T>(required: { schema: z.ZodType<T>; input: unknown; invoke(input: { value: T }): Promise<Outcome<unknown>> }): Promise<Outcome<unknown>> {
    const parsed = parseBoundary({ schema: required.schema, input: required.input });
    return parsed.ok ? required.invoke({ value: parsed.value }) : parsed;
}

/** One read-only instruction source per enabled package; executable contributions retain their
 * own verified effects in the dispatcher. No handlers or grants are created here.
 * @example await loadAddonToolSources({ context, dependencies });
 * @complexity <=1000 packages and ten pages. Activation rechecks read the bounded catalog twice
 * per enabled source (O(packages squared) row decoding). Parse up to 100 skill summaries per
 * source and keep the descriptor within 4096 characters. No full instructions are read here.
 */
export async function loadAddonToolSources(required: { context: CallContext; dependencies: AddonToolDependencies }, optional?: CallOptions): Promise<Outcome<readonly (AddonToolSource & { sourcePackage: { id: string; name: string } })[]>> {
    return addonBoundary({ ...required, operation: 'addons.sources', run: async () => {
        const addons = await readAddonCatalog({ context: required.context, addons: required.dependencies.addons }, optional);
        if (!addons.ok) return addons;
        const sources: (AddonToolSource & { sourcePackage: { id: string; name: string } })[] = [];
        for (const addon of addons.value.filter(row => row.enabled)) {
            const described = await required.dependencies.addons.describe({ context: required.context, ...sourceReference({ addon }) }, optional);
            if (!described.ok) return described;
            const skills = (described.value.skills ?? []).slice(0, 100).flatMap(skill => {
                const metadata = addonSkillMetadata.safeParse(skill);
                return metadata.success ? [metadata.data] : [];
            });
            // Search indexes only the text before the first section heading, so the add-on's own words go first.
            const lead = [sourceKinds[addon.kind] + ': ' + addon.name + ' (' + addon.id + ')', addon.description,
                skills.length ? 'Pass the skill name in input.skill. For an agent plugin, pass input.file to read one references/ file (.md or .json) that the instructions name. Skills: ' + skills.map(skill => skill.name).join(', ') : '',
                ...skills.map(skill => skill.description)].filter(Boolean).join('\n');
            const sections = '\nUse when: The task involves this add-on and you need its instructions before acting.'
                + '\nReturns: The add-on’s instructions, or the one reference file you asked for.'
                // Named so that no two add-on tools end with the same sentence.
                + `\nFails when: ${addon.name} is switched off or its instructions cannot be read.`;
            const description = lead.slice(0, 4096 - sections.length) + sections;
            const parsed = parseBoundary({ schema: addonToolSourceSchema, input: { id: sourceName({ addon }), name: sourceName({ addon }),
                kind: addon.kind, addonId: addon.id, description,
                revision: addon.revision, effects: ['read'], inputSchema: z.toJSONSchema(addonGuidanceInput, { io: 'input' }) } });
            if (!parsed.ok) return parsed;
            sources.push({ ...parsed.value, sourcePackage: { id: addon.id, name: addon.name } });
        }
        return { ok: true, value: sources };
    } }, optional);
}

/** Load instructions/contribution descriptions only on selection. Never call vendor handlers here:
 * returned tool names go back to the existing catalog/dispatcher/federation policy path.
 * The caller supplies the catalog revision; stale or disabled sources refuse before instruction reads.
 * @example await invokeAddonTool({ context, sourceId, revision, input: {}, dependencies });
 */
export async function invokeAddonTool(required: { context: CallContext; sourceId: string; revision: string; input: unknown; dependencies: AddonToolDependencies }, optional?: CallOptions): Promise<Outcome<unknown>> {
    return addonBoundary({ ...required, operation: 'addons.source.invoke', run: async () => {
        const parsed = parseBoundary({ schema: addonGuidanceInput, input: required.input });
        if (!parsed.ok) return parsed;
        const rows = await readAddonCatalog({ context: required.context, addons: required.dependencies.addons }, optional);
        if (!rows.ok) return rows;
        const addon = rows.value.find(row => sourceName({ addon: row }) === required.sourceId);
        if (!addon?.enabled || addon.revision !== required.revision) return addonFailure({ code: 'conflict' });
        if (!canReadGuidanceFile({ ...parsed.value, kind: addon.kind }))
            return addonFailure({ code: 'invalid_input' });
        const selected = await required.dependencies.addons.describe({ context: required.context, ...sourceReference({ addon }),
            skill: addon.kind === 'skill' ? addon.id : parsed.value.skill, file: parsed.value.file }, optional);
        if (!selected.ok) return selected;
        if (selected.value.missingFile) return addonFailure({ code: 'invalid_input', message: missingFileMessage(selected.value.missingFile) });
        return parseBoundary({ schema: boundedJsonSchema, input: { ...selected.value, source: { id: addon.id, name: addon.name, kind: addon.kind } } });
    } }, optional);
}

/** App errors hold 1024 characters, so name as many paths as fit. */
function missingFileMessage({ readable }: { readable: readonly string[] }): string {
    const intro = 'This skill has no such reference file. Pass one of these as input.file: ';
    const named: string[] = [];
    let length = intro.length;
    for (const path of readable) {
        length += path.length + 2;
        if (length > 1000) break;
        named.push(path);
    }
    return intro + named.join(', ');
}

function canReadGuidanceFile({ file, skill, kind }: { file?: string; skill?: string; kind: AddonKind }): boolean {
    return !file || (kind === 'agent-plugin' && Boolean(skill));
}

/** Read the scoped catalog once, refusing cursor cycles/overflow instead of truncating.
 * Calls preserve the list receiver and forward cancellation/options before each page.
 * @example await readAddonCatalog({ context, addons, kind: 'agent-plugin' }, options);
 * @complexity <=10 pages of 100 rows; O(rows + pages) retained space, no module/secret reads.
 */
export async function readAddonCatalog(required: { context: CallContext; addons: Pick<Addons, 'list'>; kind?: AddonKind }, optional?: CallOptions): Promise<Outcome<AddonSummary[]>> {
    return readBoundedPages({ readPage: (input, options) => required.addons.list({ context: required.context, query: { ...input.query, kind: required.kind } }, options) }, optional);
}

/** Collect at most ten 100-row pages; cancellation, cursor cycles and overflow fail explicitly.
 * The caller keeps its receiver and supplies filters; no partial success on a paging gap.
 * @example readBoundedPages({ readPage: (input, options) => repo.list(input, options) }, options)
 * @complexity O(rows + pages) time/space, <=1,000 rows; at most ten sequential reads.
 */
export async function readBoundedPages<T>(required: {
    readPage: (input: { query: PageQuery }, options?: CallOptions) => Promise<Outcome<Page<T>>>;
}, optional?: CallOptions): Promise<Outcome<T[]>> {
    const rows: T[] = [];
    const cursors = new Set<string>();
    let cursor: string | undefined;
    for (let page = 0; page < 10; page++) {
        if (optional?.signal?.aborted) return addonFailure({ code: 'cancelled' });
        const listed = await required.readPage({ query: { limit: 100, cursor } }, optional);
        if (!listed.ok) return listed;
        rows.push(...listed.value.items);
        if (!listed.value.cursor) return { ok: true, value: rows };
        if (cursors.has(listed.value.cursor)) break;
        cursor = listed.value.cursor;
        cursors.add(cursor);
    }
    return addonFailure({ code: 'limit_exceeded' });
}

function sourceReference(required: { addon: AddonSummary }) { return { kind: required.addon.kind, id: required.addon.id, revision: required.addon.revision }; }
/** Readable for the model, unique by hash. The slug cap keeps the name under provider tool-name limits. */
function sourceName(required: { addon: AddonSummary }): string {
    const slug = required.addon.id.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_|_$/g, '').slice(0, 23);
    const hash = createHash('sha256').update(required.addon.id).digest('hex').slice(0, 8);
    return ['addon', required.addon.kind.replace('-', '_'), slug, hash].join('_');
}

/** Reuse connected sign-in or begin the existing sealed OAuth flow; no credential enters chat. */
async function connectHostedPlugin(required: { dependencies: AddonToolDependencies; context: CallContext; pluginId: string }, optional?: CallOptions): Promise<Outcome<unknown>> {
    const { dependencies, pluginId } = required;
    const context = { ...required.context, principal: { kind: 'owner' as const, ownerId: required.context.scope.ownerId } };
    const saved = await dependencies.integrations.list({ context, query: { pluginId, limit: 100 } }, optional);
    if (!saved.ok) return unsentRefusal({ result: saved });
    const [current, another] = saved.value.items.filter(item => item.pluginId === pluginId && item.status === 'saved');
    if (saved.value.cursor || another) return unsentRefusal({ result: addonFailure({ code: 'conflict' }) });
    const verified = current ? await verifySavedOAuth({ dependencies, context, pluginId, connectionId: current.connectionId }, optional) : undefined;
    if (verified?.ok) return { ok: true, value: { status: verified.value, nextStep: 'Run one scoped read-only vendor check.' } };
    if (verified && !['unauthenticated', 'expired'].includes(verified.error.code)) return verified;
    return startSignIn({ dependencies, context, pluginId, saved: Boolean(current) }, optional);
}

/** Verification may already have enabled a saved connection's plugin, so only a first sign-in can say
 * nothing was sent; the copied failure drops any unsent mark it arrived with. */
async function startSignIn(required: { dependencies: AddonToolDependencies; context: CallContext; pluginId: string; saved: boolean }, optional?: CallOptions): Promise<Outcome<unknown>> {
    const { dependencies, context, pluginId, saved } = required;
    const started = await dependencies.integrations.startOAuth?.({ context, request: { pluginId } }, optional);
    if (!started) {
        const result = addonFailure({ code: 'unavailable' });
        return saved ? result : unsentRefusal({ result });
    }
    if (started.ok) return { ok: true, value: { status: 'waiting-for-sign-in', ...started.value } };
    return saved ? { ...started } : started;
}

/** Enabling refreshes persisted MCP bindings; the host then verifies the saved connection. */
async function verifySavedOAuth(required: Parameters<Integrations['access']>[0] & { dependencies: AddonToolDependencies }, optional?: CallOptions): Promise<Outcome<OAuthVerification>> {
    const { dependencies, context, pluginId, connectionId } = required;
    const enabled = await dependencies.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: pluginId, enabled: true } }, optional);
    if (!enabled.ok) return enabled;
    return dependencies.verifyOAuth?.({ context, pluginId, connectionId }, optional) ?? addonFailure({ code: 'unavailable' });
}
