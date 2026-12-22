/** Thin executable host: published Jini installation, discovery, claims, loader and contributions. */
import { createPluginContributionCapture, PluginConflictError, pluginCapabilitySet, resolvePluginConflicts,
    setPluginEnabled, uninstallPlugin, validateBrowserProviders } from '@jini-ai/plugins/host';
import type { CapabilityScopedSdkCoreDeps, ManifestHostPorts, PluginActivationRepoPort,
    PluginContributionRegistry, PluginDiscoveryRecord, PluginManifest, PluginTierPolicy, AdmittedBrowserProvider } from '@jini-ai/plugins/host';
import type { PluginSdk } from '@jini-ai/core/contracts/plugin-sdk';
import { discoverPlugins, installSitePlugin, loadPlugin, PluginInstallError, previewSitePluginInstall, siteEntryPath, verifyPluginSnapshotIntegrity } from '@jini-ai/plugins/host/node';
import type { VerifyDigestPort } from '@jini-ai/plugins/host';
import type { AddonSummary, CallContext } from '@open-marketing/contracts';
import type { AddonPackageAdapter } from './addons.js';
import { addonFailure } from './addons.js';
import { addonToolEffectsSchema } from '@open-marketing/contracts';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { ChartAssets } from './inbound/chart-assets.js';

// Match only Jini 0.7.4's leading validation reason; none of its input values reach the response.
const manifestDiagnostics = [
    [/^(?:missing required manifest field 'id'|'id' must|id ')/, 'Use a valid id in jini.plugin.json.'],
    [/^(?:missing required manifest field 'version'|version ')/, 'Use a semantic version such as 1.0.0 in jini.plugin.json.'],
    [/^(?:missing required manifest field 'engine'|'engine' must|engine [0-9])/, 'Use a supported plugin engine in jini.plugin.json.'],
] as const;

/** Translate only recognized destination and package checks, whose messages can contain input. */
function refuseExecutableInstall(required: { error: unknown }): never {
    const { error } = required;
    if (!(error instanceof PluginInstallError)) throw error;
    switch (error.code) {
        case 'PLUGIN_MANIFEST_INVALID': {
            const message = manifestDiagnostics.find(([pattern]) => pattern.test(error.message))?.[1]
                ?? 'Check jini.plugin.json for valid fields, including name and SDK range.';
            throw addonFailure({ code: 'invalid_input', message }).error;
        }
        case 'PLUGIN_INTEGRITY_INVALID': throw addonFailure({ code: 'invalid_input', message: 'Update jini.plugin.json integrity to match the packaged files.' }).error;
        case 'PLUGIN_ENABLED': throw addonFailure({ code: 'conflict', message: 'Turn off the plugin in every workspace before upgrading.' }).error;
        case 'PLUGIN_DOWNGRADE': throw addonFailure({ code: 'conflict', message: 'Choose a newer plugin version. Downgrades are refused.' }).error;
        case 'PLUGIN_VERSION_EXISTS': throw addonFailure({ code: 'conflict', message: 'Change the version to update this plugin.' }).error;
        default: throw error;
    }
}

export interface ExecutablePluginHostDependencies {
    host: ManifestHostPorts; installDir: string; activations: PluginActivationRepoPort;
    registry: PluginContributionRegistry; tierPolicy: PluginTierPolicy; clock: { nowMs(): number };
    verifyDigest: VerifyDigestPort;
    browserProviders: Pick<ChartAssets, 'replace' | 'remove'>;
    snapshotVerified(required: { entryPath: string; manifest: PluginManifest }): Promise<{ entryPath: string; files: ReadonlyMap<string, Uint8Array> }>;
    importVerified(required: { entryPath: string; manifest: PluginManifest }): Promise<unknown>;
    removeBytes(required: { pluginId: string }): Promise<void>;
    coreDeps: Omit<CapabilityScopedSdkCoreDeps, 'contributions'>;
}

const declaredDescription = z.object({ description: z.string().trim().min(1).max(200) });

/** The plugin's own one-line description; a package without one keeps the inventory lead. The preview
 * has already validated the manifest. */
function descriptionLead({ files }: { files: ReadonlyMap<string, Uint8Array> }): string {
    const declared = declaredDescription.safeParse(JSON.parse(new TextDecoder().decode(files.get('jini.plugin.json'))));
    return declared.success ? declared.data.description.replace(/\s+/g, ' ') : 'Inspect the published server-tool inventory for this installed site plugin.';
}

/** Installation never imports code. Enable uses fresh discovery and Jini's shared claim owner.
 * Browser assets and server code use the same verified snapshot.
 * @example const packages = createExecutablePluginHost({ host, installDir, activations, registry, ...effects });
 * @complexity Bounded package bytes plus Jini's claim checks; arbitrary plugin setup is owner-unrestricted.
 */
export function createExecutablePluginHost(required: ExecutablePluginHostDependencies): AddonPackageAdapter & {
    replaceBundled(input: Parameters<AddonPackageAdapter['prepare']>[0] & { previous: AddonSummary }): Promise<AddonSummary>;
} {
    const discover = () => discoverPlugins({ ...required.host, installDir: required.installDir, builtIns: [], tierPolicy: required.tierPolicy });
    const conflicts = async (input: { manifest: PluginManifest }) => {
        const discovery = await discover();
        const activations = await required.activations.listAll({});
        return resolvePluginConflicts({ ...required.host, workspaceId: activations[0]?.workspaceId ?? '', discovery: [...discovery,
            { id: input.manifest.id, name: input.manifest.name, version: input.manifest.version, source: 'site', status: 'valid', errors: [], manifest: input.manifest }], activations,
            coreClaims: [{ kind: 'route', key: '/api/addons/*', mode: 'exclusive' }] }, { candidateId: input.manifest.id }).get(input.manifest.id) ?? [];
    };
    async function prepare(input: Parameters<AddonPackageAdapter['prepare']>[0], options: { replace?: boolean } = {}): ReturnType<AddonPackageAdapter['prepare']> {
        const archiveReader = async () => new Map(input.files);
        const deps = { ...required.host, installDir: required.installDir, builtInIds: [], archiveReader,
            tierPolicy: required.tierPolicy, repo: required.activations, conflicts };
        const request = { archive: new Uint8Array([0]), deps, replace: options.replace }; // The reader retains validated files.
        const preview = await previewSitePluginInstall(request).catch(error => refuseExecutableInstall({ error }));
        return { summary: { id: preview.id, kind: 'plugin', name: preview.name, description: `${descriptionLead({ files: input.files })}
Use when: You need to see which server commands and input schemas the enabled plugin makes available.
Don't use when: You need the providers Studio can use to draw charts — use om_chart_providers_list instead.
Arguments: Call with no arguments to inspect this plugin. The guide's skill and reference inputs have no effect on the site plugin inventory.
Returns: The source package and a tools array with command names and schemas. An empty array means there are no server tool contributions in the active registry.
Side effects: None; read-only.
Fails when: The selected ${preview.name} revision has changed (conflict), or the enabled plugin cannot be read from discovery (unavailable).`,
            version: preview.version, enabled: false, revision: input.revision },
            async commit() { await installSitePlugin({ ...request, expectedDigest: preview.digest }).catch(error => refuseExecutableInstall({ error })); } };
    }
    return {
        prepare,
        async replaceBundled(input) {
            // Boot invokes this only for a known built-in digest. Keep the catalog row until the
            // atomic Jini replacement succeeds, so restart can retry with the same owner choice.
            await this.setEnabled({ context: input.context, addon: input.previous, enabled: false });
            const prepared = await prepare(input, { replace: true });
            if (prepared.summary.id !== input.previous.id) throw new Error('Bundled plugin identity changed');
            await prepared.commit({ previous: input.previous });
            return prepared.summary;
        },
        async setEnabled(input) {
            const discovery = await discover();
            const record = discovery.find(row => row.id === input.addon.id);
            if (input.enabled) await assertClaims({ record, context: input.context, discovery });
            // Unregister immediately, even when persistence or Jini's disable callback fails.
            if (!input.enabled) detach({ pluginId: input.addon.id });
            if (!input.enabled && !record) return clearActivation(input);
            await setPluginEnabled({ input: { workspaceId: input.context.scope.workspaceId, pluginId: input.addon.id, enabled: input.enabled },
                deps: { clock: required.clock, repo: required.activations, discovery,
                    onEnabled: async () => { await enable({ record: record! }); },
                    onDisabled: pluginId => detach({ pluginId }) } });
        },
        async remove(input) {
            detach({ pluginId: input.addon.id });
            await uninstallPlugin({ input: { pluginId: input.addon.id, workspaceId: input.context.scope.workspaceId,
                at: new Date(required.clock.nowMs()).toISOString(), actor: { principalId: principalId({ context: input.context }) } },
                deps: { repo: required.activations, discovery: await discover(), remove: async ({ id }) => {
                    await required.removeBytes({ pluginId: id }); return { ok: true, version: null };
                } } });
            await required.activations.deleteActivation({ workspaceId: input.context.scope.workspaceId, pluginId: input.addon.id });
        },
        async describe(input) {
            const activation = await required.activations.getActivation({ workspaceId: input.context.scope.workspaceId, pluginId: input.addon.id });
            if (!activation?.enabled || activation.version !== input.addon.version) throw new Error('Plugin inactive');
            const record = (await discover()).find(row => row.id === input.addon.id);
            if (!record?.manifest || record.status !== 'valid') throw new Error('Plugin unavailable');
            const manifest = record.manifest;
            const contributions = required.registry.list({}).find(row => row.pluginId === input.addon.id);
            return { effects: executableEffects({ manifest }),
                tools: contributions?.tools.map(tool => ({ name: tool.name, description: tool.description,
                    inputSchema: tool.inputSchema, effects: executableEffects({ manifest }) })) ?? [] };
        },
    };

    /** Disable/failure closes both server contributions and browser asset discovery. */
    function detach(input: { pluginId: string }): void {
        required.browserProviders.remove(input);
        required.registry.detach(input);
    }

    /** Jini refuses to disable a plugin whose files are gone, and to install over an enabled record. */
    async function clearActivation(input: { context: CallContext; addon: AddonSummary }): Promise<void> {
        const activation = await required.activations.getActivation({ workspaceId: input.context.scope.workspaceId, pluginId: input.addon.id });
        if (activation?.enabled) await required.activations.save({ ...activation, enabled: false, updatedAt: new Date(required.clock.nowMs()).toISOString() });
    }

    async function assertClaims(input: { record?: PluginDiscoveryRecord; context: CallContext; discovery: readonly PluginDiscoveryRecord[] }): Promise<void> {
        if (!input.record?.manifest) throw new Error('Invalid plugin');
        const found = resolvePluginConflicts({ ...required.host, workspaceId: input.context.scope.workspaceId, discovery: input.discovery,
            activations: await required.activations.listAll({}), coreClaims: [{ kind: 'route', key: '/api/addons/*', mode: 'exclusive' }] }, { candidateId: input.record.id });
        const conflicts = found.get(input.record.id) ?? [];
        if (conflicts.length) throw new PluginConflictError({ pluginId: input.record.id, conflicts });
    }

    /** Loader owns integrity -> SDK range -> import -> setup; capture/registry own cleanup. */
    async function enable(input: { record: PluginDiscoveryRecord }): Promise<void> {
        const manifest = input.record.manifest!;
        detach({ pluginId: input.record.id });
        const capture = createPluginContributionCapture({ manifest });
        let sdk: PluginSdk | undefined;
        const binding = { ...required.host.pluginSdkBinding, buildSdk(value: { sdk: PluginSdk }) {
            sdk = required.host.pluginSdkBinding.buildSdk(value); return sdk;
        } };
        const entryPath = siteEntryPath({ installDir: required.installDir, id: input.record.id, version: input.record.version });
        try {
            const snapshot = await required.snapshotVerified({ entryPath, manifest });
            const providers = retainOmChartProviders({ pluginId: input.record.id, manifest, files: snapshot.files });
            // Owner decisions 10/11: enabled bundled/uploads share OM's integrity-only browser
            // admission. Omit declarations ONLY from Jini's loader view to skip its built-in gate;
            // stored manifests, source identity, integrity, SDK and server execution checks stay intact.
            const { browserProviders: _browserProviders, ...serverManifest } = manifest;
            const result = await loadPlugin({ record: input.record, manifest: serverManifest, entryPath: snapshot.entryPath, pluginSdkBinding: binding,
                verifyDigest: required.verifyDigest, tierPolicy: required.tierPolicy,
                importModule: async () => ({ exported: await required.importVerified({ entryPath: snapshot.entryPath, manifest }) }),
                coreDeps: { ...required.coreDeps, contributions: capture } });
            if (!result.loaded) throw new Error('Plugin load failed');
            if (sdk) required.registry.replace({ contributions: capture.seal({ sdk }) });
            required.browserProviders.replace({ pluginId: input.record.id, providers });
        } catch {
            detach({ pluginId: input.record.id });
            throw new Error('Plugin enable failed');
        }
    }
}

/** Unknown runtime capabilities never imply read. Known financial/destructive effects survive. */
function executableEffects(required: { manifest: PluginManifest }): string[] {
    return [...new Set(pluginCapabilitySet({ manifest: required.manifest }).flatMap(capability => addonToolEffectsSchema.parse([capability.replace(/^capability:/, '')])))];
}

function principalId(required: { context: CallContext }): string {
    const principal = required.context.principal;
    switch (principal.kind) {
        case 'owner': return principal.ownerId;
        case 'agent': return principal.runId;
        case 'service': return principal.serviceId;
    }
}

/** Importer helper input: Jini snapshots the exact module graph in server composition. */
export function executablePackageRoot(required: { entryPath: string }): string { return dirname(dirname(required.entryPath)); }

/** Retain only declared chart assets from the enabled plugin's complete verified snapshot.
 * Jini owns declaration validation and package integrity; reads return copies of retained bytes.
 * @example retainOmChartProviders({ pluginId, manifest, files });
 * @throws Invalid declarations or incomplete/corrupt package bytes; publishes nothing on failure.
 * @complexity O(package bytes + declared assets); snapshot/install caps bound package size.
 */
export function retainOmChartProviders(required: { pluginId: string; manifest: PluginManifest; files: ReadonlyMap<string, Uint8Array> }): readonly AdmittedBrowserProvider[] {
    const { manifest, files } = required;
    if (validateBrowserProviders({ browserProviders: manifest.browserProviders, integrity: manifest.integrity }).length) throw new Error('Invalid chart declarations');
    verifyPluginSnapshotIntegrity({ files, integrity: manifest.integrity });
    return (manifest.browserProviders ?? []).map(declaration => ({ pluginId: required.pluginId, version: manifest.version,
        declaration: { ...declaration, kinds: [...declaration.kinds] },
        assets: [declaration.javascript, ...(declaration.stylesheet ? [declaration.stylesheet] : [])].map(path => {
            const bytes = Uint8Array.from(files.get(path)!);
            return { path, digest: manifest.integrity[path], contentType: path.endsWith('.css') ? 'text/css' as const : 'text/javascript' as const,
                readBytes: () => bytes.slice() };
        }) }));
}
