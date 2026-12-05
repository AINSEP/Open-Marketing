import { useT } from '@jini-ai/ui';
import { useEffect, useMemo, useState } from 'react';
import { useChatPaneRuntimeInventory } from '@jini-ai/chat/react/chat-pane';
import type { ChatPaneAgentSelection, ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import type { ChatState, ChatSession } from '../../features/chat-run/index.js';
import { defaultRuntimeTarget, localRuntimeTarget, pickerAgents, pickerSelection, runtimeChoice, runtimeInventory, runtimeReadiness, serverModelChoices } from './runtime.rules.js';

/** Controlled Jini selections; preview changes stay local, real changes use the session's server write.
 * @complexity O(r*m), bounded by the validated catalogue. No vendor/network effect in preview.
 */
export function useOMChatRuntime(required: { sample: boolean; state: ChatState; session: ChatSession; busy: boolean; available: boolean }) {
  const t = useT();
  const runtimes = runtimeInventory({ sample: required.sample, settings: required.state.settings });
  useEffect(() => {
    if (required.sample || !required.available || required.busy || required.state.settings?.settings.mode !== 'sandbox') return;
    const target = defaultRuntimeTarget({ runtimes, settings: required.state.settings.settings });
    if (!target) return;
    const choice = runtimeChoice({ selection: pickerSelection({ settings: null, runtimes: [target] }), runtimes: [target] });
    if (!choice) return;
    void required.session.selectRuntime(choice, { ifUnset: true });
  }, [required.sample, required.available, required.busy, required.state.settings, required.session, runtimes]);
  const [previewSelection, setPreviewSelection] = useState<ChatPaneAgentSelection>(() => pickerSelection({ settings: null, runtimes }));
  const selection = required.sample ? previewSelection : pickerSelection({ settings: required.state.settings, runtimes });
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
    if (required.sample) { setPreviewSelection({ ...next, reasoning: choice.effort }); return; }
    void required.session.selectRuntime(choice);
  };
  const choice = runtimeChoice({ selection, runtimes });
  const selected = runtimes.find(runtime => runtime.id === choice?.provider);
  const nativeBrowser = browserSwitch({ selected, ...required });
  const executionMode = !required.sample && required.state.settings?.settings.mode === 'model' ? 'api' as const : 'local' as const;
  const choices = serverModelChoices({ runtimes });
  const byok = choices.find(item => item.provider === choice?.provider && item.model === choice?.model) ?? choices[0];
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
  const changeEffort = ({ value }: { value: string }): void => {
    if (['starting', 'running', 'cancelling'].includes(required.session.getSnapshot().status)) return;
    void required.session.selectRuntime({ effort: value });
  };
  useEffect(() => {
    if (required.available && !required.sample) void required.session.refreshHistory();
  }, [required.available, required.sample, required.session]);
  const runtimeAccess = useMemo(() => {
    const list = async (input: { rescan: boolean }) => {
      const fresh = await required.session.refreshRuntime(input);
      const settings = fresh ?? required.session.getSnapshot().settings;
      const rows = runtimeInventory({ sample: false, settings }).filter(item => item.mode === 'cli');
      // Keep Jini's bounded discovery retry active when a pending scan read loses its response.
      if (!fresh && !rows.some(item => item.discoveryPending)) throw new Error('Assistant settings unavailable.');
      return pickerAgents({ runtimes: rows, selection: pickerSelection({ settings, runtimes: rows }), t });
    };
    return { listAgents: () => list({ rescan: false }), rescanAgents: () => list({ rescan: true }), daemonOnline: async () => required.available };
  }, [required.session, required.available, t]);
  const inventory = useChatPaneRuntimeInventory({ access: required.available && !required.sample ? runtimeAccess : undefined });
  return { nativeBrowser, subagents: selected?.mode === 'cli' && selected.supportsSubagents === true, agents: pickerAgents({ runtimes: required.sample || executionMode === 'api' ? runtimes : runtimes.filter(item => item.mode === 'cli'), selection, t, sample: required.sample }), selection, change,
    executionMode, changeMode, apiModeAvailable: choices.length > 0, byokChange,
    byokRuntime: { providerLabel: selected?.mode === 'cli' ? t('Server models') : selected?.name, model: byok?.id, models: choices },
    effortOptions: effortOptions.map(option => ({ value: option.id, label: t(option.label) })), effort: required.state.settings?.settings.effort ?? effortOptions[0]?.id ?? '', changeEffort, rescan: inventory.rescanAgents, scanning: inventory.scanningAgents, daemonOnline: required.available,
    ...runtimeReadiness({ sample: required.sample, status: required.state.settings, selected, choice, t }) };
}

/** Only the currently selected, supported local runtime has a browser preference. */
function browserSwitch({ selected, state, session, busy }: { selected?: ReturnType<typeof runtimeInventory>[number]; state: ChatState; session: ChatSession; busy: boolean }) {
  const { nativeBrowserLabel: label, runtimeId } = selected ?? {};
  if (!label || !runtimeId || state.settings?.settings.runtimeId !== runtimeId) return undefined;
  return { label, checked: state.settings.settings.nativeBrowserExtensions?.[runtimeId] !== false,
    disabled: busy || state.settingsPending,
    onCheckedChange: ({ checked }: { checked: boolean }) => { void session.selectRuntime({ nativeBrowserExtension: { runtimeId, enabled: checked } }); } };
}
