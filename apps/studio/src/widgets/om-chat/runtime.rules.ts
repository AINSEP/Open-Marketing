import type { ResolveAddonName } from '../../shared/api/addon-display-name.js';
import { interpolate } from '@jini-ai/core/text';
import type { I18nContextValue } from '@jini-ai/ui';
/** Server DTO -> published Jini inventory adapter. No vendor effects or credentials live here. */
import type { ChatPaneAgent, ChatPaneAgentSelection } from '@jini-ai/chat/react/chat-pane';
import type { AssistantSettings, AssistantSettingsStatus } from '@open-marketing/contracts';
import { runtimeModelSelection, type ChatState } from '../../features/chat-run/index.js';

type RuntimeText = I18nContextValue['t'];
const english: RuntimeText = (key, vars = {}) => interpolate({ template: key, vars });

const pickerPrefix = 'om-runtime:';
const unselectedRuntime = pickerPrefix + 'unselected';
export type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number];
/** Native registry identity lets Jini own icons and compact model labels. API IDs stay opaque. */
export function pickerId(required: { runtime: Runtime }): string {
  const { runtime } = required;
  return runtime.mode === 'cli' && runtime.runtimeId ? runtime.runtimeId : pickerPrefix + runtime.id;
}

/** Explicit preview inventory only; connected mode always reads the server catalogue. */
export const sampleRuntimes: readonly Runtime[] = [
  { id: 'sample-provider-a', name: 'Sample provider A', available: true, authStatus: 'ok', models: [
    { id: 'sample-large', label: 'Sample Large', reasoning: [{ id: 'low', label: 'Low' }, { id: 'medium', label: 'Medium' }, { id: 'high', label: 'High' }] },
    { id: 'sample-small', label: 'Sample Small', reasoning: [{ id: 'high', label: 'High' }] },
  ], reasoningOptions: [] },
  { id: 'sample-provider-b', name: 'Sample provider B', available: true, authStatus: 'ok', models: [
    { id: 'sample-balanced', label: 'Sample Balanced', reasoning: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }, { id: 'xhigh', label: 'Extra high' }] },
  ], reasoningOptions: [] },
  { id: 'sample-provider-c', name: 'Sample provider C', available: true, authStatus: 'ok', models: [
    { id: 'sample-fast', label: 'Sample Fast', reasoning: [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }] },
  ], reasoningOptions: [] },
];

/** Connected inventory comes only from the server's advertised runtimes. */
export function runtimeInventory(required: { sample: boolean; settings: AssistantSettingsStatus | null }): readonly Runtime[] {
  return required.sample ? sampleRuntimes : required.settings?.runtimes ?? [];
}

/** Use Jini's inventory picker for server selections; availability gates sending, not browsing.
 * @complexity O(r*m), r <=32 providers and m <=64 models per server DTO. Pure, no failures/effects.
 */
export function pickerAgents(required: { runtimes: readonly Runtime[]; selection: ChatPaneAgentSelection; t?: RuntimeText; sample?: boolean }): ChatPaneAgent[] {
  const t = required.t ?? english;
  const agents = required.runtimes.map(runtime => ({ id: pickerId({ runtime }), name: required.sample ? t(runtime.name) : runtime.name,
    available: true, discoveryPending: runtime.discoveryPending, authStatus: runtime.mode === 'cli' && !runtime.discoveryPending ? runtime.authStatus : 'unknown', diagnostic: runtime.diagnostic,
    version: runtime.discoveryPending ? t('Scanning…') : [runtimeFactLabel({ runtime, t }), runtime.diagnostic].filter(Boolean).join(' · '), fullCliAccessOnly: runtime.fullAccessOnly, fullCliAccessNote: runtime.notice,
    // Leave agent-only picks unfilled so the host can supply its saved model and effort.
    requireExplicitModelChoice: runtime.savedSelection !== undefined,
    models: required.sample ? runtime.models.map(model => ({ ...model, label: t(model.label) })) : runtime.models,
    reasoningOptions: pickerReasoning({ runtime, selection: required.selection }).map(option => ({ ...option, label: t(option.label) })) }));
  if (required.selection.agentId !== unselectedRuntime) return agents;
  return [{ id: unselectedRuntime, name: t('Choose an assistant'), available: true, authStatus: 'unknown', models: [], reasoningOptions: [], version: t('Not selected') }, ...agents];
}

function pickerReasoning({ runtime, selection }: { runtime: Runtime; selection: ChatPaneAgentSelection }) {
  if (runtime.mode === 'cli' || pickerId({ runtime }) !== selection.agentId) return runtime.reasoningOptions;
  return runtime.models.find(model => model.id === selection.model)?.reasoning ?? runtime.reasoningOptions;
}

/** Only an advertised provider/model/effort becomes a server settings request. */
export function runtimeChoice(required: { selection: ChatPaneAgentSelection; runtimes: readonly Runtime[] }) {
  const runtime = required.runtimes.find(item => pickerId({ runtime: item }) === required.selection.agentId);
  if (!runtime) return null;
  if (runtime.mode === 'cli' && !required.selection.model) return cliSwitchChoice({ runtime });
  const model = runtime.models.find(item => item.id === required.selection.model);
  if (!model && (runtime.available || runtime.mode !== 'cli')) return null;
  const efforts = model?.reasoning ?? runtime.reasoningOptions;
  const effort = efforts.find(item => item.id === required.selection.reasoning)?.id ?? efforts[0]?.id;
  return { provider: runtime.id, model: model?.id ?? 'unavailable', ...(effort ? { effort } : {}) };
}

function cliSwitchChoice({ runtime }: { runtime: Runtime }) {
  if (runtime.discoveryPending) return { provider: runtime.id, model: 'unavailable' };
  const { model, effort } = runtimeModelSelection({ runtime });
  return { provider: runtime.id, model: model ?? 'unavailable', ...(effort ? { effort } : {}) };
}

export function runtimePickerSelection({ runtime, saved }: { runtime: Runtime; saved?: { model?: string; effort?: string } }): ChatPaneAgentSelection {
  const { model, effort } = runtimeModelSelection({ runtime, saved });
  return { agentId: pickerId({ runtime }), ...(model ? { model } : {}), ...(effort ? { reasoning: effort } : {}) };
}

export interface ChatRecovery { readonly message: string; readonly retry?: () => void }

/** Explain a turn that ended without usable output and offer a different AI that can resend it.
 * @complexity O(r+m), bounded by the validated runtime catalogue. Pure; retry only invokes the caller's effect.
 */
export function chatRecovery(required: {
  outcome?: ChatState['turnOutcome']; runtimes: readonly Runtime[]; selection: ChatPaneAgentSelection; settings?: AssistantSettings;
  lastPrompt?: string; resolveName?: ResolveAddonName; busy: boolean; sample?: boolean; retry?: (input: { choice: NonNullable<ReturnType<typeof runtimeChoice>>; text: string }) => void; t?: RuntimeText;
}): ChatRecovery | undefined {
  const { outcome } = required;
  // Preview turns run no real AI, and preview picks never write server settings, so there is nothing to recover.
  if (!outcome || required.sample) return undefined;
  const t = required.t ?? english;
  const current = required.runtimes.find(item => pickerId({ runtime: item }) === required.selection.agentId);
  const name = current ? runtimeDisplayName({ runtime: current, resolveName: required.resolveName }) : t('Assistant');
  const message = t(recoveryMessage({ outcome }), { name });
  const target = recoveryRuntime({ runtimes: required.runtimes, current, settings: required.settings });
  const choice = target && runtimeChoice({ selection: pickerSelection({ settings: null, runtimes: [target] }), runtimes: [target] });
  const text = required.lastPrompt;
  const retry = !required.busy && choice && text && required.retry ? () => required.retry!({ choice, text }) : undefined;
  return { message, ...(retry ? { retry } : {}) };
}

const serviceMessages = {
  AGENT_AUTH_REQUIRED: '{name} needs sign-in.',
  RATE_LIMITED: '{name} has reached its usage limit.',
  UPSTREAM_UNAVAILABLE: '{name} is unavailable right now. Try again in a moment.',
};

function recoveryMessage({ outcome }: { outcome: NonNullable<ChatState['turnOutcome']> }): string {
  if (outcome.service) return serviceMessages[outcome.service];
  return outcome.kind === 'empty' ? '{name} finished without a reply.' : '{name} stopped before finishing.';
}

function runtimeDisplayName({ runtime, resolveName }: { runtime: Runtime; resolveName?: ResolveAddonName }): string {
  return resolveName?.({ id: runtime.provider ?? runtime.id, name: runtime.name }) ?? runtime.name;
}

/** Prefer a different kind of AI so a runtime that just failed is not retried on itself. */
export function recoveryRuntime(required: { runtimes: readonly Runtime[]; current?: Runtime; settings?: AssistantSettings }): Runtime | undefined {
  const eligible = required.runtimes.filter(item => runnable(item) && item.id !== required.current?.id && automaticCliTarget({ runtime: item, settings: required.settings }));
  return eligible.find(item => item.mode !== required.current?.mode) ?? eligible[0];
}

/** Do not silently select a CLI that would require changing the owner's saved permissions. */
function automaticCliTarget({ runtime, settings }: { runtime: Runtime; settings?: AssistantSettings }): boolean {
  return !runtime.fullAccessOnly || (settings?.fullCliAccess !== false && !Object.values(settings?.cliCapabilities ?? {}).includes(false));
}

/** Prefer a runnable local CLI. */
export function localRuntimeTarget(required: { runtimes: readonly Runtime[]; settings?: AssistantSettings }): Runtime | undefined {
  const eligible = required.runtimes.filter(item => item.mode === 'cli' && automaticCliTarget({ runtime: item, settings: required.settings }));
  return eligible.find(runnable) ?? eligible[0];
}

function runnable(runtime: Runtime): boolean {
  return runtime.available && !runtime.discoveryPending && runtime.models.length > 0;
}

/** First run prefers a usable CLI, then an already-connected API model. */
export function defaultRuntimeTarget(required: { runtimes: readonly Runtime[]; settings: AssistantSettings }): Runtime | undefined {
  const local = localRuntimeTarget(required);
  if (local && runnable(local)) return local;
  if (required.runtimes.some(item => item.mode === 'cli' && item.discoveryPending)) return undefined;
  return required.runtimes.find(item => item.mode !== 'cli' && runnable(item));
}

/** Map server-owned settings into Jini's controlled, data-only selection. */
export function pickerSelection(required: { settings: AssistantSettingsStatus | null; runtimes: readonly Runtime[] }): ChatPaneAgentSelection {
  const settings = required.settings?.settings;
  if (settings?.mode === 'sandbox') return { agentId: unselectedRuntime };
  const provider = settings?.mode === 'cli' ? 'cli:' + settings.runtimeId : settings?.provider;
  const runtime = required.runtimes.find(item => item.id === provider) ?? localRuntimeTarget({ ...required, settings }) ?? required.runtimes.find(item => item.mode !== 'cli');
  // Jini can accept a draft with an explicit model before the CLI catalog settles.
  if (settings?.mode === 'cli' && runtime?.discoveryPending && runtime.id === provider && runtime.provider === settings.provider) {
    return { agentId: pickerId({ runtime }), model: settings.model, reasoning: settings.effort };
  }
  if (!runtime) return { agentId: unselectedRuntime };
  return runtimePickerSelection({ runtime, saved: runtime.id === provider ? settings : undefined });
}

/** Names the runtime and the runtime's own reason, never a specific replacement. */
function unrunnableNotice({ runtime, t }: { runtime: Runtime; t: RuntimeText }): string {
  const reason = runtime.diagnostic?.trim().replace(/[.\s]+$/, '');
  return reason ? t("{name} can't work right now: {reason}. Choose another AI to keep chatting.", { name: runtime.name, reason })
    : t("{name} can't work right now. Choose another AI to keep chatting.", { name: runtime.name });
}

/** A displayed fallback is not a persisted choice, and preview mode never implies vendor routing.
 * Runtime warnings live in the picker's tooltip; the footer only says why sending is blocked. */
export function runtimeReadiness(required: { sample: boolean; status: AssistantSettingsStatus | null; selected?: Runtime; choice: ReturnType<typeof runtimeChoice>; t?: RuntimeText }): { ready: boolean; checking?: boolean; scanFailed?: boolean; notice: string } {
  const t = required.t ?? english;
  if (required.sample) return { ready: true, notice: t('Sample · no vendor calls') };
  if (!required.status) return { ready: false, checking: true, notice: t('Checking your AI tools…') };
  const configured = required.status.settings;
  if (configured.mode === 'sandbox') return unconfiguredReadiness({ runtimes: required.status.runtimes ?? [], t });
  const selectedId = configured.mode === 'cli' ? 'cli:' + configured.runtimeId : configured.provider;
  if (required.selected?.id === selectedId && required.selected?.discoveryPending) return { ready: false, checking: true, notice: t('Checking your AI tools…') };
  if (!required.selected?.available || !required.status.ready) return { ready: false,
    notice: required.selected ? unrunnableNotice({ runtime: required.selected, t }) : t('Select an available runtime before sending.') };
  if (!matchesRuntimeChoice({ choice: required.choice, selectedId, configured, selected: required.selected })) return changedModelReadiness({ configured, t });
  return { ready: true, notice: '' };
}

function changedModelReadiness({ configured, t }: { configured: AssistantSettings; t: RuntimeText }) {
  const notice = configured.mode === 'cli' ? 'The saved model was not found. Rescan or select another model to start chatting.'
    : 'Select a model to start chatting.';
  return { ready: false, notice: t(notice) };
}

function unconfiguredReadiness({ runtimes, t }: { runtimes: readonly Runtime[]; t: RuntimeText }) {
  const local = runtimes.filter(runtime => runtime.mode === 'cli');
  if (local.some(runtime => runtime.discoveryPending)) return { ready: false, checking: true, notice: t('Checking your AI tools…') };
  const scanFailed = local.some(runtime => runtime.diagnostic?.startsWith('Local CLI discovery is unavailable'));
  return { ready: false, checking: false, scanFailed, notice: scanFailed ? t('Could not check local AI tools. Rescan to try again.')
    : t('No AI connected.') };
}

/** A saved effort the runtime no longer advertises (for example the retired "default") follows the picker's preselected level. */
function matchesRuntimeChoice({ choice, selectedId, configured, selected }: { choice: ReturnType<typeof runtimeChoice>; selectedId?: string; configured: AssistantSettingsStatus['settings']; selected?: Runtime }): boolean {
  const efforts = selected?.models.find(model => model.id === configured.model)?.reasoning ?? selected?.reasoningOptions ?? [];
  const effortAdvertised = efforts.some(item => item.id === configured.effort);
  return choice?.provider === selectedId && choice?.model === configured.model
    && (configured.effort === undefined || !effortAdvertised || choice?.effort === configured.effort);
}

/** Facts stay distinct even when authentication cannot be probed by a CLI. */
function runtimeFactLabel(required: { runtime: Runtime; t: RuntimeText }): string {
 const { runtime, t } = required;
 if (runtime.mode !== 'cli') return runtime.available ? t('Connected') : t('Connect in Integrations');
 const installed = installationLabel({ runtime, t });
 const auth = runtime.authStatus === 'ok' ? t('Signed in') : runtime.authStatus === 'missing' ? t('Sign-in required') : t('Login unknown');
 return [installed, auth, runtime.modelsSource + ' models'].join(' · ');
}

function installationLabel({ runtime, t }: { runtime: Runtime; t: RuntimeText }): string {
 if (runtime.installed === undefined) return t('Installation unknown');
 return runtime.installed ? t('Installed') : t('Not installed');
}
/** Jini's API model picker carries an opaque choice; resolve it only against this catalogue. */
export function serverModelChoices(required: { runtimes: readonly Runtime[] }) {
 return required.runtimes.filter(runtime => runtime.mode !== 'cli').flatMap(runtime => runtime.models.map(model => ({
  id: runtime.id + ' / ' + model.id, label: runtime.name + ' · ' + model.label, provider: runtime.id, model: model.id,
 })));
}
