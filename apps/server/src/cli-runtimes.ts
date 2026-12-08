/** Merge installed Agent Plugin membership with authenticated agent facts; no vendor-name routing. */
import { cliDeclarationSchema, cliLaunchSchema, cliInventorySchema } from '@open-marketing/contracts';
import type { AssistantSettings, AssistantSettingsStatus, CallContext, CliDeclaration, CliInventory, CliLaunch, CliRuntime, Outcome } from '@open-marketing/contracts';
import { discoverAgentPlugins, mapEnabledAgentPlugins, type AgentPluginDiscovery, type AgentPluginReaders } from './agent-plugin-discovery.js';
import { localFailure } from './composition/local-auth.js';

export type CliInventoryReader = (required: { refresh?: boolean }) => Promise<Outcome<CliInventory>>;
type Declared = { id: string; revision: string; declaration: CliDeclaration };
type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number];
export interface CliCatalog { runtimes: Runtime[]; declarations: Declared[] }
function nativeLaunchPolicy({ settings }: { settings: AssistantSettings }) {
 const enabled = settings.fullCliAccess !== false;
 const permissions = enabled ? settings.cliCapabilities : undefined;
 const userSettings = permissions?.userSettings ?? enabled;
 return { permissionMode: enabled ? 'bypass' : 'restricted', nativeToolAccess: enabled, cliParity: enabled,
  nativeCapabilities: { shell: permissions?.shell ?? enabled, fileWrite: permissions?.fileWrite ?? enabled,
   userMcp: permissions?.userMcp ?? enabled, subagents: permissions?.subagents ?? enabled,
   userSettings, web: permissions?.web ?? enabled, workflows: permissions?.workflows ?? enabled,
   loginEnvironment: permissions?.loginEnvironment ?? enabled },
  ...(userSettings ? {} : { settingSources: [] }) } as const;
}

/** Catalog paging and activation reuse the server's existing model-provider source. */
async function declarations(required: { context: CallContext; addons?: AgentPluginReaders; discovery?: AgentPluginDiscovery }): Promise<Declared[]> {
 const discovery = required.discovery ?? discoverAgentPlugins({ context: required.context, readers: required.addons }, { metadataOnly: true });
 const declared = await mapEnabledAgentPlugins({ discovery, read: ({ pluginId }) => pluginDeclarations({ discovery, pluginId }) });
 return declared.ok ? declared.value.flat().slice(0, 32) : [];
}
/** A corrupt/removed package cannot take down the existing server-model settings catalogue. */
async function pluginDeclarations(required: { discovery: AgentPluginDiscovery; pluginId: string }): Promise<Declared[]> {
 try {
  const state = await required.discovery.state(required);
  if (!state?.enabled || !state.admitted) return [];
  const parsed = cliDeclarationSchema.array().max(8).safeParse(state.metadata.cliRuntimes ?? []);
  return parsed.success ? parsed.data.map(declaration => ({ id: required.pluginId, revision: state.revision, declaration })) : [];
 } catch { return []; }
}
/** Fixed reasons describe separate facts; unknown authentication is never relabeled logged in. */
function unavailableReason(required: { declared: Declared; runtime?: CliRuntime; discoveryPending: boolean }): string | undefined {
 const { declared, runtime } = required;
 if (declared.declaration.execution === 'deferred') return declared.declaration.reason ?? 'Execution deferred to a follow-up build.';
 if (required.discoveryPending) return 'Checking local CLI availability and sign-in status…';
 if (!runtime) return 'Local CLI discovery is unavailable; executable and sign-in status are unknown.';
 if (!runtime.installed) return 'Executable not found on this machine.';
 if (runtime.authStatus === 'missing') return 'Sign in using this CLI in your terminal.';
 if (!runtime.transport || !runtime.httpBridge && runtime.transport !== 'env-passthrough') return 'Run-scoped MCP bridge is unsupported.';
 if (!runtime.models.length) return 'No concrete model is available from this CLI.';
 return undefined;
}
/** CLI ids occupy their own picker namespace; the saved provider remains the owning plugin id. */
function projectedRuntime(required: { declared: Declared; runtime?: CliRuntime; connecting: boolean }): Runtime {
 const { declared, runtime } = required;
 const discoveryPending = runtime?.discoveryPending ?? required.connecting;
 const reason = unavailableReason({ ...required, discoveryPending });
 return { id: 'cli:' + declared.declaration.runtimeId, provider: declared.id, mode: 'cli', runtimeId: declared.declaration.runtimeId,
  // Omit, never undefined: tool receipts are strict JSON and reject undefined values.
  ...(runtime?.supportsNativeBrowserExtension && declared.declaration.nativeBrowserLabel ? { nativeBrowserLabel: declared.declaration.nativeBrowserLabel } : {}),
  name: declared.declaration.label ?? runtime?.name ?? declared.declaration.runtimeId, discoveryPending, supportsSubagents: runtime?.supportsSubagents === true, available: reason === undefined,
  installed: runtime?.installed ?? false, authStatus: runtime?.authStatus ?? 'unknown', modelsSource: runtime?.modelsSource ?? 'unknown',
  models: runtime?.models ?? [], reasoningOptions: runtime?.reasoningOptions ?? [], fullAccessOnly: runtime?.fullAccessOnly === true || declared.declaration.fullAccessOnly === true || runtime?.supportsNativeToolAccess === false,
  ...((runtime?.notice ?? declared.declaration.notice) ? { notice: runtime?.notice ?? declared.declaration.notice } : {}), ...(reason ? { diagnostic: reason } : {}) };
}
/** Unavailable discovery preserves declared entries with an honest reason and no fabricated models.
 * @example await readCliRuntimes({ context, addons, inventory });
 * @complexity <=32 declarations and <=64 detected entries, no secret reads or inference.
 */
export async function readCliRuntimes(required: { context: CallContext; addons?: AgentPluginReaders; discovery?: AgentPluginDiscovery; inventory?: CliInventoryReader; refresh?: boolean }): Promise<CliCatalog> {
 const [declared, found] = await Promise.all([declarations(required), required.inventory?.({ refresh: required.refresh }).catch(() => ({
  ok: false as const, error: { retryable: true },
 }))]);
 const parsed = found?.ok ? cliInventorySchema.safeParse(found.value) : undefined;
 const detected = parsed?.success ? parsed.data.runtimes : [];
 const unique = declared.filter(item => declared.filter(other => other.declaration.runtimeId === item.declaration.runtimeId).length === 1);
 const connecting = found?.ok === false && found.error.retryable;
 return { declarations: unique, runtimes: unique.map(item => projectedRuntime({ declared: item, connecting, runtime: detected.find(agent => agent.runtimeId === item.declaration.runtimeId) })) };
}
/** Validate exactly the saved identity and effort. Unavailable entries remain selectable for notices. */
export function selectedCli(required: { settings: AssistantSettings; catalog: CliCatalog; requireReady?: boolean; ownerRun?: boolean }): Outcome<{ runtime: Runtime; launch: CliLaunch }> {
 const { settings, catalog } = required;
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
  runtimeId: settings.runtimeId, pluginId: declared.id, pluginRevision: declared.revision, disallowedTools: declared.declaration.disallowedTools, modelArgv: declared.declaration.modelArgv, effortArgv: declared.declaration.effortArgv, settings: declared.declaration.settings }) } };
}

function runtimeForPolicy({ runtime, access }: { runtime: Runtime; access: ReturnType<typeof nativeLaunchPolicy> }): Runtime {
 if (!runtime.available || !runtime.fullAccessOnly || Object.values(access.nativeCapabilities).every(Boolean)) return runtime;
 return { ...runtime, available: false, diagnostic: 'Turn on Full CLI access and all capabilities to use this runtime.' };
}

/** Only an attended owner run may borrow the signed-in browser on the agent host. */
function browserLaunchPolicy({ settings, runtime, declaration, ownerRun }: { settings: AssistantSettings; runtime: Runtime; declaration: CliDeclaration; ownerRun?: boolean }) {
 const enabled = ownerRun === true && runtime.nativeBrowserLabel !== undefined && settings.nativeBrowserExtensions?.[declaration.runtimeId] !== false;
 return { nativeBrowserExtension: enabled, browserFallbackGuidance: declaration.browserFallbackGuidance,
  allowedTools: enabled ? declaration.allowedTools : declaration.allowedTools?.filter(tool => !tool.endsWith('__*')) };
}
