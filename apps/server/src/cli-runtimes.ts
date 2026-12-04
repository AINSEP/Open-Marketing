/** Merge installed Agent Plugin membership with authenticated agent facts; no vendor-name routing. */
import { cliDeclarationSchema, cliLaunchSchema, cliInventorySchema } from '@open-marketing/contracts';
import type { AssistantSettings, AssistantSettingsStatus, CallContext, CliDeclaration, CliInventory, CliLaunch, CliRuntime, Outcome } from '@open-marketing/contracts';
import { readAddonCatalog } from './addon-tools.js';
import type { readModelProviders } from './model-providers.js';
import { localFailure } from './composition/local-auth.js';

type Addons = NonNullable<Parameters<typeof readModelProviders>[0]['addons']>;
export type CliInventoryReader = (required: { refresh?: boolean }) => Promise<Outcome<CliInventory>>;
type Declared = { id: string; revision: string; declaration: CliDeclaration };
type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number];
export interface CliCatalog { runtimes: Runtime[]; declarations: Declared[] }
const restrictions = { permissionMode: 'restricted', nativeToolAccess: false, cliParity: false,
 nativeCapabilities: { shell: false, fileWrite: false, userMcp: false, subagents: false, userSettings: false, web: false, workflows: false, loginEnvironment: false },
 settingSources: [] } as const;

/** Catalog paging and activation reuse the server's existing model-provider source. */
async function declarations(required: { context: CallContext; addons?: Addons }): Promise<Declared[]> {
 if (!required.addons) return [];
 const rows = await readAddonCatalog({ context: required.context, addons: required.addons.addons, kind: 'agent-plugin' });
 if (!rows.ok) return [];
 const result: Declared[] = [];
 for (const row of rows.value.filter(row => row.enabled)) {
  result.push(...await pluginDeclarations({ context: required.context, addons: required.addons, id: row.id }));
  if (result.length >= 32) break;
 }
 return result.slice(0, 32);
}
/** A corrupt/removed package cannot take down the existing server-model settings catalogue. */
async function pluginDeclarations(required: { context: CallContext; addons: Addons; id: string }): Promise<Declared[]> {
 try {
  const state = await required.addons.agentPluginState({ context: required.context, pluginId: required.id });
  if (!state?.enabled || !state.admitted) return [];
  const parsed = cliDeclarationSchema.array().max(8).safeParse(state.metadata.cliRuntimes ?? []);
  return parsed.success ? parsed.data.map(declaration => ({ id: required.id, revision: state.revision, declaration })) : [];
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
 if (runtime.fullAccessOnly) return 'Full-access runtime execution is deferred.';
 if (!runtime.supportsNativeToolAccess) return 'This runtime cannot enforce the required native tool limits.';
 if (!runtime.httpBridge || !runtime.transport) return 'Run-scoped HTTP MCP bridge is unsupported.';
 if (!runtime.models.length) return 'No concrete model is available from this CLI.';
 return undefined;
}
/** CLI ids occupy their own picker namespace; the saved provider remains the owning plugin id. */
function projectedRuntime(required: { declared: Declared; runtime?: CliRuntime; connecting: boolean }): Runtime {
 const { declared, runtime } = required;
 const discoveryPending = runtime?.discoveryPending ?? required.connecting;
 const reason = unavailableReason({ ...required, discoveryPending });
 return { id: 'cli:' + declared.declaration.runtimeId, provider: declared.id, mode: 'cli', runtimeId: declared.declaration.runtimeId,
  name: runtime?.name ?? declared.declaration.label ?? declared.declaration.runtimeId, discoveryPending, supportsSubagents: runtime?.supportsSubagents === true, available: reason === undefined,
  installed: runtime?.installed ?? false, authStatus: runtime?.authStatus ?? 'unknown', modelsSource: runtime?.modelsSource ?? 'unknown',
  models: runtime?.models ?? [], reasoningOptions: runtime?.reasoningOptions ?? [], fullAccessOnly: runtime?.fullAccessOnly ?? declared.declaration.fullAccessOnly ?? false,
  ...((runtime?.notice ?? declared.declaration.notice) ? { notice: runtime?.notice ?? declared.declaration.notice } : {}), ...(reason ? { diagnostic: reason } : {}) };
}
/** Unavailable discovery preserves declared entries with an honest reason and no fabricated models.
 * @example await readCliRuntimes({ context, addons, inventory });
 * @complexity <=32 declarations and <=64 detected entries, no secret reads or inference.
 */
export async function readCliRuntimes(required: { context: CallContext; addons?: Addons; inventory?: CliInventoryReader; refresh?: boolean }): Promise<CliCatalog> {
 const [declared, found] = await Promise.all([declarations(required), required.inventory?.({ refresh: required.refresh }).catch(() => undefined)]);
 const parsed = found?.ok ? cliInventorySchema.safeParse(found.value) : undefined;
 const detected = parsed?.success ? parsed.data.runtimes : [];
 const unique = declared.filter(item => declared.filter(other => other.declaration.runtimeId === item.declaration.runtimeId).length === 1);
 const connecting = found?.ok === false && found.error.retryable;
 return { declarations: unique, runtimes: unique.map(item => projectedRuntime({ declared: item, connecting, runtime: detected.find(agent => agent.runtimeId === item.declaration.runtimeId) })) };
}
/** Validate exactly the saved identity and effort. Unavailable entries remain selectable for notices. */
export function selectedCli(required: { settings: AssistantSettings; catalog: CliCatalog; requireReady?: boolean }): Outcome<{ runtime: Runtime; launch: CliLaunch }> {
 const { settings, catalog } = required;
 const runtime = catalog.runtimes.find(item => item.runtimeId === settings.runtimeId && item.provider === settings.provider);
 const declared = catalog.declarations.find(item => item.declaration.runtimeId === settings.runtimeId && item.id === settings.provider);
 if (!runtime || !declared) return localFailure({ code: 'invalid_input', message: 'Unknown or stale CLI selection.' });
 const model = runtime.models.find(item => item.id === settings.model);
 const efforts = model?.reasoning ?? runtime.reasoningOptions;
 const known = runtime.models.length ? Boolean(model) : settings.model === 'unavailable';
 const validChoice = known && (!settings.effort || efforts.some(item => item.id === settings.effort));
 if (!runtime.discoveryPending && !validChoice) return localFailure({ code: 'invalid_input', message: 'Unknown CLI model or unsupported effort.' });
 if (required.requireReady && (!runtime.available || !model)) return { ok: false, error: { code: 'unavailable', message: runtime.diagnostic ?? 'Selected CLI is unavailable.', retryable: runtime.discoveryPending === true } };
 return { ok: true, value: { runtime, launch: cliLaunchSchema.parse({ ...restrictions, nativeCapabilities: { ...restrictions.nativeCapabilities, subagents: runtime.supportsSubagents === true },
  runtimeId: settings.runtimeId, pluginId: declared.id, pluginRevision: declared.revision, allowedTools: declared.declaration.allowedTools, disallowedTools: declared.declaration.disallowedTools, modelArgv: declared.declaration.modelArgv, effortArgv: declared.declaration.effortArgv, settings: declared.declaration.settings }) } };
}
