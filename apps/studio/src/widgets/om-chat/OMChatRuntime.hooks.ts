import { useT } from '@jini-ai/ui';
import type { ResolveAddonName } from '../../shared/api/addon-display-name.js';
import { useEffect, useState } from 'react';
import { useStudioRuntimeInventory } from './runtime-inventory.hooks.js';
import type { ChatPaneAgentSelection, ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import type { ChatState, ChatSession } from '../../features/chat-run/index.js';
import { chatRecovery, defaultRuntimeTarget, localRuntimeTarget, pickerAgents, pickerId, pickerSelection, runtimeChoice, runtimeInventory, runtimeReadiness, serverModelChoices } from './runtime.rules.js';

/** Controlled Jini selections; preview changes stay local, real changes use the session's server write.
 * @complexity O(r*m), bounded by the validated catalogue. No vendor/network effect in preview.
 */
export function useOMChatRuntime(required: { sample: boolean; state: ChatState; session: ChatSession; busy: boolean; available: boolean; inventory?: ReturnType<typeof useStudioRuntimeInventory>; resolveName?: ResolveAddonName; deferDefault?: boolean; sampleSelection?: ChatPaneAgentSelection; onSampleSelection?: (selection: ChatPaneAgentSelection) => void }) {
  const t = useT();
  const runtimes = runtimeInventory({ sample: required.sample, settings: required.state.settings });
  useEffect(() => {
    if (required.deferDefault || required.sample || !required.available || required.busy || required.state.settings?.settings.mode !== 'sandbox') return;
    const target = defaultRuntimeTarget({ runtimes, settings: required.state.settings.settings });
    if (!target) return;
    const choice = runtimeChoice({ selection: pickerSelection({ settings: null, runtimes: [target] }), runtimes: [target] });
    if (!choice) return;
    void required.session.selectRuntime(choice, { ifUnset: true });
  }, [required.deferDefault, required.sample, required.available, required.busy, required.state.settings, required.session, runtimes]);
  const preview = usePreviewSelection({ ...required, runtimes });
  const selection = required.sample ? preview.selection : pickerSelection({ settings: required.state.settings, runtimes });
  const change = (next: ChatPaneAgentSelection): void => {
    // Jini's effort callback includes the model rendered when the menu opened.
    if (!required.sample && next.reasoning && next.reasoning !== selection.reasoning &&
        next.agentId === selection.agentId && next.model === selection.model) {
      void required.session.selectRuntime({ effort: next.reasoning });
      return;
    }
    if (required.busy) return;
    const choice = runtimeChoice({ selection: next, runtimes });
    if (!choice) return;
    if (required.sample) { preview.change({ ...next, reasoning: choice.effort }); return; }
    // Jini echoes its normalized pick back; saving an unchanged choice re-renders and the echo repeats forever.
    if (sameChoice({ a: choice, b: runtimeChoice({ selection, runtimes }) })) return;
    void required.session.selectRuntime(choice);
  };
  const choice = runtimeChoice({ selection, runtimes });
  const selected = runtimes.find(runtime => pickerId({ runtime }) === selection.agentId);
  const nativeBrowser = browserSwitch({ selected, ...required });
  const providerKeys = providerKeySwitches({ selected, t, ...required });
  const executionMode = !required.sample && required.state.settings?.settings.mode === 'model' ? 'api' as const : 'local' as const;
  const choices = serverModelChoices({ runtimes });
  const savedApi = runtimes.find(runtime => runtime.mode !== 'cli' && runtime.savedSelection);
  const byok = choices.find(item => item.provider === choice?.provider && item.model === choice?.model)
    ?? choices.find(item => item.provider === savedApi?.id && item.model === savedApi.savedSelection?.model)
    ?? choices[0];
  const byokChange: NonNullable<ChatPaneProps['onByokModelChange']> = id => {
    if (required.busy) return;
    const next = choices.find(item => item.id === id);
    if (next) void required.session.selectRuntime({ provider: next.provider, model: next.model });
  };
  const changeMode: NonNullable<ChatPaneProps['onExecutionModeChange']> = mode => {
    if (required.busy || mode === executionMode) return;
    if (mode === 'api' && byok) { byokChange(byok.id); return; }
    const target = localRuntimeTarget({ runtimes, settings: required.state.settings?.settings });
    if (target) change(pickerSelection({ settings: null, runtimes: [target] }));
  };
  const effortOptions = selected?.models.find(model => model.id === choice?.model)?.reasoning ?? selected?.reasoningOptions ?? [];
  const changeEffort: NonNullable<ChatPaneProps['onByokReasoningChange']> = value => {
    if (['starting', 'running', 'cancelling'].includes(required.session.getSnapshot().status)) return;
    void required.session.selectRuntime({ effort: value });
  };
  useEffect(() => {
    if (required.available && !required.sample) void required.session.refreshHistory();
  }, [required.available, required.sample, required.session]);
  const inventory = useDockRuntimeInventory(required);
  const readiness = runtimeReadiness({ sample: required.sample, status: required.state.settings, selected, choice, t });
  // Settings can load successfully while local discovery reports a failed scan in the returned rows.
  const scanNotice = !inventory.scanningAgents && (inventory.runtimeInventoryError || inventory.catalogStalled || readiness.scanFailed)
    ? t('Could not check local AI tools. Rescan to try again.') : '';
  const [dismissedOutcome, setDismissedOutcome] = useState<ChatState['turnOutcome']>();
  const recovery = chatRecovery({ outcome: required.state.turnOutcome, sample: required.sample, runtimes, selection, settings: required.state.settings?.settings, busy: required.busy, t, resolveName: required.resolveName,
    lastPrompt: required.state.messages.findLast(message => message.role === 'user')?.text,
    retry: ({ choice, text }) => { void retryWithAnotherRuntime({ session: required.session, choice, text }); } });
  const dismissRecovery = () => setDismissedOutcome(required.state.turnOutcome);
  return { recovery: dismissedOutcome === required.state.turnOutcome ? undefined : recovery, dismissRecovery, nativeBrowser, providerKeys, subagents: selected?.mode === 'cli' && selected.supportsSubagents === true, agents: pickerAgents({ runtimes: required.sample || executionMode === 'api' ? runtimes : runtimes.filter(item => item.mode === 'cli'), selection, t, sample: required.sample }), selection, change,
    executionMode, changeMode, apiModeAvailable: choices.length > 0, byokChange,
    byokRuntime: { providerLabel: selected?.mode === 'cli' ? t('API') : selected?.name, model: byok?.id, models: choices,
      reasoning: { value: choice?.effort ?? required.state.settings?.settings.effort, options: effortOptions.map(option => ({ id: option.id, label: t(option.label) })) } },
    changeEffort, rescan: inventory.rescanAgents, scanning: inventory.scanningAgents, scanNotice, daemonOnline: required.available,
    ...readiness };
}

type Choice = ReturnType<typeof runtimeChoice>;
/** Same provider, model and effort: a save would change nothing. */
function sameChoice({ a, b }: { a: Choice; b: Choice }): boolean {
  return !!a && !!b && a.provider === b.provider && a.model === b.model && a.effort === b.effort;
}

/** Save the replacement first so the resend runs on the chosen AI, never the one that just failed. */
async function retryWithAnotherRuntime(input: { session: ChatSession; choice: NonNullable<ReturnType<typeof runtimeChoice>>; text: string }): Promise<void> {
  if (!(await input.session.selectRuntime(input.choice))) return;
  await input.session.send({ text: input.text });
}

function usePreviewSelection({ runtimes, sampleSelection, onSampleSelection }: {
  runtimes: ReturnType<typeof runtimeInventory>; sampleSelection?: ChatPaneAgentSelection; onSampleSelection?: (selection: ChatPaneAgentSelection) => void;
}) {
  const [selection, setSelection] = useState(() => pickerSelection({ settings: null, runtimes }));
  return { selection: sampleSelection ?? selection, change: onSampleSelection ?? setSelection };
}

function useDockRuntimeInventory({ session, available, sample, inventory }: {
  session: ChatSession; available: boolean; sample: boolean; inventory?: ReturnType<typeof useStudioRuntimeInventory>;
}) {
  const local = useStudioRuntimeInventory({ session, enabled: !inventory && available && !sample });
  return inventory ?? local;
}

/** Only the currently selected, supported local runtime has a browser preference. */
function browserSwitch({ selected, state, session, busy }: { selected?: ReturnType<typeof runtimeInventory>[number]; state: ChatState; session: ChatSession; busy: boolean }) {
  const { nativeBrowserLabel: label, runtimeId } = selected ?? {};
  if (!label || !runtimeId || state.settings?.settings.runtimeId !== runtimeId) return undefined;
  return { label, checked: state.settings.settings.nativeBrowserExtensions?.[runtimeId] !== false,
    disabled: busy || state.settingsPending,
    onCheckedChange: ({ checked }: { checked: boolean }) => { void session.selectRuntime({ nativeBrowserExtension: { runtimeId, enabled: checked } }); } };
}

/** One switch per provider key the saved local runtime accepts, off until the owner shares it. */
function providerKeySwitches({ selected, state, session, busy, t }: { selected?: ReturnType<typeof runtimeInventory>[number]; state: ChatState; session: ChatSession; busy: boolean; t: ReturnType<typeof useT> }) {
  const { providerKeys, runtimeId } = selected ?? {};
  const settings = state.settings?.settings;
  if (!providerKeys || !runtimeId || settings?.runtimeId !== runtimeId) return undefined;
  return providerKeys.map(({ provider, env }) => ({ label: t('Share {key} with this CLI', { key: env }),
    checked: settings.cliProviderKeys?.[runtimeId]?.includes(provider) === true,
    disabled: busy || state.settingsPending,
    onCheckedChange: ({ checked }: { checked: boolean }) => { void session.selectRuntime({ cliProviderKey: { runtimeId, provider, shared: checked } }); } }));
}
