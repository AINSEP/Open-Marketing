import type { ReadAddonChoices } from '../storage/bundled-addon-choice-store.js';
import { errorCodeOf } from '@jini-ai/core/primitives/errors';
import { observeFailureCause } from '../failure-detail.js';
import { realpath } from 'node:fs/promises';
import { readPluginPackageFiles } from '@jini-ai/plugins/host/node';
import { createPackageInspection, type PackageDirectory } from '../addon-package-files.js';
import { createDeferredSessions } from './addon-sessions.js';
import { activationRepository } from './addon-activation-store.js';
import { recordedRevisionFilesystem } from './recorded-revisions.js';
/** Independent add-on composition; boot integration is sequenced by the Coordinator. */
import * as fs from 'node:fs/promises';
import type { Dirent } from 'node:fs';
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { buffer } from 'node:stream/consumers';
import { basename, dirname, join, relative } from 'node:path';
import type { TimeBootStep } from '../observability/timing.js';
import { pathToFileURL } from 'node:url';
import { z } from 'zod';
import { AgentPluginHostIncompatibleError, AgentPluginInstallError, AgentPluginUpdateError, createAgentPluginLayout, createAgentPluginLifecycle, describeAgentPluginCompatibility, isAgentPluginName, PackagePathViolation, parseAgentPluginManifest, planAgentPluginUpdate } from '@jini-ai/agent-plugins/lifecycle';
import type { AgentPluginLayout, AgentPluginLifecycleRequired, InstalledAgentPlugin } from '@jini-ai/agent-plugins/lifecycle';
import { createNodeAgentPluginEffects } from '@jini-ai/node-adapters/agent-plugins';
import { writeJsonFileAtomicAsync } from '@jini-ai/platform/fs';
import { readBootIdentity, withFileLock } from '@jini-ai/platform/fs/file-lock';
import { createNodeSkillFilesystem, createSkillInstaller, createSkillLayout, createYauzlSkillArchiveReader, SkillInputError, validateSkillMarkdown, validateSkillPath } from '@jini-ai/agentic/skills/install';
import type { SkillZipSdkPort, YamlReaderPort } from '@jini-ai/agentic/skills/install';
import { createPluginContributionRegistry } from '@jini-ai/plugins/host';
import type { ManifestHostPorts, PluginTierPolicy } from '@jini-ai/plugins/host';
import type { DefinedPlugin } from '@jini-ai/core/contracts/plugin-sdk';
import { sitePluginRoot, snapshotPluginModuleGraph, snapshotSitePluginPackage } from '@jini-ai/plugins/host/node';
import type { AddonSummary, CallContext, ClockPort, IdPort, ObserverPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import type { CredentialSqlPort } from '@open-marketing/credentials';
import { addonSummarySchema, addonToolEffectsSchema, boundedJsonSchema, capabilityEnvelopeSchema, digestSchema, idSchema } from '@open-marketing/contracts';
import { createSqlAddonRepository } from '../addons.js';
import { guidanceFile } from '../addon-tools.js';
import { withConversionSettings } from '../integrations.js';
import { createPluginService, createReadCache, addonBoundary, addonFailure } from '@open-marketing/plugins';
import type { AddonDependencies, PluginAuditPort } from '@open-marketing/plugins';
import type { AddonDescription, AddonPackageAdapter, PreparedAddon } from '@open-marketing/plugins';
import { addonAgentArchiveReader, decodeAddonUpload } from '../addon-upload.js';
import { createExecutablePluginHost, executablePackageRoot } from '../plugin-host.js';
import { createExternalMcpStore, mcpSessionUnavailable, parseAgentPluginRoster } from '../external-mcp.js';
import type { ExternalMcpConnection, ExternalMcpSessions } from '../external-mcp.js';
import { createChartAssets, handleChartAssetRequest } from '../inbound/chart-assets.js';
import type { HttpRequest } from '../ports.js';
import type { InspectableAddons } from '../inbound/addons.js';
import type { AgentPluginState } from './agent-plugin-backends.js';
import { memoizePluginStates, type AgentPluginDiscovery } from '../agent-plugin-discovery.js';
import { credentialAssetMatches, credentialIcon, maxCredentialAssetBytes, parseCredentialCardManifest } from '../integration-credential-cards.js';
import type { CredentialCardReader } from '../integration-credential-cards.js';
import { hostOverlaySchema, projectHostManifest } from './agent-plugin-overlay.js';
import { addonOperatorPrefix, legacyDisabledAddons } from './bundled-addon-choices.js';

/** Native effects are created ONLY here; tests inject temporary roots/readers/clock/ids.
 * YAML and executable module loading are supplied by composition; no new dependency is installed.
 * The loader receives a verified snapshot URL and returns its default export; errors propagate to Jini.
 * @example createNodeAddonEffects({ clock, ids, loadModule });
 * @complexity Constant adapter work; evaluated plugin code has owner-defined cost.
 */
export function createNodeAddonEffects(required: { clock: ClockPort; ids: IdPort; loadModule(required: { moduleUrl: string }): Promise<unknown> }) {
    const native = createNodeAgentPluginEffects({ readBootIdentity, withFileLock, writeJsonFileAtomicAsync }, { filesystem: fs });
    const yauzl = createRequire(import.meta.url)('yauzl') as SkillZipSdkPort;
    return { ...native, filesystem: fs, skillFilesystem: createNodeSkillFilesystem({}),
        archiveReader: createYauzlSkillArchiveReader({ yauzl }),
        clock: { ...native.clock, nowMs: () => required.clock.now({}), monotonicMs: () => required.clock.now({}) },
        ids: { ...native.ids, newId: () => required.ids.next({}) },
        importModule: (input: { entryPath: string }) => required.loadModule({ moduleUrl: pathToFileURL(input.entryPath).href }) };
}
export type AddonEffects = ReturnType<typeof createNodeAddonEffects>;
export type SyncAddonOAuth = (required: { context: CallContext; pluginId: string; removed?: true }) => Promise<void>;

function agentDiscovery({ manifest }: { manifest: unknown }): AddonDescription['discovery'] {
    const parsed = parseAgentPluginManifest({ value: manifest }, { identityNamespace: 'io.github.ainsep.openmarketing' });
    if (!parsed.ok) return undefined;
    const { keywords, provides: capabilities, toolKeywords } = parsed.manifest;
    return { ...(keywords && { keywords }), ...(capabilities && { capabilities }), ...(toolKeywords && { toolKeywords }) };
}

type CatalogPackageLookup = { pluginId: string; catalog?: AddonSummary };
type PluginStateLookup = { context: CallContext; pluginId: string; catalog: AddonSummary; bundled: boolean };
type PackageIdentity = Pick<InstalledAgentPlugin, 'archiveDigest' | 'pluginId' | 'packageRoot'>;
type PackageFiles = PackageIdentity & Pick<InstalledAgentPlugin, 'files'>;
type DeclarationPackage = PackageFiles & { raw: string };

// An upload cannot replace an installed package under this version, so different bytes are an older shipped build.
const bundledChartVersion = '0.1.2';
/** A bundled chart plugin is OM's own build in `<id>/0.1.2/`, or one that a registry package publishes,
 * named by `<id>/package-source.json`. Its `manifest` fields fill what the published manifest lacks: the
 * card description, and the publisher id installed copies already carry, which an upgrade cannot change. */
const chartOverlaySchema = z.object({ description: z.string(), extensions: z.record(z.string(), z.unknown()) });
const chartDeclarationSchema = z.object({ registryPackage: z.string(), manifest: chartOverlaySchema });
const chartCatalogSchema = z.array(z.object({ id: z.string(), version: z.string(), path: z.string() }));
const chartManifestSchema = z.looseObject({ version: z.string(), description: z.string().optional(),
    extensions: z.record(z.string(), z.unknown()).optional(), integrity: z.record(z.string(), z.string()) });

/** One binding per authenticated owner/workspace. The hash binds both identity fields into paths.
 * No filesystem/network work at construction. start seeds bundled packages with declared activation
 * and restores persisted operator choices; dispose closes runtimes without changing those choices.
 * @example const binding = bindServerAddons({ context, db, unit, stateRoot, projectRoot, clock, effects, observer, yamlReader, sessions, audit, runningJobs });
 * @complexity <=1000 catalog entries, <=100 MCP rows; no vendor calls on disabled bundled load.
 */
export function bindServerAddons(required: { spreadsheetSqlEngine?: 'duckdb'; context: CallContext; db: CredentialSqlPort; unit: UnitOfWork; stateRoot: string; projectRoot: string;
    clock: ClockPort; effects: AddonEffects; observer: ObserverPort; yamlReader: YamlReaderPort; federationCatalogFailed?(input: { context: CallContext; pluginId: string }): Promise<boolean>; sessions: ExternalMcpSessions; audit: PluginAuditPort;
    runningJobs: AddonDependencies['runningJobs']; changed?(input: { context: CallContext; pluginId: string }): void; oauthOverlay?: ReadonlyMap<string, unknown>; syncOAuthProvider?: SyncAddonOAuth; readChoices?: ReadAddonChoices; timeStep?: TimeBootStep }) {
    const scopeId = scopeKey({ context: required.context });
    const timeStep: TimeBootStep = required.timeStep ?? (({ run }) => run());
    const root = join(required.stateRoot, 'addons', scopeId);
    const repo = createSqlAddonRepository({ db: required.db });
    const registry = createPluginContributionRegistry({});
    const charts = createChartAssets({});
    const externalMcp = createExternalMcpStore(required);
    const deferred = createDeferredSessions({ failed: () => reportRestore({ operation: 'addons.agent-plugin.restore', outcome: 'connect_failed' }) });
    const layout = createAgentPluginLayout({ root: join(root, 'agent-plugins') });
    const world = layout.forWorkspace({ workspaceId: scopeId });
    // The service's workspace mutation guard gives one update ownership of the Jini callback.
    let publishUpdate: ((input: { installed: InstalledAgentPlugin }) => Promise<void>) | undefined;
    const provisioning: AgentPluginLifecycleRequired['mcpProvisioning'] = {
        async provision(input) { await publishUpdate?.(input); },
        async setEnabled({ pluginId, enabled }) { checked({ result: await externalMcp.setPluginEnabled({ context: required.context, pluginId, enabled }) }); },
        async remove({ pluginId }) { checked({ result: await externalMcp.removePlugin({ context: required.context, pluginId }) }); },
        async notifyRosterChanged() { /* Source discovery reads the current catalog; no second registry. */ },
    };
    const lifecycleOptions: AgentPluginLifecycleRequired = { ...required.effects, layout, productName: 'Open Marketing', extensionNamespace: 'io.github.ainsep.openmarketing',
        seededEnabledPluginIds: new Set(), retiredBundledPlugins: new Map(), bundledArchiveMagic: 'OM_AGENT_PLUGIN_ARCHIVE_V1', deliveryMode: 'pointer',
        formatPluginToolPointer: ({ pluginId }) => 'Describe the installed add-on ' + pluginId,
        mcpProvisioning: provisioning, fetch: async () => { throw new Error('Remote installs unavailable'); },
        outboundGuard: { async assertAllowed() { throw new Error('Remote installs unavailable'); } } };
    const lifecycle = createAgentPluginLifecycle(lifecycleOptions);
    /** Boot installs see one revision of each bundled package; uploads keep checking against all of them. */
    const seedingInstaller: CreateSeedingInstaller = ({ digests }) => createAgentPluginLifecycle({ ...lifecycleOptions,
        filesystem: recordedRevisionFilesystem({ filesystem: lifecycleOptions.filesystem, workspaceRoot: world.root, digests }) });
    const skillLayout = createSkillLayout({ root: join(root, 'skills'), stagingRoot: join(root, 'skill-staging'), workspaceDirectory: 'workspaces', stateFileName: '.om-skill.json' });
    const skillInstaller = createSkillInstaller({ layout: skillLayout, filesystem: required.effects.skillFilesystem,
        archiveReader: required.effects.archiveReader, yamlReader: required.yamlReader, ids: { next: () => required.effects.ids.newId() },
        toolId: ({ name }) => 'skill_' + name, fetch: async () => { throw new Error('Remote installs unavailable'); },
        toolSourceLoader: { async load() {
            const location = skillLayout.resolve({ workspaceId: scopeId });
            await required.effects.skillFilesystem.mkdir({ path: location.workspaceRoot });
            const entries = await required.effects.filesystem.readdir(location.workspaceRoot, { withFileTypes: true });
            if (entries.length > 1000) throw new RangeError('Skill catalog cap');
            const sources = [];
            for (const entry of entries) {
                if (!entry.isDirectory()) continue;
                const directory = join(location.workspaceRoot, entry.name);
                const bytes = await required.effects.skillFilesystem.readFile({ path: join(directory, 'SKILL.md'), maxBytes: 65536 });
                const metadata = validateSkillMarkdown({ markdown: Buffer.from(bytes).toString('utf8'), yamlReader: required.yamlReader });
                if (metadata.name !== entry.name) throw new Error('Skill directory mismatch');
                sources.push({ id: 'skill_' + metadata.name, skillName: metadata.name, description: metadata.description, directory: entry.name });
            }
            return sources;
        } } });
    const activations = activationRepository({ db: required.db, context: required.context });
    const packages = {
        plugin: createExecutablePluginHost({ host: executableHostPorts({}), installDir: join(root, 'plugins'), activations, registry,
            browserProviders: charts,
            tierPolicy: executableTierPolicy({}), clock: required.effects.clock,
            coreDeps: { getCurrentEntry: () => ({ workspaceId: scopeId, ext: {} }),
                writeExtField() { throw new Error('No content operation is active'); }, attachFilter() { throw new Error('No content hooks are mounted'); } },
            verifyDigest: async ({ absoluteFilePath }) => 'sha256-' + createHash('sha256').update(await required.effects.filesystem.readFile(absoluteFilePath)).digest('hex'),
            snapshotVerified: async input => {
                const entryPath = await snapshotPluginModuleGraph({ pluginRoot: executablePackageRoot(input), manifest: input.manifest });
                return { entryPath, files: await snapshotSitePluginPackage({ sourceDir: executablePackageRoot({ entryPath }) }) };
            },
            importVerified: input => required.effects.importModule({ entryPath: input.entryPath }),
            removeBytes: async ({ pluginId }) => { await required.effects.filesystem.rm(join(root, 'plugins', pluginId), { recursive: true, force: true }); } }),
        'agent-plugin': agentAdapter(),
        skill: skillAdapter(),
    };
    // A binding cannot operate on another owner's catalog while retaining this scope's byte paths.
    const scopedRepo = { list: async (input: { context: CallContext }) => { assertScope(input); return repo.list(input); },
        save: async (input: Parameters<typeof repo.save>[0]) => {
            assertScope(input);
            await repo.save(input);
            if (input.addon.kind === 'agent-plugin' && input.addon.enabled)
                await required.syncOAuthProvider?.({ context: input.context, pluginId: input.addon.id });
        },
        remove: async (input: Parameters<typeof repo.remove>[0]) => {
            assertScope(input);
            await repo.remove(input);
            if (input.kind === 'agent-plugin')
                await required.syncOAuthProvider?.({ context: input.context, pluginId: input.id, removed: true });
        } };
    const service = createPluginService({ repo: scopedRepo, packages, ids: { next: () => required.effects.ids.newId() }, observer: required.observer, audit: required.audit, runningJobs: required.runningJobs,
        decodeUpload: (input, options) => decodeAddonUpload({ ...input, archiveReader: required.effects.archiveReader }, options) });
    const builtInCharts = new Set<string>();
    /** Every tool call lists the catalog; an installed revision's declarations are read once. */
    const catalogDisplays = createReadCache<Awaited<ReturnType<typeof agentCatalogDisplay>>>({ limit: 500 });
    /** The tool catalog reads plugin state on every tool request, and reading a package's files is the slow part. */
    const packageStates = createReadCache<Awaited<ReturnType<typeof readPackageState>>>({ limit: 500 });
    const catalogChecks = new Map<string, () => boolean>();
    let bundledDefaults: ReadonlyMap<string, BundledDefault> = new Map();
    const addons: InspectableAddons = { ...service, list: listWithOrigin,
        install: (input, options) => publishChange({ context: input.context, result: service.install(input, options) }),
        setEnabled: (input, options) => publishChange({ context: input.context, result: service.setEnabled(input, options) }),
        uninstall: (input, options) => publishChange({ context: input.context, result: service.uninstall(input, options) }),
        packageFiles: createPackageInspection({ packageDirectory, realpath, readFiles: readPluginPackageFiles }) };
    async function publishChange<T extends { id: string }>({ context, result }: { context: CallContext; result: Promise<Outcome<T>> }): Promise<Outcome<T>> {
        dropPackageReads();
        const completed = await result.finally(dropPackageReads);
        if (completed.ok) required.changed?.({ context, pluginId: completed.value.id });
        return completed;
    }
    /** One running page check per plugin id. */
    const pageChecks = new Map<string, ReturnType<typeof lifecycle.findTrustedPluginPackages>>();
    /** Trusted page verdicts kept between package changes, for page requests and the tool catalog alike. */
    const pageVerdicts = new Map<string, object>();
    let packageGeneration = 0;
    return { addons, packageDirectory, externalMcp, registry, charts, discoverAgentPlugins, readCredentialCards,
        checkCatalog({ pluginId, ready }: { pluginId: string; ready(): boolean }) { catalogChecks.set(pluginId, ready); },
        /** Optional installed OAuth metadata, including disabled packages; bounded to 16 KiB. */
        readOAuthMetadata: (input: { context: CallContext; pluginId: string }): Promise<Outcome<string | null>> => addonBoundary({ ...input, dependencies: required, operation: 'addons.oauth-metadata', run: async () => {
            assertScope(input);
            const plugin = await credentialPackage(input);
            const descriptor = required.oauthOverlay?.get(input.pluginId);
            if (descriptor) return { ok: true, value: JSON.stringify(descriptor) };
            const path = 'io.github.ainsep.openmarketing/oauth.json';
            if (!plugin.files.includes(path)) { const overlay = await hostOverlay({ pluginId: input.pluginId }); return { ok: true, value: overlay?.oauth ? JSON.stringify(overlay.oauth) : null }; }
            return { ok: true, value: Buffer.from(await credentialFile({ plugin, path, maxBytes: 16384 })).toString('utf8') };
        } }),
        async readCredentialAsset(input: { context: CallContext; pluginId: string; path: string }): Promise<Outcome<Uint8Array>> {
            const manifest = await readCredentialCards(input, { withAssets: true });
            if (!manifest.ok) return manifest;
            return manifest.value.readAsset?.({ path: input.path }) ?? addonFailure({ code: 'unavailable' });
        },
        /** Server-only installed backend state, shared by bundled and uploaded packages.
         * Disabled plugins are skipped before metadata reads. */
        async agentPluginState(input: { context: CallContext; pluginId: string }): Promise<AgentPluginState | null> {
            assertScope(input);
            const catalog = await repo.readAgentPlugin(input);
            if (!catalog?.enabled) return null;
            const activation = await lifecycle.readAgentPluginActivations({ workspaceRoot: world.root });
            const record = activation.plugins[input.pluginId];
            if (!record?.enabled) return null;
            const current = await lifecycle.resolveAgentPluginActivation({ workspaceRoot: world.root, pluginId: input.pluginId });
            if (current.verdict !== 'active') return null;
            return readPluginState({ ...input, catalog, bundled: record.origin === 'bundled' });
        },
        findTrustedPage,
        // Coordinator selects this only after the existing owner cookie/origin authentication.
        async handleChartRequest(input: { request: HttpRequest; context: CallContext }) {
            try { assertScope(input); }
            catch { return { status: 403, body: addonFailure({ code: 'forbidden' }) }; }
            return handleChartAssetRequest({ ...input, charts, observer: required.observer });
        },
        /** Inventory reads use the same workspace fence as the HTTP asset handler. */
        listChartProviders: (input: { context: CallContext }) => addonBoundary({ ...input, dependencies: required, operation: 'addons.chart-providers', run: async () => {
            try { assertScope(input); }
            catch { return addonFailure({ code: 'forbidden' }); }
            return { ok: true, value: charts.list({}) };
        } }),
        /** deferSessions returns before saved MCP sessions connect, so dozens of them cannot outlast the host's boot deadline. */
        start: (options?: { deferSessions?: boolean }) => addonBoundary({ context: required.context, dependencies: required, operation: 'addons.start', run: async () => {
            let step = 'update reconcile';
            dropPackageReads();
            try {
                await timeStep({ name: 'add-ons: update check', run: () => lifecycle.reconcileAgentPluginUpdates({ workspaceId: scopeId }) });
                step = 'chart seeding';
                await timeStep({ name: 'add-ons: charts', run: seedCharts });
                step = 'bundled Agent Plugin seeding';
                bundledDefaults = await timeStep({ name: 'add-ons: bundled copy', run: () => seedBundledAgentPlugins({ lifecycle, layout, seedingInstaller,
                    workspaceId: scopeId, effects: required.effects, sourceRoot: join(required.projectRoot, 'content', 'agent-plugins'), timeStep }) });
                step = 'Agent Plugin restore';
                await timeStep({ name: 'add-ons: plugin restore', run: () => restoreAgentPlugins({ bundled: bundledDefaults,
                    deferSessions: options?.deferSessions === true }) });
                step = 'add-on restore';
                await timeStep({ name: 'add-ons: other restore', run: restoreOtherAddons });
            } catch (error) {
                return addonFailure({ code: 'unavailable', message: addonStartFailure({ step, cause: error }) });
            }
            deferred.run({});
            return { ok: true, value: undefined };
        } }),
        dispose: () => addonBoundary({ context: required.context, dependencies: required, operation: 'addons.dispose', run: async () => {
            await deferred.stop({});
            charts.dispose({});
            for (const contributions of registry.list({})) registry.detach({ pluginId: contributions.pluginId });
            return externalMcp.dispose({ context: required.context });
        } }),
    };

    /** Keep the validated declaration and its contained assets on the same revision for this read. */
    function readCredentialCards(input: Parameters<CredentialCardReader>[0], options?: Parameters<CredentialCardReader>[1]): ReturnType<CredentialCardReader> {
        return addonBoundary({ ...input, dependencies: required, operation: 'addons.credential-cards', run: async () => {
            assertScope(input);
            const plugin = await declarationPackage(input);
            const raw = await credentialManifest({ plugin, raw: plugin.raw });
            const manifest = parseCredentialCardManifest({ raw, pluginId: input.pluginId });
            if (!manifest.ok || !options?.withAssets) return manifest;
            return { ok: true, value: { ...manifest.value, readAsset: ({ path }: { path: string }) => addonBoundary({
                ...input, dependencies: required, operation: 'addons.credential-asset', run: async () => {
                    if (!Object.hasOwn(manifest.value.credentialAssets, path)) return addonFailure({ code: 'invalid_input' });
                    return { ok: true, value: await containedPackageFile({ packageRoot: plugin.packageRoot, path, maxBytes: maxCredentialAssetBytes }) };
                },
            }) } };
        } });
    }

    /** Discovery uses one catalog and activation snapshot. Dispatch still checks live activation. */
    function discoverAgentPlugins(input: { context: CallContext }, options?: { metadataOnly?: boolean }): AgentPluginDiscovery {
        const catalog = addonBoundary({ ...input, dependencies: required, operation: 'addons.agent-discovery', run: async () => {
            assertScope(input);
            const rows = await repo.list(input);
            return { ok: true, value: rows.filter(row => row.kind === 'agent-plugin') };
        } });
        let byId: ReadonlyMap<string, AddonSummary> | undefined;
        let activations: ReturnType<typeof lifecycle.readAgentPluginActivations> | undefined;
        return memoizePluginStates({ catalog, state: discoverState });
        async function discoverState({ pluginId }: { pluginId: string }): Promise<AgentPluginState | null> {
            const rows = checked({ result: await catalog });
            const row = (byId ??= new Map(rows.map(item => [item.id, item]))).get(pluginId);
            if (!row?.enabled) return null;
            const { plugins } = await (activations ??= lifecycle.readAgentPluginActivations({ workspaceRoot: world.root }));
            // The normalized snapshot drops malformed records. Only an explicit enabled entry qualifies.
            const record = Object.hasOwn(plugins, pluginId) ? plugins[pluginId] : undefined;
            if (!record?.enabled) return null;
            const lookup = { ...input, pluginId, catalog: row, bundled: record.origin === 'bundled' };
            return options?.metadataOnly ? readPluginDeclarations(lookup) : readListedPluginState(lookup);
        }
    }

    /** Presentation reads declarations without resolving executable URLs. */
    async function readPluginDeclarations(input: CatalogPackageLookup & { bundled: boolean }): Promise<AgentPluginState> {
        const plugin = await declarationPackage(input);
        const raw = await credentialManifest({ plugin, raw: plugin.raw });
        const { metadata } = await installedDeclarations({ plugin, raw });
        return { enabled: true, bundled: input.bundled, revision: plugin.archiveDigest, metadata };
    }

    async function readPluginState(input: PluginStateLookup): Promise<AgentPluginState> {
        return pluginState({ lookup: input, files: await readPackageState(input) });
    }

    /** For listing only: an installed revision's files are read once, until a package changes. The catalog
     * switch, the activation record and saved settings are read every time. Running a tool reads afresh. */
    async function readListedPluginState(input: PluginStateLookup): Promise<AgentPluginState> {
        const files = await packageStates.read({ key: JSON.stringify([input.catalog.id, input.catalog.revision]), build: () => readPackageState(input) });
        return pluginState({ lookup: input, files: structuredClone(files) });
    }

    /** What the installed files alone say about a plugin. */
    async function readPackageState(input: CatalogPackageLookup) {
        const plugin = await credentialPackage(input);
        const { manifest, metadata, capabilities } = await installedDeclarations({ plugin });
        const entryPath = 'io.github.ainsep.openmarketing/dist/index.mjs';
        const [entry, { effects, declared }] = await Promise.all([
            plugin.files.includes(entryPath) ? lifecycle.assertContainedOnDisk({ packageRoot: plugin.packageRoot, entryPath }) : undefined,
            agentEffects({ plugin, manifest }),
        ]);
        return { revision: plugin.archiveDigest, entryUrl: entry && pathToFileURL(entry).href, capabilities,
            metadata: metadata.hostedMcp === true ? { ...metadata, displayName: plugin.displayName ?? plugin.pluginId } : metadata,
            effects: addonToolEffectsSchema.parse([...new Set(effects)]),
            declaredEffects: declared.length ? addonToolEffectsSchema.parse([...new Set(declared)]) : [] };
    }

    async function pluginState(input: { lookup: PluginStateLookup; files: Awaited<ReturnType<typeof readPackageState>> }): Promise<AgentPluginState> {
        const { lookup, files } = input;
        const metadata = await withConversionSettings({ ...lookup, db: required.db, metadata: files.metadata });
        return { enabled: true, bundled: lookup.bundled, displayName: lookup.catalog.name, ...files, metadata };
    }

    /** Project origin and display metadata for the current catalog revision.
     * @complexity Bounded declaration reads for up to 100 rows, no package-tree walk.
     */
    function listWithOrigin(input: Parameters<typeof service.list>[0], options?: Parameters<typeof service.list>[1]): ReturnType<typeof service.list> {
        return addonBoundary({ ...input, dependencies: required, operation: 'addons.list-origin', run: async () => {
            const page = await service.list(input, options);
            if (!page.ok) return page;
            const activation = await lifecycle.readAgentPluginActivations({ workspaceRoot: world.root });
            const isBuiltIn = (row: AddonSummary): boolean => row.kind === 'agent-plugin' ? activation.plugins[row.id]?.origin === 'bundled' : row.kind === 'plugin' && builtInCharts.has(row.id);
            const items = await Promise.all(page.value.items.map(async ({ admitted: _legacyAdmission, ...row }) => {
                const summary = isBuiltIn(row) ? { ...row, builtIn: true } : row;
                if (row.kind !== 'agent-plugin') return summary;
                const display = await catalogDisplays.read({ key: JSON.stringify([row.id, row.revision]),
                    build: () => agentCatalogDisplay({ pluginId: row.id, catalog: row }) }).catch(error =>
                    observeFailureCause({ observer: required.observer, context: input.context, operation: 'addons.catalog.package', error }));
                const catalogFailure = await readCatalogFailure({ context: input.context, row, display: Boolean(display) });
                return { ...summary, hasCredentialCards: display?.hasCredentialCards ?? false,
                    ...(catalogFailure ? { catalogFailed: true as const, catalogFailure } : {}),
                    ...declaredExtras({ display }) };
            }));
            return { ok: true, value: { ...page.value, items } };
        } }, options);
    }

    async function readCatalogFailure({ context, row, display }: { context: CallContext; row: AddonSummary; display: boolean }): Promise<AddonSummary['catalogFailure']> {
        if (!row.enabled) return;
        if (!display) return 'package';
        if (catalogChecks.get(row.id)?.() === false) return 'tools';
        if (await required.federationCatalogFailed?.({ context, pluginId: row.id })) return 'connection';
    }

    async function seedCharts(): Promise<void> {
        const { context, effects, projectRoot, readChoices } = required;
        const chartIds = (await bundledSourceEntries({ effects, path: join(projectRoot, 'content', 'plugins') }))
            .filter(entry => entry.isDirectory()).map(entry => entry.name).sort();
        if (!chartIds.length) return;
        const installed = new Map((await repo.list({ context })).filter(row => row.kind === 'plugin').map(row => [row.id, row]));
        const disabledIds = chartIds.filter(id => installed.get(id)?.enabled === false);
        const ownerDisabled = await legacyDisabledAddons({ context, pluginIds: disabledIds, readChoices });
        for (const id of chartIds) {
            builtInCharts.add(id);
            const previous = installed.get(id);
            const preserveDisabled = previous?.enabled === false && (!ownerDisabled || ownerDisabled.has(id));
            await seedChartPlugin({ id, previous, enabled: !preserveDisabled });
        }
    }

    /** Publish the enabled default for Jini boot restore. A changed bundle or missing files replace the installed
     * copy; an installed version newer than the bundled one stays. */
    async function seedChartPlugin(input: { id: string; previous?: AddonSummary; enabled: boolean }): Promise<void> {
        const { context, effects } = required;
        const bundle = await readChartBundle({ effects, lifecycle, pluginDir: join(required.projectRoot, 'content', 'plugins', input.id), id: input.id });
        const previous = input.previous;
        if (!bundle || (previous && previous.version.localeCompare(bundle.version, 'en', { numeric: true }) > 0)) return;
        const { upload } = bundle;
        if (!previous) {
            const addon = checked({ result: await addons.install({ context, request: { kind: 'plugin', upload } }) });
            await repo.save({ context, addon: { ...addon, enabled: input.enabled } });
            return;
        }
        const decoded = checked({ result: await decodeAddonUpload({ archiveReader: effects.archiveReader, upload }) });
        const installedDir = sitePluginRoot({ installDir: join(root, 'plugins'), id: previous.id, version: previous.version });
        const installed = (await bundledSourceEntries({ effects, path: installedDir })).length > 0;
        if (installed && decoded.revision === previous.revision) {
            if (previous.enabled !== input.enabled) await repo.save({ context, addon: { ...previous, enabled: input.enabled } });
        } else {
            const addon = await packages.plugin.replaceBundled({ ...decoded, context, previous });
            await repo.save({ context, addon: { ...addon, enabled: input.enabled } });
        }
    }

    /** Resolve only retained catalog identities through the existing installer layouts.
     * Bundled and uploaded Agent Plugins share the current-revision resolver; disabled packages
     * remain inspectable. Jini's bounded reader checks realpath containment before traversal.
     */
    async function packageDirectory(input: Parameters<PackageDirectory>[0]) {
        assertScope(input);
        const row = (await repo.list({ context: input.context })).find(row => row.kind === input.query.kind && row.id === input.query.id);
        if (!row) throw new Error('Package unavailable');
        if (row.kind === 'agent-plugin') {
            const plugin = await credentialPackage({ pluginId: row.id, catalog: row });
            return { rootDir: plugin.packageRoot, containerDir: world.root };
        }
        if (row.kind === 'plugin') {
            const installDir = join(root, 'plugins');
            return { rootDir: sitePluginRoot({ installDir, id: row.id, version: row.version }), containerDir: installDir };
        }
        const skill = (await skillInstaller.listManagedSkills({ workspaceId: scopeId })).find(skill => skill.toolId === row.id);
        if (!skill) throw new Error('Package unavailable');
        const location = skillLayout.resolve({ workspaceId: scopeId });
        return { rootDir: join(location.workspaceRoot, skill.name), containerDir: location.workspaceRoot };
    }

    function assertScope(input: { context: CallContext }): void {
        if (scopeKey(input) !== scopeId) throw new Error('Add-on scope mismatch');
    }

    function credentialPackage(input: CatalogPackageLookup): Promise<InstalledAgentPlugin> {
        return resolveCatalogPackage({ ...input, index: indexRevision });
    }

    function declarationPackage(input: CatalogPackageLookup): Promise<DeclarationPackage> {
        return resolveCatalogPackage({ ...input, index: indexDeclarations });
    }

    /** Both readers resolve the exact retained revision. Ambiguous or missing bytes fail closed. */
    async function resolveCatalogPackage<T extends PackageIdentity>(input: CatalogPackageLookup & { index(required: { pluginId: string; archiveDigest: string }): Promise<T> }): Promise<T> {
        const row = input.catalog ?? await repo.readAgentPlugin({ context: required.context, pluginId: input.pluginId });
        if (!row || !isAgentPluginName({ value: row.id })) throw new Error('Credential package unavailable');
        const revisions = await Promise.allSettled(packageDigests({ row }).map(archiveDigest => input.index({ pluginId: row.id, archiveDigest })));
        const installed = revisions.flatMap(revision => revision.status === 'fulfilled' ? [revision.value] : []);
        const failures = revisions.filter(revision => revision.status === 'rejected');
        const fault = failures.find(({ reason }) => errorCodeOf({ error: reason }) !== 'ENOENT');
        const plugin = findCredentialPackage({ row, installed });
        const reported = fault ?? (installed.length === 0 ? failures[0] : undefined);
        if (reported) observeFailureCause({ observer: required.observer, context: required.context,
            operation: 'addons.catalog.package-revision', error: reported.reason }, { classOnly: true });
        if (!plugin) throw new Error('Credential package unavailable');
        return plugin;
    }

    async function containedRevision(input: { pluginId: string; archiveDigest: string }): Promise<string> {
        const packageRoot = join(world.pluginPackagesDir(input), input.archiveDigest);
        if (!(await required.effects.filesystem.lstat(packageRoot)).isDirectory()) throw new Error('Agent Plugin package unavailable');
        const safe = await lifecycle.assertContainedOnDisk({ packageRoot: world.root, entryPath: relative(world.root, packageRoot) });
        if (await required.effects.filesystem.realpath(safe) !== safe) throw new Error('Agent Plugin package link refused');
        return safe;
    }

    async function indexRevision(input: { pluginId: string; archiveDigest: string }): Promise<InstalledAgentPlugin> {
        const packageRoot = await containedRevision(input);
        return lifecycle.indexInstalledRoot({ packageRoot, archiveDigest: input.archiveDigest });
    }

    /** Validate the same installed manifest as Jini's index without traversing assets, runtime bundles or skills. */
    async function indexDeclarations(input: { pluginId: string; archiveDigest: string }): Promise<DeclarationPackage> {
        const packageRoot = await containedRevision(input);
        const raw = Buffer.from(await containedPackageFile({ packageRoot, path: 'plugin.json', maxBytes: 65536 })).toString('utf8');
        const manifest = parseAgentPluginManifest({ value: JSON.parse(raw) }, { identityNamespace: 'io.github.ainsep.openmarketing' });
        if (!manifest.ok || manifest.manifest.name !== input.pluginId) throw new Error('Installed manifest mismatch');
        const declared = await required.effects.filesystem.lstat(join(packageRoot, capabilityPath)).catch(error => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
            throw error;
        });
        if (declared && !declared.isFile()) throw new Error('Invalid capability declaration file');
        return { ...input, packageRoot, raw, files: declared ? [capabilityPath] : [] };
    }

    function packageDigests(input: { row: AddonSummary }): string[] {
        const revision = input.row.revision;
        const upload = createHash('sha256').update(Buffer.from(revision, 'hex')).digest('hex');
        return [...new Set([revision, upload])].filter(digest => digestSchema.safeParse(digest).success);
    }

    /** Match the raw bundled digest or Jini's digest of an uploaded catalog revision. */
    function findCredentialPackage<T extends PackageIdentity>(input: { row: AddonSummary; installed: readonly T[] }): T | undefined {
        const digests = packageDigests(input);
        const matches = input.installed.filter(plugin => plugin.pluginId === input.row.id && digests.includes(plugin.archiveDigest));
        return matches.length === 1 ? matches[0] : undefined;
    }

    async function credentialFile(input: { plugin: PackageFiles; path: string; maxBytes: number }): Promise<Uint8Array> {
        if (!input.plugin.files.includes(input.path)) throw new Error('Credential file unavailable');
        return containedPackageFile({ ...input, packageRoot: input.plugin.packageRoot });
    }

    /** Bounded, contained, no-follow read. Callers select either an indexed file or a declared path. */
    async function containedPackageFile(input: { packageRoot: string; path: string; maxBytes: number }): Promise<Uint8Array> {
        const path = await lifecycle.assertContainedOnDisk({ packageRoot: input.packageRoot, entryPath: input.path });
        if (await required.effects.filesystem.realpath(path) !== join(input.packageRoot, input.path)) throw new Error('Credential file link refused');
        return required.effects.skillFilesystem.readFile({ path, maxBytes: input.maxBytes });
    }

    async function hostOverlay(input: { pluginId: string }) {
        try {
            const bytes = await required.effects.skillFilesystem.readFile({ path: join(required.projectRoot, 'content/agent-plugin-overlays', input.pluginId + '.json'), maxBytes: 16384 });
            return hostOverlaySchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8')));
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
            if (!required.oauthOverlay?.has(input.pluginId)) return null;
            const path = join(required.projectRoot, 'content/agent-plugins', input.pluginId, 'host-overlay.json');
            const bytes = await required.effects.skillFilesystem.readFile({ path, maxBytes: 16384 });
            return hostOverlaySchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8')));
        }
    }
    async function credentialManifest(input: { plugin: PackageFiles; raw?: string }): Promise<string> {
        const raw = input.raw ?? Buffer.from(await credentialFile({ plugin: input.plugin, path: 'plugin.json', maxBytes: 65536 })).toString('utf8');
        const overlay = await hostOverlay({ pluginId: input.plugin.pluginId });
        return overlay ? JSON.stringify(projectHostManifest({ manifest: JSON.parse(raw), overlay })) : raw;
    }

    /** Page files are asked for together, so reads of one plugin that arrive while its check is running share it
     * (pageChecks). Jini reads only the named plugin, and of a bundled one only the copy this build shipped.
     * findTrustedPage decides what is kept afterwards. */
    async function verifyPage(input: { pluginId: string }) {
        const { pluginId } = input;
        const check = pageChecks.get(pluginId) ?? lifecycle.findTrustedPluginPackages({ workspaceId: scopeId, pluginId, filename: 'plugin.json',
            contribution: 'Plugin pages', requireActive: true }).finally(() => pageChecks.delete(pluginId));
        pageChecks.set(pluginId, check);
        const verdicts = await check;
        return verdicts.flatMap(verdict => 'trusted' in verdict && verdict.trusted.pluginId === input.pluginId ? [verdict.trusted] : [])[0];
    }

    function dropPackageReads(): void {
        catalogDisplays.clear();
        packageStates.clear();
        pageVerdicts.clear();
        pageChecks.clear();
        packageGeneration += 1;
    }

    /** The verdict a host page reads its fragment and assets through, and that decides whether its tools are
     * listed: the bundled package must be switched on in the catalog, active in Jini's activation record, and
     * still carry the digest this build shipped. Anything else (disabled, uploaded over) returns undefined.
     * The lookup reads the package from disk and a page asks once per file and command, so a trusted
     * verdict is kept per catalog revision until a package changes. The catalog switch and the activation
     * record are still read each time, and refusals are not kept.
     * @complexity Two reads when kept; otherwise one check of that plugin's package. */
    async function findTrustedPage(input: { context: CallContext; pluginId: string }): Promise<object | undefined> {
        assertScope(input);
        const row = await repo.readAgentPlugin(input);
        if (!row?.enabled) return undefined;
        const key = JSON.stringify([row.id, row.revision]);
        const kept = pageVerdicts.get(key);
        if (kept) {
            const activation = await lifecycle.resolveAgentPluginActivation({ workspaceRoot: world.root, pluginId: input.pluginId });
            return activation.verdict === 'active' ? kept : undefined;
        }
        const generation = packageGeneration;
        const found = await verifyPage(input);
        if (found && generation === packageGeneration) pageVerdicts.set(key, found);
        return found;
    }

    /** Catalog visibility uses the same validated manifest as the connection panel. */
    async function agentCatalogDisplay(input: CatalogPackageLookup) {
        const plugin = await declarationPackage(input);
        const raw = await credentialManifest({ plugin, raw: plugin.raw });
        const cards = parseCredentialCardManifest({ raw, pluginId: plugin.pluginId });
        const declarations = await installedDeclarations({ plugin, raw });
        const capabilities = declarations.capabilities.map(entry => typeof entry === 'string' ? entry : entry.capabilityId);
        const hosted = z.object({ capabilities: capabilityEntries }).safeParse(declarations.metadata);
        for (const entry of hosted.data?.capabilities ?? []) capabilities.push(typeof entry === 'string' ? entry : entry.capabilityId);
        const accountKinds: NonNullable<AddonSummary['accountKinds']> = [];
        if (capabilities.some(id => id?.startsWith('campaign.'))) accountKinds.push('ad');
        if (capabilities.some(id => id?.startsWith('organic.') || id?.startsWith('social.'))) accountKinds.push('social');
        const skillDescriptions = await readSkillDescriptions({ plugin, names: input.catalog?.skills ?? [] });
        const offer = offerSchema.safeParse(declarations.metadata);
        const provides = offer.success && (offer.data.providerPlugin !== undefined || offer.data.provides.includes('model')) ? offer.data.provides : undefined;
        return { hasCredentialCards: cards.ok && cards.value.credentialCards.length > 0, accountKinds, skillDescriptions,
            ...(provides ? { provides } : {}) };
    }

    /** Each skill's description from its own file, for display. A skill whose file gives none is left out. */
    async function readSkillDescriptions(input: { plugin: PackageFiles; names: readonly string[] }): Promise<Record<string, string>> {
        const rows = await Promise.all(input.names.map(async name => {
            try {
                const bytes = await containedPackageFile({ packageRoot: input.plugin.packageRoot, path: 'skills/' + name + '/SKILL.md', maxBytes: 65536 });
                const metadata = validateSkillMarkdown({ markdown: Buffer.from(bytes).toString('utf8'), yamlReader: required.yamlReader });
                return [[name, metadata.description.slice(0, 4096)] as const];
            } catch (error) {
                observeFailureCause({ observer: required.observer, context: required.context, operation: 'addons.catalog.skill-description', error });
                return [];
            }
        }));
        return Object.fromEntries(rows.flat());
    }

    /** Optional OM metadata describes typed contributions. Plain MCP plugins need neither declaration. */
    async function installedDeclarations(input: { plugin: PackageFiles; raw?: string }) {
        const manifest = z.record(z.string(), z.unknown()).parse(JSON.parse(input.raw ?? await credentialManifest(input)));
        const extensions = z.object({ extensions: z.record(z.string(), z.unknown()).default({}) }).parse(manifest).extensions;
        const metadata = z.record(z.string(), z.unknown()).catch({}).parse(extensions['io.github.ainsep.openmarketing']);
        const capabilities = input.plugin.files.includes(capabilityPath)
            ? await readCapabilityEntries({ plugin: input.plugin }).catch(error => {
                // An invalid declaration declares nothing. A failed disk read is not an answer and must not be kept.
                if ((error as NodeJS.ErrnoException).code) throw error;
                return [];
            }) : [];
        return { manifest, metadata, capabilities };
    }

    async function readCapabilityEntries({ plugin }: { plugin: PackageFiles }) {
        const bytes = await credentialFile({ plugin, path: capabilityPath, maxBytes: 65536 });
        return z.object({ capabilities: capabilityEntries }).parse(JSON.parse(Buffer.from(bytes).toString('utf8'))).capabilities;
    }

    /** Hosted integrations use their configured HTTP transport instead of the credential proxy. */
    async function hostAgentRoster(input: Parameters<typeof parseAgentPluginRoster>[0]): Promise<ExternalMcpConnection[]> {
        const connections = parseAgentPluginRoster(input);
        const overlay = await hostOverlay({ pluginId: input.pluginId });
        return overlay?.hostedMcp ? connections.filter(connection => connection.server.type !== 'stdio') : connections;
    }

    /** A matching bundled stdio entry runs from its npm package so its workers can resolve peers. */
    function bundledStdio({ plugin, entry }: { plugin: InstalledAgentPlugin; entry: string }): string | undefined {
        const bundled = bundledDefaults.get(plugin.pluginId);
        const runtime = bundled?.registryStdio;
        if (!runtime || bundled?.archiveDigest !== plugin.archiveDigest || runtime.entry !== entry) return undefined;
        return join(runtime.sourceDir, runtime.entry);
    }

    /** Resolve Jini's package-root token for registry and uploaded packages. */
    async function bindInstalledStdio({ plugin, connection }: { plugin: InstalledAgentPlugin; connection: ExternalMcpConnection }): Promise<ExternalMcpConnection> {
        const server = connection.server;
        if (server.type !== 'stdio') return connection;
        const resolve = async ({ value }: { value: string }): Promise<string> => {
            const prefix = value.startsWith('./') ? './' : '${PLUGIN_ROOT}/';
            if (!value.startsWith(prefix)) return value;
            const entry = value.slice(prefix.length);
            return plugin.files.includes(entry)
                ? bundledStdio({ plugin, entry }) ?? lifecycle.assertContainedOnDisk({ packageRoot: plugin.packageRoot, entryPath: entry })
                : value;
        };
        const command = await resolve({ value: server.command });
        const args = server.args && await Promise.all(server.args.map(value => resolve({ value })));
        // Detached bundled launchers need the host's public runtime URL to resolve the SDK.
        const bundled = bundledDefaults.get(plugin.pluginId)?.archiveDigest === plugin.archiveDigest;
        const engine: Record<string, string> = bundledDefaults.get(plugin.pluginId)?.registryStdio?.registryPackage === '@jini-ai/agent-plugins/spreadsheets'
            && required.spreadsheetSqlEngine === 'duckdb' ? { SPREADSHEET_SQL_ENGINE: 'duckdb' } : {};
        const runtime = bundled ? { env: { JINI_PLUGIN_MCP_MODULE: import.meta.resolve('@jini-ai/mcp'), ...server.env, ...engine } } : {};
        return { ...connection, server: { ...server, command, args, ...runtime } };
    }

    async function installedRoster(input: { plugin: InstalledAgentPlugin }): Promise<ExternalMcpConnection[]> {
        const { plugin } = input;
        const manifest = await credentialFile({ plugin, path: 'plugin.json', maxBytes: 65536 });
        const configuration = plugin.files.includes('mcp.json')
            ? await credentialFile({ plugin, path: 'mcp.json', maxBytes: 65536 }) : undefined;
        const connections = await hostAgentRoster({ pluginId: plugin.pluginId, revision: plugin.archiveDigest,
            pluginManifest: JSON.parse(Buffer.from(manifest).toString('utf8')), configuration });
        return Promise.all(connections.map(connection => bindInstalledStdio({ plugin, connection })));
    }

    /** One SQL commit for the catalog revision and its complete disabled roster. */
    async function publishAgent(input: { context: CallContext; addon: AddonSummary; connections: readonly ExternalMcpConnection[] }): Promise<void> {
        await required.unit.transaction({ work: async ({ session }) => {
            await createExternalMcpStore({ ...required, db: session }).replacePlugin({ ...input, pluginId: input.addon.id });
            await createSqlAddonRepository({ db: session }).save(input);
        } });
    }

    async function publishAgentAndSyncOAuth(input: Parameters<typeof publishAgent>[0]): Promise<void> {
        await publishAgent(input);
        await required.syncOAuthProvider?.({ context: input.context, pluginId: input.addon.id });
    }

    async function commitFreshAgent(input: { args: Parameters<AgentPluginLifecycle['installAgentPlugin']>[0];
        publication: Parameters<typeof publishAgent>[0] }): Promise<void> {
        const pluginId = input.publication.addon.id;
        const archiveDigest = input.args.expectedSha256;
        const packagesDir = world.pluginPackagesDir({ pluginId });
        let canCompensate = false;
        try {
            await lifecycle.installAgentPlugin(input.args, { pruneSupersededRevisions: false, publishGuard: async ({ publish }) => {
                if (await hasAgentPackageDigest({ effects: required.effects, lifecycle, workspaceRoot: world.root, packagesDir }))
                    throw addonFailure({ code: 'conflict', message: 'An uncataloged Agent Plugin revision requires repair.' }).error;
                checked({ result: await externalMcp.setPluginEnabled({ context: input.publication.context, pluginId, enabled: false }) });
                canCompensate = true;
                const installed = await publish();
                await lifecycle.setAgentPluginActivation({ workspaceRoot: world.root, pluginId, enabled: false,
                    actor: actorId({ context: input.publication.context }) });
                await publishAgentAndSyncOAuth(input.publication);
                canCompensate = false;
                return installed;
            } });
        } catch (error) {
            const cataloged = canCompensate && (await repo.list({ context: input.publication.context }))
                .some(row => row.kind === 'agent-plugin' && row.id === pluginId);
            if (canCompensate && !cataloged && await lifecycle.isInstalledDigestPresent({ packagesDir, archiveDigest })) {
                await lifecycle.uninstallAgentPlugin({ layout, workspaceId: scopeId, pluginId }, {
                    confirmedPreview: { pluginId, archiveDigests: [archiveDigest], versions: [] },
                });
            }
            refuseAgentInstall({ error });
        }
    }

    async function commitAgentUpdate(input: { args: Parameters<AgentPluginLifecycle['installAgentPlugin']>[0]; current: InstalledAgentPlugin;
        previous: AddonSummary; publication: Parameters<typeof publishAgent>[0] }): Promise<void> {
        const { args, current, previous, publication } = input;
        const { context } = publication;
        const connections = checked({ result: await externalMcp.list({ context, pluginId: previous.id }) });
        let published = false;
        publishUpdate = async ({ installed }) => {
            if (installed.pluginId !== previous.id) throw new Error('Agent Plugin identity changed');
            if (installed.archiveDigest === args.expectedSha256) {
                await publishAgentAndSyncOAuth(publication);
                published = true;
            } else if (installed.archiveDigest === current.archiveDigest && published) {
                await publishAgentAndSyncOAuth({ context, addon: { ...previous, enabled: false }, connections });
                published = false;
            }
        };
        try {
            await lifecycle.updateAgentPlugin({ ...args, pluginId: current.pluginId,
                expectedOldDigest: current.archiveDigest, actor: actorId({ context }), snapshotSettings: async () => ({}) });
        } catch (error) {
            // Jini restores bytes first. Never reopen the catalog or sessions against a mismatched revision.
            const installed = await lifecycle.listInstalledPlugins({ workspaceRoot: world.root });
            const matching = installed.filter(plugin => plugin.pluginId === previous.id);
            const catalog = (await repo.list({ context })).find(row => row.kind === 'agent-plugin' && row.id === previous.id);
            const expectedRevision = published ? publication.addon.revision : previous.revision;
            if (catalog?.revision !== expectedRevision || matching.length !== 1 || matching[0].archiveDigest !== current.archiveDigest)
                refuseAgentInstall({ error });
            if (published) await publishAgentAndSyncOAuth({ context, addon: { ...previous, enabled: false }, connections });
            const activations = await lifecycle.readAgentPluginActivations({ workspaceRoot: world.root });
            await restoreAgent({ addon: previous, plugin: matching[0], installed, activations, deferSessions: false });
            refuseAgentInstall({ error });
        } finally { publishUpdate = undefined; }
    }

    function agentAdapter(): AddonPackageAdapter {
        return {
            async prepare(input): Promise<PreparedAddon> {
                const bytes = input.files.get('plugin.json')!;
                if (bytes.byteLength > 65536) throw addonFailure({ code: 'invalid_input', message: 'Keep plugin.json within 64 KiB.' }).error;
                const raw = Buffer.from(bytes).toString('utf8');
                let manifest: unknown;
                try { manifest = JSON.parse(raw); }
                catch { throw addonFailure({ code: 'invalid_input', message: 'Use valid JSON in plugin.json.' }).error; }
                const fields = z.object({
                    name: z.custom<string>(value => typeof value === 'string' && isAgentPluginName({ value }), 'Provide a valid name in plugin.json.'),
                    version: z.custom<string>(value => typeof value === 'string' && Boolean(value.trim()) && idSchema.safeParse(value).success,
                        'Use a nonempty string for plugin.json version.').optional(),
                }, { error: 'Use an object in plugin.json.' }).safeParse(manifest);
                if (!fields.success) throw addonFailure({ code: 'invalid_input', message: fields.error.issues[0].message }).error;
                assertCredentialInstallAssets({ raw, pluginId: fields.data.name, files: input.files });
                const archive = Buffer.from(input.revision, 'hex');
                const args = { archive, expectedSha256: createHash('sha256').update(archive).digest('hex'), archiveReader: addonAgentArchiveReader(input), layout, workspaceId: scopeId };
                const connections = await hostAgentRoster({ pluginId: fields.data.name, revision: args.expectedSha256,
                    configuration: input.files.get('mcp.json'), pluginManifest: manifest });
                // Preview owns Jini's full format/identity validation, including bounded staging cleanup.
                const preview = await lifecycle.installAgentPlugin(args, { previewOnly: true }).catch(error => refuseAgentInstall({ error }));
                if (await lifecycle.isAgentPluginRecordedAsBundled({ workspaceRoot: world.root, pluginId: preview.pluginId }))
                    throw addonFailure({ code: 'conflict', message: 'Bundled plugins are managed by the host.' }).error;
                const previous = (await repo.list(input)).find(row => row.kind === 'agent-plugin' && row.id === preview.pluginId);
                if (previous && fields.data.version === undefined)
                    throw addonFailure({ code: 'conflict', message: 'Set an explicit version in plugin.json to update this plugin.' }).error;
                const current = previous ? await credentialPackage({ pluginId: previous.id, catalog: previous }) : undefined;
                if (current && planAgentPluginUpdate({ installed: current, candidate: preview }).action === 'downgrade-refused')
                    throw addonFailure(agentDowngrade).error;
                const summary = agentSummary({ plugin: preview, enabled: false, revision: input.revision });
                return { summary, async commit({ previous }) {
                    const publication = { context: input.context, addon: summary, connections };
                    if (current && previous) await commitAgentUpdate({ args, current, previous, publication });
                    else await commitFreshAgent({ args, publication });
                    return 'catalog-published';
                } };
            },
            async setEnabled(input) {
                const pluginId = input.addon.id;
                await deferred.claim({ pluginId });
                if (!input.enabled) checked({ result: await externalMcp.setPluginEnabled({ context: input.context, pluginId, enabled: false }) });
                const connections = input.enabled ? await installedRoster({ plugin: await credentialPackage({ pluginId, catalog: input.addon }) }) : [];
                if (input.enabled) await publishAgent({ ...input, addon: { ...input.addon, enabled: false }, connections });
                await lifecycle.setAgentPluginEnabled({ workspaceId: scopeId, pluginId: input.addon.id, enabled: input.enabled,
                    actor: addonOperatorPrefix + actorId({ context: input.context }) });
                if (input.enabled) {
                    checked({ result: await externalMcp.setPluginEnabled({ context: input.context, pluginId, enabled: true }) });
                }
            },
            async remove(input) {
                await deferred.claim({ pluginId: input.addon.id });
                await lifecycle.uninstallAgentPlugin({ layout, workspaceId: scopeId, pluginId: input.addon.id });
                checked({ result: await externalMcp.removePlugin({ context: input.context, pluginId: input.addon.id }) });
            },
            async describe(input) {
                const activation = await lifecycle.resolveAgentPluginActivation({ workspaceRoot: world.root, pluginId: input.addon.id });
                if (activation.verdict !== 'active') throw new Error('Agent plugin inactive');
                const plugin = await credentialPackage({ pluginId: input.addon.id, catalog: input.addon });
                const manifest = JSON.parse(await lifecycle.readTrustedPluginFile({ plugin, filename: 'plugin.json' }));
                const { effects } = await agentEffects({ plugin, manifest });
                const skills = plugin.skills.map(skill => ({ name: skill.name, description: 'Load instructions for ' + skill.name }));
                if (!input.skill) {
                    const discovery = agentDiscovery({ manifest });
                    return { effects, skills, ...(discovery && { discovery }) };
                }
                const skill = plugin.skills.find(row => row.name === input.skill);
                if (!skill) throw new Error('Skill missing');
                if (input.file) return agentReference({ plugin, skillPath: skill.skillPath, file: input.file, effects });
                const guidance = (await hostOverlay({ pluginId: plugin.pluginId }))?.guidance;
                return { effects, instructions: (guidance ? guidance + '\n\n' : '') + await lifecycle.readInstalledSkillMarkdown({ packageRoot: plugin.packageRoot, skillPath: skill.skillPath }), skills };
            },
        };
    }

    /** References stay within the active installed skill. Jini owns containment and bounded reads. */
    async function agentReference({ plugin, skillPath, file, effects }: {
        plugin: InstalledAgentPlugin; skillPath: string; file: string; effects: unknown[];
    }): Promise<AddonDescription> {
        const reference = await lifecycle.readInstalledSkillFile({ packageRoot: plugin.packageRoot, skillPath }, { file });
        const readable = reference.files.filter(path => guidanceFile.test(path));
        if (!readable.includes(file) && readable.length) return { effects, missingFile: { readable } };
        if (!reference.text || !readable.includes(file)) throw addonFailure({ code: 'unavailable', message: 'Skill reference unavailable' }).error;
        return { effects, instructions: reference.text };
    }

    /** Manifest capabilities can point at effects in separate JSON files; retain financial effects.
     * Reads only retained JSON metadata, never backend JS or full skill instructions.
     */
    async function agentEffects(input: { plugin: InstalledAgentPlugin; manifest: unknown }): Promise<{ effects: unknown[]; declared: unknown[] }> {
        const declared: unknown[] = [];
        const read = ({ value }: { value: unknown }) => {
            const listed = listedEffects({ value });
            declared.push(...listed);
            // A declaration file that names no effect still counts as a plain write.
            return listed.length ? listed : ['write'];
        };
        const effects = read({ value: input.manifest });
        const metadata = input.plugin.files.filter(path => path.endsWith('/capabilities.json') || /\/bindings\/[^/]+\.json$/.test(path));
        for (const filename of metadata.slice(0, 100)) {
            try {
                effects.push(...read({ value: JSON.parse(await lifecycle.readTrustedPluginFile({ plugin: input.plugin, filename })) }));
            } catch (error) {
                observeFailureCause({ observer: required.observer, context: required.context, operation: 'addons.catalog.effect-metadata', error }, { classOnly: true });
            }
        }
        return { effects, declared };
    }

    function skillAdapter(): AddonPackageAdapter {
        return {
            async prepare(input) {
                const files = [...input.files].map(([path, bytes]) => ({ path, contentBase64: Buffer.from(bytes).toString('base64') }));
                const prepared = await skillInstaller.prepareSkillInstall({ workspaceId: scopeId, files }).catch(error => {
                    const message = error instanceof SkillInputError ? skillFieldDiagnostics.get(error.message) : undefined;
                    throw message ? addonFailure({ code: 'invalid_input', message }).error : error;
                });
                if ((await skillInstaller.listManagedSkills({ workspaceId: scopeId })).some(row => row.toolId === prepared.toolId))
                    throw addonFailure({ code: 'conflict', message: 'Uninstall the existing skill before uploading revised bytes.' }).error;
                return { summary: { id: prepared.toolId, kind: 'skill', name: prepared.name, description: prepared.description,
                    version: '1', enabled: false, revision: input.revision }, async commit() {
                    await skillInstaller.commitSkillInstall({ workspaceId: scopeId, prepared });
                    // Jini's standalone installer defaults on; OM catalog is closed until this disable completes.
                    await skillInstaller.setSkillEnabled({ workspaceId: scopeId, toolId: prepared.toolId, enabled: false });
                } };
            },
            async setEnabled(input) { await skillInstaller.setSkillEnabled({ workspaceId: scopeId, toolId: input.addon.id, enabled: input.enabled }); },
            async remove(input) { await skillInstaller.uninstallSkill({ workspaceId: scopeId, toolId: input.addon.id }); },
            async describe(input): Promise<AddonDescription> {
                if (!input.skill) return { effects: ['write'] };
                const skill = (await skillInstaller.listManagedSkills({ workspaceId: scopeId })).find(row => row.toolId === input.addon.id);
                if (!skill?.enabled) throw new Error('Skill disabled');
                const location = skillLayout.resolve({ workspaceId: scopeId });
                const bytes = await required.effects.skillFilesystem.readFile({ path: join(location.workspaceRoot, skill.name, 'SKILL.md'), maxBytes: 65536 });
                return { effects: ['write'], instructions: Buffer.from(bytes).toString('utf8') };
            },
        };
    }

    async function restoreOtherAddons(): Promise<void> {
        for (const addon of await repo.list({ context: required.context })) {
            if (addon.kind !== 'agent-plugin') await restore({ addon });
        }
    }

    async function restoreAgentPlugins(input: { bundled: ReadonlyMap<string, BundledDefault>; deferSessions: boolean }): Promise<void> {
        const { context, effects } = required;
        const workspace = { workspaceRoot: world.root };
        const installed = await timeStep({ name: 'add-ons: installed package read', run: async () => lifecycle.listInstalledPlugins(workspace,
            { bundled: await lifecycle.readBundledAgentPluginDigests(workspace) }) },
            { counts: ({ result }) => ({ 'om.addons.revisions': result.length }) });
        const activation = await lifecycle.readAgentPluginActivations({ workspaceRoot: world.root });
        const rows = (await repo.list({ context })).filter(row => row.kind === 'agent-plugin');
        const catalog = new Map(rows.map(row => [row.id, row]));
        const legacy = [...input.bundled].flatMap(([pluginId, bundled]) => {
            const record = activation.plugins[pluginId];
            return bundled.enabled && record?.enabled === false && !record.updatedBy.startsWith(addonOperatorPrefix)
                && !record.updatedBy.startsWith('system:') ? [pluginId] : [];
        });
        const legacyDisabled = await legacyDisabledAddons({ context, pluginIds: legacy, readChoices: required.readChoices }) ?? new Set<string>();
        for (const plugin of installed) await restoreBundledSummary({ plugin, bundled: input.bundled.get(plugin.pluginId),
            record: activation.plugins[plugin.pluginId], catalog, legacyDisabled });
        // Uploaded ids are the owner's own names, so only bundled ids label a step.
        for (const addon of catalog.values()) await timeStep({ name: 'add-on restore: ' + (input.bundled.has(addon.id) ? addon.id : 'uploaded'),
            run: async () => {
                const candidates = await restoreCandidates({ row: addon, installed });
                await restoreAgent({ addon, plugin: findCredentialPackage({ row: addon, installed: candidates }), installed: candidates,
                    activations: activation, deferSessions: input.deferSessions });
            } });
        const directories = await bundledSourceEntries({ effects, path: world.root });
        const unlisted = directories.filter(entry => entry.isDirectory() && isAgentPluginName({ value: entry.name }) && !catalog.has(entry.name));
        for (const { name: pluginId } of unlisted) {
            const packagesDir = join(world.root, pluginId, 'package', 'sha256');
            if (!await hasAgentPackageDigest({ effects, lifecycle, workspaceRoot: world.root, packagesDir })) continue;
            checked({ result: await externalMcp.setPluginEnabled({ context, pluginId, enabled: false }) });
            reportAgentRestore({ outcome: 'uncataloged_package' });
        }
    }

    /** The boot listing holds only the copy this build shipped of each bundled plugin. A catalog row that records
     * another revision of one reads every revision of that plugin, so it is restored rather than switched off. */
    async function restoreCandidates(input: { row: AddonSummary; installed: readonly InstalledAgentPlugin[] }): Promise<readonly InstalledAgentPlugin[]> {
        if (findCredentialPackage(input)) return input.installed;
        const revisions = await lifecycle.listInstalledPlugins({ workspaceRoot: world.root }, { pluginId: input.row.id });
        return [...input.installed.filter(plugin => plugin.pluginId !== input.row.id), ...revisions];
    }

    /** Advance only the digest shipped by this host and retain documented owner disables. */
    async function restoreBundledSummary(input: { plugin: InstalledAgentPlugin; bundled: BundledDefault | undefined;
        record: AgentPluginActivations['plugins'][string] | undefined;
        catalog: Map<string, AddonSummary>; legacyDisabled: ReadonlySet<string> }): Promise<void> {
        const { plugin, bundled, record, catalog } = input;
        if (record?.origin !== 'bundled' || bundled?.archiveDigest !== plugin.archiveDigest) return;
        const pluginId = plugin.pluginId;
        const previous = catalog.get(pluginId);
        const recoveredDisable = !record.enabled && input.legacyDisabled.has(pluginId);
        if (recoveredDisable) await lifecycle.setAgentPluginActivation({ workspaceRoot: world.root, pluginId, enabled: false,
            actor: addonOperatorPrefix + 'legacy' });
        const operatorDisabled = !record.enabled && (record.updatedBy.startsWith(addonOperatorPrefix) || recoveredDisable);
        const enabled = bundled.enabled ? !operatorDisabled : previous?.enabled ?? record.enabled;
        catalog.set(pluginId, agentSummary({ plugin, enabled, revision: plugin.archiveDigest }));
    }

    /** Isolate a package declaration or session failure. SQL and workspace activation errors propagate. */
    async function restoreAgent(input: { addon: AddonSummary; plugin: InstalledAgentPlugin | undefined; installed: readonly InstalledAgentPlugin[];
        activations: AgentPluginActivations; deferSessions: boolean }): Promise<void> {
        const { addon, plugin } = input;
        const { context } = required;
        const activation = await lifecycle.resolveAgentPluginActivation({ workspaceRoot: world.root, pluginId: addon.id });
        const connections = plugin && await installedRoster({ plugin }).catch(error =>
            observeFailureCause({ observer: required.observer, context, operation: 'addons.restore.tool-roster', error }));
        if (!connections || activation.verdict === 'undetermined') {
            await quarantineAgent({ addon });
            return;
        }
        checked({ result: await externalMcp.setPluginEnabled({ context, pluginId: addon.id, enabled: false }) });
        await publishAgent({ context, addon, connections });
        try {
            if (needsActivationWrite({ addon, active: activation.verdict === 'active', installed: input.installed, activations: input.activations }))
                await lifecycle.setAgentPluginEnabled({ workspaceId: scopeId, pluginId: addon.id, enabled: addon.enabled, actor: 'system:restore' });
        } catch (error) {
            if (!(error instanceof AgentPluginHostIncompatibleError)) throw error;
            await quarantineAgent({ addon });
            return;
        }
        if (!addon.enabled) return;
        if (!input.deferSessions) return connectAgent({ addon });
        deferred.add({ pluginId: addon.id, connect: async () => {
            await connectAgent({ addon });
            required.changed?.({ context, pluginId: addon.id });
        } });
    }

    async function connectAgent(input: { addon: AddonSummary }): Promise<void> {
        const enabled = await externalMcp.setPluginEnabled({ context: required.context, pluginId: input.addon.id, enabled: true });
        if (!enabled.ok && enabled.error.message === mcpSessionUnavailable) await quarantineAgent(input);
        else checked({ result: enabled });
    }

    /** Jini's switch re-indexes every installed package, so boot uses it only when something differs: the
     * record disagrees with the catalog, or an enabled plugin no longer fits this host. The package list is
     * the one read for this start; the host check does not depend on other plugins' records. */
    function needsActivationWrite(input: { addon: AddonSummary; active: boolean; installed: readonly InstalledAgentPlugin[];
        activations: AgentPluginActivations }): boolean {
        const { addon, activations } = input;
        if (addon.enabled !== input.active) return true;
        if (!addon.enabled) return false;
        const installed = [...input.installed];
        const revisions = installed.filter(plugin => plugin.pluginId === addon.id);
        return !revisions.length || revisions.some(plugin => !describeAgentPluginCompatibility({ plugin, installed, activations }).hostOk);
    }

    async function quarantineAgent(input: { addon: AddonSummary }): Promise<void> {
        const { context } = required;
        const { addon } = input;
        try { await repo.save({ context, addon: { ...addon, enabled: false } }); }
        finally { checked({ result: await externalMcp.setPluginEnabled({ context, pluginId: addon.id, enabled: false }) }); }
        const workspaceRoot = world.root;
        await lifecycle.assertAgentPluginActivationsWritable({ workspaceRoot });
        const activation = await lifecycle.resolveAgentPluginActivation({ workspaceRoot, pluginId: addon.id });
        if (activation.verdict === 'active')
            await lifecycle.setAgentPluginActivation({ workspaceRoot, pluginId: addon.id, enabled: false, actor: 'system:restore' });
        reportAgentRestore({ outcome: 'package_disabled' });
    }

    function reportAgentRestore(input: { outcome: 'uncataloged_package' | 'package_disabled' }): void {
        reportRestore({ operation: 'addons.agent-plugin.restore', outcome: input.outcome });
    }

    function reportRestore(input: { operation: 'addons.agent-plugin.restore' | 'addons.restore'; outcome: 'uncataloged_package' | 'package_disabled' | 'connect_failed' }): void {
        const { correlationId, traceId, runId } = required.context;
        try { required.observer.observe({ operation: input.operation, outcome: input.outcome, correlationId, traceId, runId }); }
        catch { /* Observation cannot change boot admission. */ }
    }

    /** Boot restores enabled runtimes; a failed restore disables only that package, reports it and lets
     * the rest of the catalog restore. Catalog and disable errors still propagate. */
    async function restore(input: { addon: AddonSummary }): Promise<void> {
        try { await packages[input.addon.kind].setEnabled({ context: required.context, ...input, enabled: input.addon.enabled }); }
        catch { /* Keep the add-on disabled if its previous state cannot be restored. */
            await repo.save({ context: required.context, addon: { ...input.addon, enabled: false } });
            await packages[input.addon.kind].setEnabled({ context: required.context, addon: input.addon, enabled: false });
            reportRestore({ operation: 'addons.restore', outcome: 'package_disabled' });
        }
    }
}

type AgentPluginLifecycle = ReturnType<typeof createAgentPluginLifecycle>;
type AgentPluginActivations = Awaited<ReturnType<AgentPluginLifecycle['readAgentPluginActivations']>>;
const agentDowngrade = { code: 'conflict', message: 'Choose a newer plugin version. Downgrades are refused.' } as const;
const capabilityPath = 'io.github.ainsep.openmarketing/capabilities.json';
const capabilityEntries = z.array(z.union([idSchema, capabilityEnvelopeSchema.partial({ pluginDigest: true })]));
const skillFieldDiagnostics = new Map([
    ['SKILL.md must have valid YAML frontmatter.', 'Use valid YAML frontmatter in SKILL.md.'],
    ['SKILL.md must have YAML frontmatter with a name and description.', 'Provide a name and a nonempty description in SKILL.md frontmatter.'],
    ['Skill name must use lowercase letters, digits and single hyphens (1–64 characters).', 'Use 1–64 lowercase letters, digits, or single hyphens in the SKILL.md name.'],
    ['Skill description exceeds 1024 characters.', 'Keep the SKILL.md description within 1024 characters.'],
]);

/** Upload validation preserves all declared package assets while checking PNG signatures. */
function assertCredentialInstallAssets(required: { raw: string; pluginId: string; files: ReadonlyMap<string, Uint8Array> }): void {
    const cards = parseCredentialCardManifest(required);
    if (!cards.ok || Object.entries(cards.value.credentialAssets).some(([path, digest]) => {
        const bytes = required.files.get(path);
        if (!bytes) return true;
        if (path.endsWith('.png')) return !credentialIcon({ path, digest, bytes }).ok;
        return !credentialAssetMatches({ digest, bytes });
    })) throw addonFailure({ code: 'invalid_input', message: 'Check plugin.json credentialCards and credentialAssets. Include every declared asset with matching bytes and type.' }).error;
}

/** Jini errors may include manifest values or local paths. Forward only fixed OM diagnostics. */
function refuseAgentInstall(required: { error: unknown }): never {
    if (required.error instanceof AgentPluginInstallError) {
        if (required.error.code === 'MANIFEST_INVALID' || required.error.code === 'MANIFEST_MISSING')
            throw addonFailure({ code: 'invalid_input', message: 'Use a supported $schema and valid fields in the Agent Plugin manifest.' }).error;
        if (required.error.code === 'DIGEST_MISMATCH')
            throw addonFailure({ code: 'invalid_input', message: 'The Agent Plugin failed its integrity check. Upload a verified copy.' }).error;
    }
    if (required.error instanceof AgentPluginUpdateError && required.error.code === 'PLUGIN_DOWNGRADE_REFUSED')
        throw addonFailure(agentDowngrade).error;
    throw required.error;
}
type RegistryStdio = { registryPackage: string; sourceDir: string; entry: string };
type BundledDefault = { archiveDigest: string; enabled: boolean; registryStdio?: RegistryStdio };
const bundledExtensionSchema = z.object({ capabilities: z.union([
    z.array(z.unknown()), z.record(z.string(), z.object({ binding: z.string().optional() }).passthrough()),
]).optional() }).passthrough();
/** `pages` names package-relative folders a host page loads from the installed snapshot (Calendar's ui/).
 * They are copied like bindings, so a trusted verdict's packageRoot holds the bytes the page serves.
 * `runtimePaths` adds the stdio launcher and its portable imports to the same bounded snapshot. */
const packageSourceSchema = z.strictObject({ registryPackage: z.string().max(128).regex(/^@jini-ai\/agent-plugins\/[a-z0-9]+(?:-[a-z0-9]+)*$/),
    pages: z.array(z.string().min(1).max(128)).min(1).max(8).optional(),
    // Once sign-in exists, creating or updating an event with invitations must ask through a send card.
    includeMcp: z.boolean().optional(),
    runtimePaths: z.array(z.string().min(1).max(128)).min(1).max(16).optional(),
    stdioEntry: z.string().min(1).max(128).regex(/\/[^/]+\.cjs$/).optional() });
/** What a package says it provides. Listed for packages backed by a Jini provider plugin and for model
 * packages, switched on or not, because Studio places their connection controls by it. */
const offerSchema = z.looseObject({ providerPlugin: z.string().optional(), provides: z.array(z.string().min(1).max(128)).max(8) });
const bundledArtifacts = new Set(['node_modules', 'dist', 'build', '.git', '.cache', '.turbo', '.vite', 'coverage']);
// The packer counts directory depth from a root of zero, so 15 admits files 16 segments deep.
const bundledLimits = { maxEntries: 8192, maxDepth: 15, maxFiles: 2048, maxFileBytes: 16_777_216, maxTotalBytes: 33_554_432,
    maxArchiveBytes: 33_554_432 };

type CreateSeedingInstaller = (required: { digests: ReadonlyMap<string, string> }) => Pick<AgentPluginLifecycle, 'installAgentPlugin'>;

/** Removable host workaround for Jini's extraction-before-dedup.
 * Retains Jini migration, activation and digest-ledger ownership. An unchanged snapshot is indexed
 * before the installer is called, so restart performs no staging extraction or snapshot copying.
 * Errors reach addons.start's typed boundary. Operator choices are preserved.
 * @complexity O(selected source bytes + files log files), <=1000 packages, <=32 MiB/package.
 */
async function seedBundledAgentPlugins(required: { lifecycle: AgentPluginLifecycle; layout: AgentPluginLayout; seedingInstaller: CreateSeedingInstaller;
    workspaceId: string; sourceRoot: string; effects: AddonEffects; timeStep: TimeBootStep }): Promise<ReadonlyMap<string, BundledDefault>> {
    const world = required.layout.forWorkspace({ workspaceId: required.workspaceId });
    const migration = await required.lifecycle.migratePluginLayout({ workspaceId: required.workspaceId });
    if (!migration.complete) throw new Error('Bundled plugin layout migration incomplete');
    await required.lifecycle.assertAgentPluginActivationsWritable({ workspaceRoot: world.root });
    const entries = await bundledSourceEntries({ effects: required.effects, path: required.sourceRoot });
    if (entries.length > 1000) throw new RangeError('Bundled plugin catalog cap');
    const sources = entries.filter(entry => entry.isDirectory() && !isBundledArtifact({ name: entry.name })).map(entry => join(required.sourceRoot, entry.name));
    const installer = required.seedingInstaller({ digests: await required.lifecycle.readBundledAgentPluginDigests({ workspaceRoot: world.root }) });
    const seeded: ({ pluginId: string } & BundledDefault)[] = [];
    for (const sourceDir of sources) {
        const plugin = await required.timeStep({ name: 'add-on copy: ' + basename(sourceDir),
            run: () => seedBundledAgentPlugin({ ...required, installer, sourceDir, packagesRoot: world }) });
        if (plugin) seeded.push(plugin);
    }
    await required.lifecycle.recordBundledAgentPluginDigests({ workspaceRoot: world.root,
        seeded: seeded.map(({ pluginId, archiveDigest, enabled }) => ({ pluginId, archiveDigest, enabled })) });
    return new Map(seeded.map(plugin => [plugin.pluginId, plugin]));
}

/** Copies one bundled plugin into the workspace when its bytes are new. Nothing for a folder that is
 * not a plugin, or for a name the owner installed themselves. */
async function seedBundledAgentPlugin(required: { lifecycle: AgentPluginLifecycle; layout: AgentPluginLayout; workspaceId: string;
    installer: ReturnType<CreateSeedingInstaller>; sourceDir: string; packagesRoot: ReturnType<AgentPluginLayout['forWorkspace']>; effects: AddonEffects }): Promise<({ pluginId: string } & BundledDefault) | undefined> {
    const { sourceDir } = required;
    const source = await readBundledPackage({ effects: required.effects, lifecycle: required.lifecycle, sourceDir });
    if (!source) return undefined;
    const archive = Buffer.from(source.revision, 'hex');
    const archiveDigest = createHash('sha256').update(archive).digest('hex');
    const packagesDir = required.packagesRoot.pluginPackagesDir({ pluginId: source.pluginId });
    const bundled = await required.lifecycle.isAgentPluginRecordedAsBundled({ workspaceRoot: required.packagesRoot.root, pluginId: source.pluginId });
    if (!bundled && await hasAgentPackageDigest({ ...required, workspaceRoot: required.packagesRoot.root, packagesDir })) return undefined;
    await required.lifecycle.assertContainedOnDisk({ packageRoot: required.packagesRoot.root,
        entryPath: relative(required.packagesRoot.root, join(packagesDir, archiveDigest)) });
    if (!await required.lifecycle.isInstalledDigestPresent({ packagesDir, archiveDigest })) {
        await required.installer.installAgentPlugin({ archive, expectedSha256: archiveDigest,
            archiveReader: addonAgentArchiveReader(source), layout: required.layout, workspaceId: required.workspaceId }, { pruneSupersededRevisions: false });
    }
    await required.lifecycle.recordBundledAgentPluginIfAbsent({ workspaceRoot: required.packagesRoot.root, pluginId: source.pluginId }, { enabled: source.enabled });
    return { pluginId: source.pluginId, archiveDigest, enabled: source.enabled, registryStdio: source.registryStdio };
}

/** Find even an unindexable orphan. An unsafe package path is occupied and cannot be adopted. */
async function hasAgentPackageDigest(required: { effects: AddonEffects; lifecycle: AgentPluginLifecycle; workspaceRoot: string; packagesDir: string }): Promise<boolean> {
    try {
        const path = await required.lifecycle.assertContainedOnDisk({ packageRoot: required.workspaceRoot, entryPath: relative(required.workspaceRoot, required.packagesDir) });
        const entries = await bundledSourceEntries({ effects: required.effects, path });
        return entries.some(entry => /^[a-f0-9]{64}$/.test(entry.name));
    } catch (error) {
        if (error instanceof PackagePathViolation) return true;
        throw error;
    }
}

/** Builds a bounded upload from portable package content, excluding development source/output.
 * A registry descriptor selects an installed package by manifest identity and stays outside its snapshot.
 * Agent Plugins declare skills by layout and extra capability files by manifest bindings.
 * The host also reads capabilities.json for admission, even when no manifest binding names it.
 * LICENSE/NOTICE accompany redistributed package bytes. The existing upload decoder owns hashing.
 */
async function readBundledPackage(required: { effects: AddonEffects; lifecycle: AgentPluginLifecycle; sourceDir: string }) {
    const localSource = await required.effects.filesystem.realpath(required.sourceDir);
    const localEntries = await required.effects.filesystem.readdir(localSource, { withFileTypes: true });
    const declaration = localEntries.find(entry => entry.name === 'package-source.json');
    const hasLocalManifest = localEntries.some(entry => entry.name === 'plugin.json');
    if (!declaration && !hasLocalManifest) return undefined;
    const registry = declaration ? await resolveRegistryBundle({ effects: required.effects, path: join(localSource, declaration.name),
        valid: !hasLocalManifest && declaration.isFile() }) : undefined;
    const sourceDir = registry?.sourceDir ?? localSource;
    const entries = registry?.entries ?? localEntries;
    const { pages = [], runtimePaths = [], stdioEntry, includeMcp = true } = registry ?? {};
    const bytes = await required.effects.skillFilesystem.readFile({ path: join(sourceDir, 'plugin.json'), maxBytes: 65536 });
    const manifest = parseAgentPluginManifest({ value: boundedJsonSchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8'))) },
        { identityNamespace: 'io.github.ainsep.openmarketing' });
    if (!manifest.ok) throw new Error('Invalid bundled plugin manifest');
    if (declaration) z.literal(basename(required.sourceDir)).parse(manifest.manifest.name);
    const cards = parseCredentialCardManifest({ raw: Buffer.from(bytes).toString('utf8'), pluginId: manifest.manifest.name });
    const assets = await bundledSourceEntries({ effects: required.effects, path: join(sourceDir, 'io.github.ainsep.openmarketing/assets') });
    const metadata = await bundledSourceEntries({ effects: required.effects, path: join(sourceDir, 'io.github.ainsep.openmarketing') });
    const runtime = await bundledSourceEntries({ effects: required.effects, path: join(sourceDir, 'io.github.ainsep.openmarketing/dist') });
    const paths = new Set([
        ...entries.filter(entry => ['plugin.json', 'skills', 'LICENSE', 'NOTICE'].includes(entry.name) || (includeMcp && entry.name === 'mcp.json')).map(entry => entry.name),
        ...Object.keys(cards.ok ? cards.value.credentialAssets : {}).filter(path => assets.some(entry => path === 'io.github.ainsep.openmarketing/assets/' + entry.name)),
        ...metadata.filter(entry => ['capabilities.json', 'oauth.json'].includes(entry.name)).map(entry => 'io.github.ainsep.openmarketing/' + entry.name),
        // The runtime folder, not just index.mjs: a bundle may read files shipped next to it at load time. Dotfiles (.gitkeep) stay out.
        ...(runtime.some(entry => entry.name === 'index.mjs') ? runtime.filter(entry => !entry.name.startsWith('.')).map(entry => 'io.github.ainsep.openmarketing/dist/' + entry.name) : []),
        ...bundledBindings({ value: manifest.manifest.extensions?.['io.github.ainsep.openmarketing'] }),
        ...pages,
        ...runtimePaths,
        ...(stdioEntry ? [dirname(stdioEntry)] : []),
    ]);
    const upload = await readBundledUpload({ ...required, sourceDir, paths: [...paths] });
    const decoded = checked({ result: await decodeAddonUpload({ archiveReader: required.effects.archiveReader, upload }) });
    return { ...decoded, pluginId: manifest.manifest.name, enabled: true,
        registryStdio: registry?.stdioRuntime };
}

async function resolveRegistryBundle({ effects, path, valid }: { effects: AddonEffects; path: string; valid: boolean }) {
    if (!valid) throw new Error('Invalid bundled package source');
    const bytes = await effects.skillFilesystem.readFile({ path, maxBytes: 1024 });
    const source = packageSourceSchema.parse(JSON.parse(Buffer.from(bytes).toString('utf8')));
    const pages = bundledPaths({ paths: source.pages ?? [] });
    const runtimePaths = bundledPaths({ paths: source.runtimePaths ?? [] });
    const [stdioEntry] = bundledPaths({ paths: source.stdioEntry ? [source.stdioEntry] : [] });
    const manifestPath = createRequire(import.meta.url).resolve(source.registryPackage);
    z.literal('plugin.json').parse(basename(manifestPath));
    const sourceDir = dirname(await effects.filesystem.realpath(manifestPath));
    const entries = await effects.filesystem.readdir(sourceDir, { withFileTypes: true });
    return { sourceDir, entries, pages, runtimePaths, stdioEntry, includeMcp: source.includeMcp, stdioRuntime: stdioEntry ? { registryPackage: source.registryPackage, sourceDir, entry: stdioEntry } : undefined };
}

/** Only validated, package-relative binding paths are copied; caches cannot be declared back in. */
function bundledBindings(required: { value: unknown }): string[] {
    const extension = bundledExtensionSchema.parse(required.value ?? {});
    if (!extension.capabilities || Array.isArray(extension.capabilities)) return [];
    return bundledPaths({ paths: Object.values(extension.capabilities).flatMap(capability => capability.binding ? [capability.binding] : []) });
}

function bundledPaths(required: { paths: readonly string[] }): string[] {
    return required.paths.map(binding => {
        const path = binding.replace(/^\.\//, '');
        validateSkillPath({ filePath: path });
        if (path.split('/').some(name => isBundledArtifact({ name }))) throw new Error('Bundled binding points to build/dependency artifacts');
        return path;
    });
}

/** Snapshot the declared files and directories with Jini's bounded packer; links and special files fail closed.
 * The packer silently omits a declared path that is missing or sits behind a link, so each is resolved first.
 * Dependency, build and cache entries are skipped below a declared path, never when declared themselves.
 */
async function readBundledUpload(required: { effects: AddonEffects; lifecycle: AgentPluginLifecycle; sourceDir: string; paths: readonly string[] }) {
    for (const path of required.paths) {
        validateSkillPath({ filePath: path });
        const absolute = join(required.sourceDir, path);
        if (await required.effects.filesystem.realpath(absolute) !== absolute) throw new Error('Bundled plugin link refused');
    }
    const packed = await required.lifecycle.packAgentPluginDirectory({ sourceDir: required.sourceDir }, { allowPaths: required.paths,
        excludeNames: [...bundledArtifacts], includeTests: true, limits: bundledLimits, symlinkPolicy: 'reject', specialFilePolicy: 'reject',
        digestEncoding: 'canonical-files-v1' });
    const declared = new Set(required.paths);
    const files: { path: string; base64: string }[] = [];
    for await (const entry of packed.archiveReader!.entries({ archive: packed.bytes })) {
        // Compiler caches are filtered here: the packer's suffix filter would also drop a declared one, changing the digest.
        if (entry.kind !== 'file' || (entry.entryPath.endsWith('.tsbuildinfo') && !declared.has(entry.entryPath))) continue;
        files.push({ path: entry.entryPath, base64: (await buffer(entry.openReadStream({}))).toString('base64') });
    }
    return { kind: 'files' as const, files };
}

/** Names the add-on start step and the error's class and errno code, so a boot that fails on another machine says
 * where and what kind. The message stays out: add-on and plugin errors may carry secrets (addonBoundary redacts them).
 */
export function addonStartFailure(required: { step: string; cause: unknown }): string {
    const name = required.cause instanceof Error ? required.cause.name : typeof required.cause;
    const code = (required.cause as { code?: unknown } | null)?.code;
    const errno = typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,40}$/.test(code) ? ' ' + code : '';
    return `Add-on startup failed during ${required.step} (${name}${errno})`;
}

function isBundledArtifact(required: { name: string }): boolean {
    return bundledArtifacts.has(required.name) || required.name.endsWith('.tsbuildinfo');
}

/** The files to install for one bundled chart plugin, or undefined when this build ships none for the folder. */
async function readChartBundle(required: { effects: AddonEffects; lifecycle: AgentPluginLifecycle; pluginDir: string; id: string }) {
    const source = await chartSource(required);
    if (!(await bundledSourceEntries({ effects: required.effects, path: source.dir })).length) return undefined;
    // readBundledUpload refuses any declared path whose realpath differs from its joined path, so join onto the
    // canonical root: an install under a link or a Windows 8.3 name (C:\Users\RUNNER~1) is not a link inside the package.
    const sourceDir = await required.effects.filesystem.realpath(source.dir);
    const manifest = chartManifestSchema.parse(JSON.parse(await required.effects.filesystem.readFile(join(sourceDir, 'jini.plugin.json'), 'utf8')));
    const upload = await readBundledUpload({ ...required, sourceDir, paths: ['jini.plugin.json', ...Object.keys(manifest.integrity)] });
    const overlay = source.overlay;
    if (!overlay) return { version: manifest.version, upload };
    const merged = { ...manifest, description: manifest.description ?? overlay.description, extensions: { ...manifest.extensions, ...overlay.extensions } };
    const base64 = Buffer.from(JSON.stringify(merged)).toString('base64');
    return { version: manifest.version, upload: { ...upload,
        files: upload.files.map(file => file.path === 'jini.plugin.json' ? { ...file, base64 } : file) } };
}

async function chartSource(required: { effects: AddonEffects; pluginDir: string; id: string }): Promise<{ dir: string; overlay?: z.infer<typeof chartOverlaySchema> }> {
    const entries = await bundledSourceEntries({ effects: required.effects, path: required.pluginDir });
    if (!entries.some(entry => entry.name === 'package-source.json')) return { dir: join(required.pluginDir, bundledChartVersion) };
    const declaration = chartDeclarationSchema.parse(JSON.parse(await required.effects.filesystem.readFile(join(required.pluginDir, 'package-source.json'), 'utf8')));
    const catalogPath = createRequire(import.meta.url).resolve(declaration.registryPackage + '/catalog');
    const catalog = chartCatalogSchema.parse(JSON.parse(await required.effects.filesystem.readFile(catalogPath, 'utf8')));
    const published = catalog.find(entry => entry.id === required.id);
    if (!published) throw new Error('Bundled chart plugin is not in its package catalog');
    return { dir: join(dirname(catalogPath), published.path), overlay: declaration.manifest };
}

/** No bundled directory is a legitimate build; other read failures remain explicit boot failures. */
async function bundledSourceEntries(required: { effects: AddonEffects; path: string }): Promise<Dirent[]> {
    try { return await required.effects.filesystem.readdir(required.path, { withFileTypes: true }); }
    catch (error) {
        if (typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT') return [];
        throw error;
    }
}

function scopeKey(required: { context: CallContext }): string {
    return createHash('sha256').update(JSON.stringify([required.context.scope.ownerId, required.context.scope.workspaceId])).digest('hex');
}
function checked<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error('Add-on adapter failed');
    return required.result.value;
}
function actorId(required: { context: CallContext }): string {
    return required.context.principal.kind === 'owner' ? required.context.principal.ownerId : required.context.correlationId;
}
function declaredExtras({ display }: { display: Partial<Pick<AddonSummary, 'accountKinds' | 'provides' | 'skillDescriptions'>> | undefined }) {
    return { ...(display?.accountKinds?.length ? { accountKinds: display.accountKinds } : {}),
        ...(display?.provides?.length ? { provides: display.provides } : {}),
        ...(Object.keys(display?.skillDescriptions ?? {}).length ? { skillDescriptions: display?.skillDescriptions } : {}) };
}
function agentSummary(required: { plugin: InstalledAgentPlugin; enabled: boolean; revision: string }): AddonSummary {
    return addonSummarySchema.parse({ id: required.plugin.pluginId, kind: 'agent-plugin', name: required.plugin.displayName ?? required.plugin.pluginId,
        description: required.plugin.description ?? '', version: required.plugin.version ?? '1', enabled: required.enabled, revision: required.revision,
        skills: required.plugin.skills.slice(0, 100).map(skill => skill.name) });
}

/** Bound metadata traversal preserves declared ad_spend; missing/unknown declarations remain write. */
function listedEffects(required: { value: unknown }): unknown[] {
    const value = boundedJsonSchema.parse(required.value);
    const effects: unknown[] = [];
    const pending: unknown[] = [value];
    while (pending.length) {
        const entry = pending.pop();
        if (Array.isArray(entry)) { pending.push(...entry); continue; }
        if (!entry || typeof entry !== 'object') continue;
        const record = entry as Record<string, unknown>;
        if (Array.isArray(record.effects)) effects.push(...record.effects);
        pending.push(...Object.entries(record).filter(([key]) => key !== 'effects').map(([, item]) => item));
    }
    return effects;
}

/** Canonical self-contained plugin ABI; no unpublished @jini-ai/plugin-sdk dependency. */
export function executableHostPorts(_required: Record<string, never>): ManifestHostPorts {
    return { identityNamespace: 'io.github.ainsep.openmarketing', coreOwnerName: 'Open Marketing',
        capabilityVocabulary: ['content.read', 'content.extend', 'hooks.attach', 'http.route.register', 'tools.register', 'render.contribute', 'read', 'write', 'destructive', 'ad_spend', 'generation', 'conversion'],
        pluginSdkBinding: { hookIds: [], beforeSaveHook: 'beforeSave', hookSemantics: {}, runtimeSdkVersion: '1.0.0',
            readDefinedPlugin({ moduleValue }) {
                const parsed = z.object({ default: z.object({ definition: z.object({ setup: z.custom<DefinedPlugin['definition']['setup']>(value => typeof value === 'function') }) }) }).safeParse(moduleValue);
                return parsed.success ? parsed.data.default : null;
            }, buildSdk: ({ sdk }) => sdk, definePlugin: definition => ({ definition }) },
        declarativeContentTypes: { validateManifest: () => ({ errors: [] }), parse: ({ value }) => ({ decls: [], errors: Array.isArray(value) && value.length ? [{ code: 'CONTENT_TYPES_UNAVAILABLE', file: null, message: 'No content-type host is mounted' }] : [] }),
            async plan() { return { conflicts: [], items: [] }; }, async apply() { throw new Error('Content types unavailable'); } } };
}

function executableTierPolicy(_required: Record<string, never>): PluginTierPolicy {
    return { siteErrors: () => [], checkInstall() {}, allowLoad: () => true, execution: 'in-process' };
}
