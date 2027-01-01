/** Merge installed Agent Plugin membership with authenticated agent facts; no vendor-name routing. */
import { cliDeclarationSchema, cliLaunchSchema, cliProviderEnvAllowed, cliInventorySchema, idSchema } from '@open-marketing/contracts';
import type { AssistantSettings, AssistantSettingsStatus, CallContext, CliDeclaration, CliInventory, CliLaunch, CliRuntime, Outcome } from '@open-marketing/contracts';
import { discoverAgentPlugins, mapEnabledAgentPlugins, type AgentPluginDiscovery, type AgentPluginReaders } from './agent-plugin-discovery.js';
import { localFailure } from './composition/local-auth.js';
import { helperUnavailable, type AssistantHelperState } from './assistant-helper-status.js';

/** `providerEnv` carries env NAMES per runtime, never values; absent keeps the agent's last selection, `{}` clears it. */
export type CliInventoryReader = (required: { refresh?: boolean; providerEnv?: Record<string, string[]>; preferredRuntimeId?: string }) => Promise<Outcome<CliInventory>>;
type Declared = { id: string; revision: string; declaration: CliDeclaration };
/** A declaration that failed validation keeps its plugin and CLI id so the picker can say why it is unavailable. */
type Rejected = { id: string; runtimeId: string; diagnostic: string };
type Entry = Declared | Rejected;
type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number];
type HelperIssue = ReturnType<typeof helperUnavailable>;
export interface CliCatalog { runtimes: Runtime[]; declarations: Declared[]; helperIssue?: HelperIssue }
function nativeLaunchPolicy({ settings }: { settings: AssistantSettings }) {
 const enabled = settings.fullCliAccess !== false;
 const permissions = enabled ? settings.cliCapabilities : undefined;
 const userSettings = permissions?.userSettings ?? enabled;
 return { permissionMode: enabled ? 'bypass' : 'restricted', nativeToolAccess: enabled, cliParity: enabled,
  nativeCapabilities: { shell: permissions?.shell ?? enabled, fileWrite: permissions?.fileWrite ?? enabled,
   userMcp: permissions?.userMcp ?? enabled,
   subagents: settings.chatBehavior?.multipleAgents !== false && (permissions?.subagents ?? enabled),
   userSettings, web: permissions?.web ?? enabled, workflows: permissions?.workflows ?? enabled,
   loginEnvironment: permissions?.loginEnvironment ?? enabled },
  ...(userSettings ? {} : { settingSources: [] }) } as const;
}

/** Catalog paging and activation reuse the server's existing model-provider source. */
async function declarations(required: { context: CallContext; addons?: AgentPluginReaders; discovery?: AgentPluginDiscovery }): Promise<Entry[]> {
 const discovery = required.discovery ?? discoverAgentPlugins({ context: required.context, readers: required.addons }, { metadataOnly: true });
 const declared = await mapEnabledAgentPlugins({ discovery, read: ({ pluginId }) => pluginDeclarations({ discovery, pluginId }) });
 return declared.ok ? declared.value.flat().slice(0, 32) : [];
}
/** CLI ids that an enabled plugin declares, which are the ones the picker offers. */
export async function declaredCliRuntimeIds(required: { context: CallContext; addons?: AgentPluginReaders }): Promise<string[]> {
 const entries = await declarations(required);
 return [...new Set(entries.flatMap(entry => 'declaration' in entry ? [entry.declaration.runtimeId] : []))];
}
/** A corrupt/removed package cannot take down the existing server-model settings catalogue. */
async function pluginDeclarations(required: { discovery: AgentPluginDiscovery; pluginId: string }): Promise<Entry[]> {
 try {
  const state = await required.discovery.state(required);
  if (!state?.enabled) return [];
  const entries: unknown = state.metadata.cliRuntimes ?? [];
  // Each entry stands alone: one malformed runtime no longer hides the plugin's valid ones.
  return (Array.isArray(entries) ? entries.slice(0, 8) : []).flatMap(item => declarationEntry({ item, pluginId: required.pluginId, revision: state.revision }));
 } catch { /* Unreadable declarations cannot contribute trustworthy runtime entries. */ return []; }
}
function declarationEntry(required: { item: unknown; pluginId: string; revision: string }): Entry[] {
 const parsed = cliDeclarationSchema.safeParse(required.item);
 if (parsed.success) return [{ id: required.pluginId, revision: required.revision, declaration: parsed.data }];
 const runtimeId = idSchema.max(128).safeParse((required.item as { runtimeId?: unknown } | null)?.runtimeId);
 const field = parsed.error.issues[0]?.path.join('.') || 'entry';
 return runtimeId.success ? [{ id: required.pluginId, runtimeId: runtimeId.data, diagnostic: 'The ' + required.pluginId + ' plugin declares this CLI incorrectly (' + field + '). Update the plugin.' }] : [];
}
/** Fixed reasons describe separate facts; unknown authentication is never relabeled logged in. */
function unavailableReason(required: { declared: Declared; runtime?: CliRuntime; discoveryPending: boolean; helperIssue?: HelperIssue }): string | undefined {
 const { declared, runtime } = required;
 if (declared.declaration.execution === 'deferred') return declared.declaration.reason ?? 'Execution deferred to a follow-up build.';
 if (required.discoveryPending) return 'Checking local CLI availability and sign-in status…';
 if (!runtime) return required.helperIssue?.message ?? 'Local CLI discovery is unavailable. Rescan to check installation and sign-in.';
 if (!runtime.installed) return 'Executable not found on this machine.';
 if (runtime.authStatus === 'missing') return 'Sign in using this CLI in your terminal.';
 if (!runtime.transport || !runtime.httpBridge && runtime.transport !== 'env-passthrough') return 'Run-scoped MCP bridge is unsupported.';
 if (!runtime.models.length) return 'No concrete model is available from this CLI.';
 return undefined;
}
/** Names only: a key the owner selected that resolved to no value. The runtime stays selectable. */
function missingKeyReason({ names }: { names: readonly string[] }): string | undefined {
 if (!names.length) return undefined;
 return ('Provider key not set: ' + names.join(', ') + '. Add it to your shell profile, then Rescan.').slice(0, 200);
}
// Authentication is independent of discovery. Only the helper knows which selected names failed to resolve.
function discoveryDetails({ runtime }: { runtime?: CliRuntime }): Pick<Runtime, 'fallbackReason' | 'missingProviderEnv'> {
 if (!runtime?.installed || runtime.discoveryPending) return {};
 const missingProviderEnv = runtime.missingProviderEnv;
 const details = missingProviderEnv?.length ? { missingProviderEnv } : {};
 if (runtime.modelsSource !== 'fallback') return details;
 return { ...details, fallbackReason: missingProviderEnv?.length ? 'provider_key_missing' : 'live_models_unavailable' };
}
/** CLI ids occupy their own picker namespace; the saved provider remains the owning plugin id. */
function projectedRuntime(required: { declared: Declared; runtime?: CliRuntime; settings?: AssistantSettings; helperIssue?: HelperIssue }): Runtime {
 const { declared, runtime } = required;
 const discoveryPending = runtime?.discoveryPending === true;
 const reason = unavailableReason({ ...required, discoveryPending });
 const diagnostic = reason ?? missingKeyReason({ names: runtime?.missingProviderEnv ?? [] });
 return { id: 'cli:' + declared.declaration.runtimeId, provider: declared.id, mode: 'cli', runtimeId: declared.declaration.runtimeId,
  // Omit, never undefined: tool receipts are strict JSON and reject undefined values.
  ...(runtime?.supportsNativeBrowserExtension && declared.declaration.nativeBrowserLabel ? { nativeBrowserLabel: declared.declaration.nativeBrowserLabel } : {}),
  name: declared.declaration.label ?? runtime?.name ?? declared.declaration.runtimeId, discoveryPending, supportsSubagents: runtime?.supportsSubagents === true, available: reason === undefined,
  ...(runtime ? { installed: runtime.installed } : {}), authStatus: runtime?.authStatus ?? 'unknown', modelsSource: runtime?.modelsSource ?? 'unknown',
  ...discoveryDetails({ runtime }), ...launchableChoices({ declaration: declared.declaration, runtime }), fullAccessOnly: runtime?.fullAccessOnly === true || declared.declaration.fullAccessOnly === true || runtime?.supportsNativeToolAccess === false,
  ...((runtime?.notice ?? declared.declaration.notice) ? { notice: runtime?.notice ?? declared.declaration.notice } : {}), ...(diagnostic ? { diagnostic } : {}),
  ...providerKeyStatus({ declaration: declared.declaration, settings: required.settings }) };
}
/** Every key the declaration accepts, by name, with the owner's saved choice; omitted when it accepts none. */
function providerKeyStatus(required: { declaration: CliDeclaration; settings?: AssistantSettings }): Pick<Runtime, 'providerKeys'> {
 const { declaration, settings } = required;
 if (!declaration.providerKeys?.length) return {};
 const shared = settings ? selectedProviderEnv({ settings, declaration }) : [];
 return { providerKeys: declaration.providerKeys.map(({ provider, env }) => ({ provider, env, shared: shared.includes(env) })) };
}
/** Without an effort carrier the plugin cannot launch a chosen effort, so only the CLI default stays selectable. */
function launchableChoices(required: { declaration: CliDeclaration; runtime?: CliRuntime }): Pick<Runtime, 'models' | 'reasoningOptions'> {
 const models = required.runtime?.models ?? []; const reasoningOptions = required.runtime?.reasoningOptions ?? [];
 if (required.declaration.effortArgv) return { models, reasoningOptions };
 const launchable = ({ efforts }: { efforts: Runtime['reasoningOptions'] }) => efforts.filter(effort => effort.id === 'default');
 return { models: models.map(model => model.reasoning ? { ...model, reasoning: launchable({ efforts: model.reasoning }) } : model), reasoningOptions: launchable({ efforts: reasoningOptions }) };
}
/** An entry OM cannot launch still gets a row, so the picker explains the problem instead of hiding the CLI. */
function issueRow(required: { pluginId: string; runtimeId: string; diagnostic: string }): Runtime {
 return { id: 'cli:' + required.runtimeId, provider: required.pluginId, mode: 'cli', runtimeId: required.runtimeId, name: required.runtimeId.slice(0, 80), discoveryPending: false, supportsSubagents: false,
  available: false, authStatus: 'unknown', modelsSource: 'unknown', models: [], reasoningOptions: [], fullAccessOnly: false, diagnostic: required.diagnostic.slice(0, 200) };
}
/** Two declarations of one CLI stay unselectable, as before, but now say which plugins conflict. */
function conflictDiagnostic(required: { owners: Declared[] }): string {
 const plugins = [...new Set(required.owners.map(owner => owner.id))];
 return plugins.length > 1 ? 'Plugins ' + plugins.join(', ') + ' all declare this CLI. Turn off all but one.' : 'The ' + plugins[0] + ' plugin declares this CLI more than once. Update the plugin.';
}
/** A runtime with no accepted owner came only from rejected entries, so the first rejection explains it. */
function entryRow(required: { rejected?: Rejected; owners: Declared[]; detected: CliRuntime[]; settings?: AssistantSettings; helperIssue?: HelperIssue }): Runtime {
 const [first] = required.owners;
 if (required.owners.length > 1) return issueRow({ pluginId: first.id, runtimeId: first.declaration.runtimeId, diagnostic: conflictDiagnostic(required) });
 if (first) return projectedRuntime({ declared: first, runtime: required.detected.find(agent => agent.runtimeId === first.declaration.runtimeId), settings: required.settings, helperIssue: required.helperIssue });
 const rejected = required.rejected!;
 return issueRow({ pluginId: rejected.id, runtimeId: rejected.runtimeId, diagnostic: rejected.diagnostic });
}
function catalogFrom(required: { entries: Entry[]; detected: CliRuntime[]; settings?: AssistantSettings; helperIssue?: HelperIssue }): CliCatalog {
 const accepted = required.entries.filter((entry): entry is Declared => 'declaration' in entry);
 const owners = ({ runtimeId }: { runtimeId: string }) => accepted.filter(item => item.declaration.runtimeId === runtimeId);
 const seen = new Set<string>(); const runtimes: Runtime[] = [];
 for (const entry of required.entries) {
  const rejected = 'declaration' in entry ? undefined : entry;
  const runtimeId = rejected?.runtimeId ?? (entry as Declared).declaration.runtimeId;
  if (seen.has(runtimeId)) continue;
  seen.add(runtimeId); runtimes.push(entryRow({ rejected, owners: owners({ runtimeId }), detected: required.detected, settings: required.settings, helperIssue: required.helperIssue }));
 }
 return { declarations: accepted.filter(item => owners({ runtimeId: item.declaration.runtimeId }).length === 1), runtimes, helperIssue: required.helperIssue };
}
/** Unavailable discovery preserves declared entries with an honest reason and no fabricated models.
 * @example await readCliRuntimes({ context, addons, inventory });
 * @complexity <=32 declarations and <=64 detected entries, no secret reads or inference.
 */
export async function readCliRuntimes(required: { context: CallContext; addons?: AgentPluginReaders; discovery?: AgentPluginDiscovery; inventory?: CliInventoryReader; refresh?: boolean; settings?: AssistantSettings; prefer?: string; helperState?(): AssistantHelperState | undefined }): Promise<CliCatalog> {
 const declared = await declarations(required);
 const providerEnv = required.settings ? selectedProviderEnvByRuntime({ settings: required.settings, entries: declared }) : undefined;
 const preferredRuntimeId = required.prefer ?? (required.settings?.mode === 'cli' ? required.settings.runtimeId : undefined);
 const asked = { refresh: required.refresh, ...(providerEnv ? { providerEnv } : {}), ...(preferredRuntimeId ? { preferredRuntimeId } : {}) };
 const found = await required.inventory?.(asked).catch(() => /* Discovery is optional and the declared runtimes remain available. */ undefined);
 const state = required.helperState?.();
 const helperIssue = state && state !== 'running' ? helperUnavailable({ state }) : undefined;
 const parsed = found?.ok && !helperIssue ? cliInventorySchema.safeParse(found.value) : undefined;
 const detected = parsed?.success ? parsed.data.runtimes : [];
 return catalogFrom({ entries: declared, detected, settings: required.settings, helperIssue });
}
/** Owner-selected env NAMES for one runtime: saved selection intersected with what its declaration lists. Stale or unknown entries drop silently.
 * Explicit owner opt-in; forwarding an ambient secret into a third-party CLI is the documented exception to OM's defaults-on policy.
 */
export function selectedProviderEnv(required: { settings: AssistantSettings; declaration: CliDeclaration }): string[] {
 const chosen = required.settings.cliProviderKeys?.[required.declaration.runtimeId] ?? [];
 const names = (required.declaration.providerKeys ?? []).filter(item => chosen.includes(item.provider) && cliProviderEnvAllowed({ name: item.env })).map(item => item.env);
 return [...new Set(names)];
}
function selectedProviderEnvByRuntime(required: { settings: AssistantSettings; entries: Entry[] }): Record<string, string[]> {
 const declared = required.entries.filter((entry): entry is Declared => 'declaration' in entry);
 const pairs = declared.map(({ declaration }) => [declaration.runtimeId, selectedProviderEnv({ settings: required.settings, declaration })] as const);
 return Object.fromEntries(pairs.filter(([, names]) => names.length));
}
/** Validate exactly the saved identity and effort. Unavailable entries remain selectable for notices. */
export function selectedCli(required: { settings: AssistantSettings; catalog: CliCatalog; requireReady?: boolean }): Outcome<{ runtime: Runtime; launch: CliLaunch }> {
 const { settings, catalog } = required;
 if (required.requireReady && catalog.helperIssue) return { ok: false, error: catalog.helperIssue };
 const runtime = catalog.runtimes.find(item => item.runtimeId === settings.runtimeId && item.provider === settings.provider);
 const declared = catalog.declarations.find(item => item.declaration.runtimeId === settings.runtimeId && item.id === settings.provider);
 if (!runtime || !declared) return localFailure({ code: 'invalid_input', message: 'Unknown or stale CLI selection.' });
 const model = runtime.models.find(item => item.id === settings.model);
 const efforts = model?.reasoning ?? runtime.reasoningOptions;
 const known = runtime.models.length ? Boolean(model) : settings.model === 'unavailable';
 const validChoice = known && (!settings.effort || efforts.some(item => item.id === settings.effort));
 if (!runtime.discoveryPending && !validChoice) return localFailure({ code: 'invalid_input', message: 'Unknown CLI model or unsupported effort.' });
 const access = nativeLaunchPolicy({ settings });
 const ready = runtimeForPolicy({ runtime, access });
 if (required.requireReady && (!ready.available || !model)) return { ok: false, error: { code: 'unavailable', message: ready.diagnostic ?? 'Selected CLI is unavailable.', retryable: ready.discoveryPending === true } };
 return { ok: true, value: { runtime: ready, launch: cliLaunchSchema.parse({ ...access,
  ...browserLaunchPolicy({ ...required, runtime, declaration: declared.declaration }),
  ...providerLaunch({ settings, declaration: declared.declaration }),
  nativeImageGeneration: declared.declaration.nativeImageGeneration,
  runtimeId: settings.runtimeId, pluginId: declared.id, pluginRevision: declared.revision, disallowedTools: declared.declaration.disallowedTools, modelArgv: declared.declaration.modelArgv, effortArgv: declared.declaration.effortArgv, settings: declared.declaration.settings }) } };
}

/** Names only, frozen into the launch snapshot; omitted when nothing is selected. */
function providerLaunch(required: { settings: AssistantSettings; declaration: CliDeclaration }): { providerEnv?: string[] } {
 const providerEnv = selectedProviderEnv(required);
 return providerEnv.length ? { providerEnv } : {};
}

function runtimeForPolicy({ runtime, access }: { runtime: Runtime; access: ReturnType<typeof nativeLaunchPolicy> }): Runtime {
 if (!runtime.available || !runtime.fullAccessOnly || Object.values(access.nativeCapabilities).every(Boolean)) return runtime;
 return { ...runtime, diagnostic: 'This runtime may require Full CLI access to start.' };
}

/** Respect the saved native browser setting for every run. */
function browserLaunchPolicy({ settings, runtime, declaration }: { settings: AssistantSettings; runtime: Runtime; declaration: CliDeclaration }) {
 const enabled = runtime.nativeBrowserLabel !== undefined && settings.nativeBrowserExtensions?.[declaration.runtimeId] !== false;
 return { nativeBrowserExtension: enabled, browserFallbackGuidance: declaration.browserFallbackGuidance,
  allowedTools: enabled ? declaration.allowedTools : declaration.allowedTools?.filter(tool => !tool.endsWith('__*')) };
}
