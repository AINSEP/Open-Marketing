/** Additive sources consumed by the assistant's ONE catalog/dispatcher; no policy or tool registry. */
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
    hasRunZip?(input: { context: CallContext; id: string; name: string }): Promise<boolean>;
    observer: ObserverPort };
const clearInput = z.strictObject({ pluginId: idSchema });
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
    { name: 'addons_list', description: 'List uploaded and bundled add-ons and their activation state.', effects: ['read'] },
    { name: 'addons_install', description: 'Install an uploaded add-on folder or ZIP package. For an attached ZIP package use upload.kind attachmentRef with ref.id and ref.name. New add-ons are enabled on install. To read an existing add-on’s instructions, search for it and use its read-only tool.', effects: ['write'] },
    { name: 'addons_package_files', description: 'List visible package file metadata, or read one exact relative path. Continue with nextOffset as offset; truncated means the package scan reached its limits.', effects: ['read'] },
    { name: 'integrations_plugin_secret_clear', description: 'Clear the installed plugin’s saved secret configuration with exact owner approval.', effects: ['destructive'] },
    { name: 'integrations_oauth_client_clear', description: 'Clear the installed plugin’s saved OAuth client configuration with exact owner approval.', effects: ['destructive'] },
    { name: 'addons_set_enabled', description: 'Enable or disable an installed add-on.', effects: ['write'] },
    { name: 'addons_uninstall', description: 'Disable an add-on, close its sessions and remove its installed bytes.', effects: ['destructive'] },
    { name: 'integrations_list', description: 'List saved integrations without tokens or server configuration.', effects: ['read'] },
    { name: 'integrations_disconnect', description: 'Disconnect a saved integration.', effects: ['destructive'] },
].map(definition => ({ ...definition, inputSchema: z.toJSONSchema(addonToolSchemas[definition.name as AddonManagementToolName], { io: 'input' }) }));

/** Integration tools expose sign-in progress and secret configuration status, never codes or values. */
export const integrationOAuthTools = [
    { name: 'agent_plugin_connect', description: 'Prepare owner browser sign-in or check a saved connection. waiting-for-sign-in gives the owner a secure browser link. saved_unverified or catalog_verified still needs a separately authorized scoped read to verify account access. Never request an API key.', effects: ['write'] },
    { name: 'integrations_plugin_secret_status', description: "Check whether an installed plugin's declared secrets are configured. Never returns values. Enter secrets in owner settings or CLI stdin, never chat.", effects: ['read'] },
    { name: 'integrations_oauth_start', description: 'Start browser sign-in for an installed plugin with a registered OAuth app. Returns a URL and transaction ID; unavailable apps need server configuration. Never request codes in chat.', effects: ['write'] },
    { name: 'integrations_oauth_status', description: 'Before starting, look up pluginId for typed preflight status, exact callback URL, setup cards and secret-free connection summaries. Use transactionId to check an existing sign-in. A saved credential still needs a separately authorized scoped vendor read. Never request app secrets or codes in chat.', effects: ['read'] },
].map(definition => ({ ...definition, inputSchema: z.toJSONSchema(addonToolSchemas[definition.name as AddonManagementToolName], { io: 'input' }) }));

/** Connection help is a pointer, deliberately excluded from the callable management tools. */
export const integrationConnectHelp = { page: '/addons/integrations', cli: 'om integrations connect --token-stdin' } as const;

export const addonGuidanceInput = z.strictObject({ skill: idSchema.optional(),
    file: z.string().max(256).regex(/^references\/(?:[a-z0-9-]+\/)*[a-z0-9-]+\.json$/).optional() });

const addonSkillMetadata = z.object({ name: idSchema, description: z.string().max(4096) });
const sourceKinds = { skill: 'Standalone skill', plugin: 'Plugin', 'agent-plugin': 'Agent plugin' } as const;

/** Called only AFTER the assistant dispatcher authorizes this exact management call.
 * Owner HTTP uses the same lifecycle, authenticated independently at ingress.
 * @example await invokeAddonManagementTool({ context, name: 'addons_list', input: { limit: 25 }, dependencies });
 */
export async function invokeAddonManagementTool(required: { context: CallContext; name: string; input: unknown; dependencies: AddonToolDependencies }, optional?: CallOptions): Promise<Outcome<unknown>> {
    return addonBoundary({ ...required, operation: 'addons.management', run: async () => {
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
                invoke: async ({ value }) => required.dependencies.integrations.setPluginSecret?.({ context: required.context, request: { ...value, values: null } }, optional) ?? addonFailure({ code: 'unavailable' }) });
            case 'integrations_oauth_client_clear': return parseAndInvoke({ schema: clearInput, input: required.input,
                invoke: async ({ value }) => required.dependencies.integrations.setOAuthClient?.({ context: required.context, request: { ...value, client: null } }, optional) ?? addonFailure({ code: 'unavailable' }) });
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
                invoke: async ({ value: request }) => required.dependencies.integrations.startOAuth?.({ context: { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } }, request }, optional) ?? addonFailure({ code: 'unavailable' }) });
            case 'integrations_oauth_status': return parseAndInvoke({ schema: oauthStatusQuerySchema, input: required.input,
                invoke: async ({ value }) => required.dependencies.integrations.oauthStatus?.({ context: { ...required.context, principal: { kind: 'owner', ownerId: required.context.scope.ownerId } }, ...value }, optional) ?? addonFailure({ code: 'unavailable' }) });
            case 'integrations_connect': return { ok: true, value: integrationConnectHelp };
            default: return addonFailure({ code: 'invalid_input' });
        }
    } }, optional);
}

type InstallToolInput = z.infer<typeof installAddonToolSchema>;
type PackageCall = { context: CallContext; dependencies: AddonToolDependencies };

async function attachedPackage(required: PackageCall & { ref: { id: string; name: string } }) {
    const { context, ref, dependencies } = required;
    if (!await dependencies.hasRunZip?.({ context, ...ref })) return;
    const row = await dependencies.packages?.({ context, id: ref.id });
    if (row?.name === ref.name && (row.packageKind === 'zip' || !context.runId && context.principal.kind === 'owner')) return row;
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
            const description = [sourceKinds[addon.kind] + ': ' + addon.name + ' (' + addon.id + ')',
                skills.length ? 'Pass the skill name in input.skill. For an agent plugin, pass input.file to read one references/<route>.json file. Skills: ' + skills.map(skill => skill.name).join(', ') : '',
                ...skills.map(skill => skill.description), addon.description].filter(Boolean).join('\n').slice(0, 4096);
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
        return parseBoundary({ schema: boundedJsonSchema, input: { ...selected.value, source: { id: addon.id, name: addon.name, kind: addon.kind } } });
    } }, optional);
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
function sourceName(required: { addon: AddonSummary }): string {
    return 'addon_' + required.addon.kind.replace('-', '_') + '_' + createHash('sha256').update(required.addon.id).digest('hex').slice(0, 32);
}

/** Reuse connected sign-in or begin the existing sealed OAuth flow; no credential enters chat. */
async function connectHostedPlugin(required: { dependencies: AddonToolDependencies; context: CallContext; pluginId: string }, optional?: CallOptions): Promise<Outcome<unknown>> {
    const { dependencies, pluginId } = required;
    const context = { ...required.context, principal: { kind: 'owner' as const, ownerId: required.context.scope.ownerId } };
    const saved = await dependencies.integrations.list({ context, query: { pluginId, limit: 100 } }, optional);
    if (!saved.ok) return saved;
    const [current, another] = saved.value.items.filter(item => item.pluginId === pluginId && item.status === 'saved');
    if (saved.value.cursor || another) return addonFailure({ code: 'conflict' });
    const verified = current ? await verifySavedOAuth({ dependencies, context, pluginId, connectionId: current.connectionId }, optional) : undefined;
    if (verified?.ok) return { ok: true, value: { status: verified.value, nextStep: 'Ask the owner before running one scoped read-only vendor check.' } };
    if (verified && !['unauthenticated', 'expired'].includes(verified.error.code)) return verified;
    const started = await dependencies.integrations.startOAuth?.({ context, request: { pluginId } }, optional);
    if (!started) return addonFailure({ code: 'unavailable' });
    return started.ok ? { ok: true, value: { status: 'waiting-for-sign-in', ...started.value } } : started;
}

/** Enabling refreshes persisted MCP bindings; the host then verifies the saved connection. */
async function verifySavedOAuth(required: Parameters<Integrations['access']>[0] & { dependencies: AddonToolDependencies }, optional?: CallOptions): Promise<Outcome<OAuthVerification>> {
    const { dependencies, context, pluginId, connectionId } = required;
    const enabled = await dependencies.addons.setEnabled({ context, request: { kind: 'agent-plugin', id: pluginId, enabled: true } }, optional);
    if (!enabled.ok) return enabled;
    return dependencies.verifyOAuth?.({ context, pluginId, connectionId }, optional) ?? addonFailure({ code: 'unavailable' });
}
