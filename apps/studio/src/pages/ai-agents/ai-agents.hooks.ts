import { useRef, useState } from 'react';
import { useT } from '@jini-ai/ui';
import type { ChatPaneAgentSelection } from '@jini-ai/chat/react/chat-pane';
import type { LocalCliAgentListProps } from '@jini-ai/ui';
import type { ChatSession, ChatState } from '../../features/chat-run/index.js';
import { pickerId, pickerSelection, runtimeChoice, runtimeInventory, runtimePickerSelection, runtimeReadiness, type Runtime, type useStudioRuntimeInventory } from '../../widgets/om-chat/index.js';
import { canStartRuntime, cliCard } from './runtime.rules.js';

export interface AgentRuntimeProps {
  session: ChatSession;
  state: ChatState;
  inventory: ReturnType<typeof useStudioRuntimeInventory>;
  sample: boolean;
  available: boolean;
  sampleSelection: ChatPaneAgentSelection;
  openChat(required: { sampleSelection?: ChatPaneAgentSelection }): void;
  isCurrent(): boolean;
}

function active({ status }: ChatState) {
  return status === 'starting' || status === 'running' || status === 'cancelling';
}

function startChoice({ state, sample, selection }: { state: ChatState; sample: boolean; selection: ChatPaneAgentSelection }) {
  if (active(state) || state.settingsPending) return null;
  const runtimes = runtimeInventory({ sample, settings: state.settings });
  const selected = runtimes.find(runtime => pickerId({ runtime }) === selection.agentId);
  if (!selected || !canStartRuntime({ runtime: selected, settings: state.settings?.settings })) return null;
  if (!selected.models.some(model => model.id === selection.model)) return null;
  return runtimeChoice({ selection, runtimes });
}

async function savedChoice({ session, choice }: { session: ChatSession; choice: NonNullable<ReturnType<typeof startChoice>> }) {
  if (!await session.selectRuntime(choice)) return false;
  const { settings: status, settingsPending } = session.getSnapshot();
  if (!status || settingsPending || status.settings.effort !== choice.effort) return false;
  const selected = status.runtimes?.find(runtime => runtime.id === choice.provider);
  if (!selected || !canStartRuntime({ runtime: selected, settings: status.settings })) return false;
  if (selected.mode === 'cli' && status.settings.provider !== selected.provider) return false;
  return runtimeReadiness({ sample: false, status, selected, choice }).ready;
}

function cliConfig({ cli, current, drafts }: { cli: readonly Runtime[]; current: ChatPaneAgentSelection; drafts: ReadonlyMap<string, ChatPaneAgentSelection> }): LocalCliAgentListProps['config'] {
  const modelByAgentId: Record<string, string> = Object.create(null);
  const reasoningByAgentId: Record<string, string> = Object.create(null);
  for (const runtime of cli) {
    const id = pickerId({ runtime });
    const pick = current.agentId === id ? current : drafts.get(id) ?? runtimePickerSelection({ runtime });
    if (pick.model) modelByAgentId[id] = pick.model;
    if (pick.reasoning) reasoningByAgentId[id] = pick.reasoning;
  }
  return { agentId: current.agentId, modelByAgentId, reasoningByAgentId };
}

/** The page owns tentative picks. Only an exact, ready receipt may replace the draft. */
export function useAgentRuntimes(required: AgentRuntimeProps) {
  const t = useT();
  const [selection, setSelection] = useState<ChatPaneAgentSelection>();
  const [drafts, setDrafts] = useState<ReadonlyMap<string, ChatPaneAgentSelection>>(() => new Map());
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  const lock = useRef(false);
  const { state, sample, session, inventory } = required;
  const runtimes = runtimeInventory({ sample, settings: state.settings });
  const current = selection ?? (sample ? required.sampleSelection : pickerSelection({ settings: state.settings, runtimes }));
  const startSelection = async (picked: ChatPaneAgentSelection) => {
    if (lock.current || !required.available) return;
    const choice = startChoice({ state: session.getSnapshot(), sample, selection: picked });
    if (!choice) return;
    lock.current = true; setStarting(true); setError('');
    try {
      if (!sample && !await savedChoice({ session, choice })) {
        setError('Assistant selection could not be saved.');
        return;
      }
      if (!required.isCurrent() || active(session.getSnapshot())) return;
      await session.newConversation();
      if (required.isCurrent()) required.openChat({ sampleSelection: sample ? picked : undefined });
    } finally {
      lock.current = false; setStarting(false);
    }
  };
  const change = (next: ChatPaneAgentSelection): void => { setSelection(next); setError(''); };
  const choose = ({ id }: { id: string }): void => {
    const runtime = runtimes.find(item => pickerId({ runtime: item }) === id);
    if (runtime) change(drafts.get(id) ?? runtimePickerSelection({ runtime }));
  };
  const changeCli = (next: ChatPaneAgentSelection): void => {
    const runtime = runtimes.find(item => pickerId({ runtime: item }) === next.agentId && item.mode === 'cli');
    if (!runtime || next.agentId !== current.agentId) return;
    const draft = runtimePickerSelection({ runtime, saved: { model: next.model, effort: next.reasoning } });
    setDrafts(previous => new Map(previous).set(next.agentId, draft));
    change(draft);
  };
  const select: LocalCliAgentListProps['onSelect'] = id => choose({ id });
  const changeModel: LocalCliAgentListProps['onModelChange'] = (id, model) => changeCli({ ...current, agentId: id, model });
  const changeReasoning: LocalCliAgentListProps['onReasoningChange'] = (id, reasoning) => changeCli({ ...current, agentId: id, reasoning });
  // A model provider on screen need not be the chosen runtime yet: it shows its own default until picked.
  const selectionFor = ({ runtime }: { runtime: Runtime }): ChatPaneAgentSelection => {
    const id = pickerId({ runtime });
    return current.agentId === id ? current : runtimePickerSelection({ runtime });
  };
  const chooseModel = ({ runtime, model }: { runtime: Runtime; model: string }): void => change({ agentId: pickerId({ runtime }), model });
  const start = () => startSelection(current);
  const startWith = ({ runtime }: { runtime: Runtime }) => startSelection(selectionFor({ runtime }));
  const canStart = ({ selection: picked }: { selection: ChatPaneAgentSelection }): boolean => !starting && required.available && !!startChoice({ state, sample, selection: picked });
  const chooserFor = ({ runtime }: { runtime: Runtime }) => ({ value }: { value: string }): void => chooseModel({ runtime, model: value });
  const refresh = (): void => { void session.refreshRuntime({ rescan: false }); };
  const rescan = required.available ? () => { void inventory.rescanAgents(); } : undefined;
  const cli = runtimes.filter(runtime => runtime.mode === 'cli');
  const cards = cli.filter(runtime => runtime.installed !== undefined).map(runtime => cliCard({ runtime, t, settings: state.settings?.settings }));
  const selectedModelRuntime = runtimes.find(runtime => runtime.mode !== 'cli' && pickerId({ runtime }) === current.agentId);
  return { cards, rescan, config: cliConfig({ cli, current, drafts }), select, choose, changeModel, changeReasoning, chooseModel, chooserFor, refresh, selectionFor, start, startWith, canStart,
    unknown: cli.filter(runtime => runtime.installed === undefined), models: runtimes.filter(runtime => runtime.mode !== 'cli'),
    selectedModelRuntime, error: t(error), scan: scanState({ state, inventory, t }),
    disabled: !canStart({ selection: current }) };
}

function scanState({ state, inventory, t }: Pick<AgentRuntimeProps, 'state' | 'inventory'> & { t: ReturnType<typeof useT> }): LocalCliAgentListProps['scan'] {
  if (inventory.runtimeInventoryError) return { status: 'error', message: t('Could not check local AI tools. Rescan to try again.') };
  if (inventory.scanningAgents && !state.settings) return { status: 'scanning' };
  return { status: 'idle' };
}
