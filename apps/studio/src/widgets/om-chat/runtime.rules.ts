/** Server DTO -> published Jini inventory adapter. No vendor effects or credentials live here. */
import type { ChatPaneAgent, ChatPaneAgentSelection } from '@jini-ai/chat/react/chat-pane';
import type { AssistantSettingsStatus } from '@open-marketing/contracts';

const pickerPrefix = 'om-runtime:';
const unselectedRuntime = pickerPrefix + 'unselected';
const sandboxRuntime = { id: 'om-local-sandbox', name: 'Local sandbox', available: true, authStatus: 'ok' as const,
  models: [{ id: 'sandbox', label: 'Sandbox' }], reasoningOptions: [], version: 'No model or vendor calls' };
export const sandboxSelection: ChatPaneAgentSelection = { agentId: sandboxRuntime.id, model: 'sandbox' };
export type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number];
/** Native registry identity lets Jini own icons and compact model labels. API IDs stay opaque. */
function pickerId(required: { runtime: Runtime }): string {
  return required.runtime.mode === 'cli' ? required.runtime.runtimeId! : pickerPrefix + required.runtime.id;
}

/** Explicit preview inventory only; connected mode always reads the server catalogue. */
export const sampleRuntimes: readonly Runtime[] = [
  { id: 'sample-provider-a', name: 'Sample provider A', available: true, authStatus: 'ok', models: [
    { id: 'sample-large', label: 'Sample Large', reasoning: [{ id: 'default', label: 'Default' }, { id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'max', label: 'Max' }] },
    { id: 'sample-small', label: 'Sample Small', reasoning: [{ id: 'default', label: 'Default' }, { id: 'high', label: 'High' }] },
  ], reasoningOptions: [] },
  { id: 'sample-provider-b', name: 'Sample provider B', available: true, authStatus: 'ok', models: [
    { id: 'sample-balanced', label: 'Sample Balanced', reasoning: [{ id: 'default', label: 'Default' }, { id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: 'Extra high' }] },
  ], reasoningOptions: [] },
  { id: 'sample-provider-c', name: 'Sample provider C', available: true, authStatus: 'ok', models: [
    { id: 'sample-fast', label: 'Sample Fast', reasoning: [{ id: 'default', label: 'Default' }, { id: 'low', label: 'Low' }, { id: 'high', label: 'High' }] },
  ], reasoningOptions: [] },
];

/** Connected inventory comes only from the server's advertised runtimes. */
export function runtimeInventory(required: { sample: boolean; settings: AssistantSettingsStatus | null }): readonly Runtime[] {
  return required.sample ? sampleRuntimes : required.settings?.runtimes ?? [];
}

/** Use Jini's inventory picker for server selections; availability gates sending, not browsing.
 * @complexity O(r*m), r <=32 providers and m <=64 models per server DTO. Pure, no failures/effects.
 */
export function pickerAgents(required: { runtimes: readonly Runtime[]; selection: ChatPaneAgentSelection; includeSandbox?: boolean }): ChatPaneAgent[] {
  const agents: ChatPaneAgent[] = required.runtimes.map(runtime => ({ id: pickerId({ runtime }), name: runtime.name,
    available: true, discoveryPending: runtime.discoveryPending, authStatus: runtime.mode === 'cli' && !runtime.discoveryPending ? runtime.authStatus : 'unknown', diagnostic: runtime.diagnostic,
    version: runtime.discoveryPending ? 'Scanning…' : [runtimeFactLabel({ runtime }), runtime.diagnostic].filter(Boolean).join(' · '), fullCliAccessOnly: runtime.fullAccessOnly, fullCliAccessNote: runtime.notice,
    models: runtime.models, reasoningOptions: runtime.models.find(model => model.id === required.selection.model)?.reasoning ?? runtime.reasoningOptions }));
  if (required.includeSandbox) agents.unshift(sandboxRuntime);
  if (required.selection.agentId !== unselectedRuntime) return agents;
  return [{ id: unselectedRuntime, name: 'Choose a runtime', available: true, authStatus: 'unknown', models: [], reasoningOptions: [], version: 'Not selected' }, ...agents];
}

/** Only an advertised provider/model/effort becomes a server settings request. */
export function runtimeChoice(required: { selection: ChatPaneAgentSelection; runtimes: readonly Runtime[] }) {
  const runtime = required.runtimes.find(item => pickerId({ runtime: item }) === required.selection.agentId);
  const model = runtime?.models.find(item => item.id === required.selection.model);
  if (!runtime || !model && (runtime.available || runtime.mode !== 'cli')) return null;
  const efforts = model?.reasoning ?? runtime.reasoningOptions;
  const effort = efforts.find(item => item.id === required.selection.reasoning)?.id ?? efforts[0]?.id;
  return { provider: runtime.id, model: model?.id ?? 'unavailable', ...(effort ? { effort } : {}) };
}

/** Map server-owned settings into Jini's controlled, data-only selection. */
export function pickerSelection(required: { settings: AssistantSettingsStatus | null; runtimes: readonly Runtime[] }): ChatPaneAgentSelection {
  const settings = required.settings?.settings;
  if (settings?.mode === 'sandbox') return sandboxSelection;
  const provider = settings?.mode === 'cli' ? 'cli:' + settings.runtimeId : settings?.provider;
  const runtime = required.runtimes.find(item => item.id === provider) ?? required.runtimes.find(item => !item.fullAccessOnly);
  const model = runtime?.models.find(item => item.id === required.settings?.settings.model) ?? runtime?.models[0];
  const efforts = model?.reasoning ?? runtime?.reasoningOptions ?? [];
  const reasoning = efforts.find(item => item.id === required.settings?.settings.effort)?.id ?? efforts[0]?.id;
  return { agentId: runtime ? pickerId({ runtime }) : unselectedRuntime, ...(model ? { model: model.id } : {}), ...(reasoning ? { reasoning } : {}) };
}

/** A displayed fallback is not a persisted choice, and preview mode never implies vendor routing.
 * Runtime warnings live in the picker's tooltip; the footer only says why sending is blocked. */
export function runtimeReadiness(required: { sample: boolean; status: AssistantSettingsStatus | null; selected?: Runtime; choice: ReturnType<typeof runtimeChoice> }) {
  if (required.sample) return { ready: true, notice: 'Sample · no vendor calls' };
  if (required.status?.settings.mode === 'sandbox') return { ready: required.status.ready,
    notice: required.status.ready ? 'Local sandbox · attachments are saved with the conversation. No model or vendor calls.' : 'Local sandbox is unavailable.' };
  if (!required.status || required.status.runtimes?.some(runtime => runtime.discoveryPending)) return { ready: false, checking: true, notice: 'Checking your AI tools…' };
  const configured = required.status.settings;
  if (!required.selected?.available || !required.status?.ready) return { ready: false,
    notice: required.selected ? required.selected.name + " can't run in chat yet. Choose another runtime." : 'Select an available runtime before sending.' };
  if (!matchesSavedRuntime({ settings: configured, choice: required.choice })) return { ready: false, notice: 'Select a model to start chatting.' };
  return { ready: true, notice: '' };
}
function matchesSavedRuntime(required: { settings: AssistantSettingsStatus['settings']; choice: ReturnType<typeof runtimeChoice> }): boolean {
  const { settings, choice } = required;
  const provider = settings.mode === 'cli' ? 'cli:' + settings.runtimeId : settings.provider;
  return choice?.provider === provider && choice?.model === settings.model && (settings.effort === undefined || choice.effort === settings.effort);
}

/** Facts stay distinct even when authentication cannot be probed by a CLI. */
function runtimeFactLabel(required: { runtime: Runtime }): string {
 const runtime = required.runtime;
 if (runtime.mode !== 'cli') return runtime.available ? 'Connected' : 'Connect in Integrations';
 const installed = runtime.installed ? 'Installed' : 'Not installed';
 const auth = runtime.authStatus === 'ok' ? 'Signed in' : runtime.authStatus === 'missing' ? 'Sign-in required' : 'Login unknown';
 return [installed, auth, runtime.modelsSource + ' models'].join(' · ');
}
/** Jini's API model picker carries an opaque choice; resolve it only against this catalogue. */
export function serverModelChoices(required: { runtimes: readonly Runtime[] }) {
 return required.runtimes.filter(runtime => runtime.mode !== 'cli').flatMap(runtime => runtime.models.map(model => ({
  id: runtime.id + ' / ' + model.id, label: runtime.name + ' · ' + model.label, provider: runtime.id, model: model.id,
 })));
}
