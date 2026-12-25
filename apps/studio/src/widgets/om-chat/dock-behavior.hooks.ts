import type { AssistantSettings } from '@open-marketing/contracts';
import type { ChatState, ChatSession } from '../../features/chat-run/index.js';
import { useDockChatI18n } from './dock-chrome.hooks.js';

type Behavior = NonNullable<AssistantSettings['chatBehavior']>;
const defaults = { stopOnClose: false, alwaysOn: true, compactHistory: true, multipleAgents: true } satisfies Required<Behavior>;

/** Bind Jini's switches to the same workspace settings write used by the assistant and CLI. */
export function useDockBehavior({ session, state, canDelegate, sample }: {
  session: ChatSession; state: ChatState; canDelegate: boolean; sample: boolean;
}) {
  const { t } = useDockChatI18n();
  const settings = state.settings?.settings;
  if (!settings || sample) return {};
  const values = { ...defaults, ...settings.chatBehavior };
  const busy = state.settingsPending;
  const port = ({ key }: { key: keyof Behavior }) => ({
    on: values[key], busy,
    onChange({ on }: { on: boolean }) { void session.selectRuntime({ chatBehavior: { [key]: on } }); },
  });
  return {
    t: (key: string) => t(key === 'Stop AI chat when you exit chat assistant' ? 'Stop the AI when I close the chat' : key),
    stopOnExit: port({ key: 'stopOnClose' }),
    alwaysOn: port({ key: 'alwaysOn' }),
    historyCompaction: port({ key: 'compactHistory' }),
    multipleAgents: canDelegate ? port({ key: 'multipleAgents' }) : undefined,
  };
}
