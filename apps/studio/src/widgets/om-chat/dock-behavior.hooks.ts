import type { AssistantSettings } from '@open-marketing/contracts';
import type { ChatState, ChatSession } from '../../features/chat-run/index.js';
import { useDockChatI18n } from './dock-chrome.hooks.js';

type Behavior = NonNullable<AssistantSettings['chatBehavior']>;
const defaults = { stopOnClose: false, alwaysOn: true, compactHistory: true, multipleAgents: true, showContactEmails: false } satisfies Required<Behavior>;

/** Bind Jini's switches to the same workspace settings write used by the assistant and CLI. */
export function useDockBehavior({ session, state, sample }: {
  session: ChatSession; state: ChatState; sample: boolean;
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
    t,
    stopOnExit: port({ key: 'stopOnClose' }),
    alwaysOn: port({ key: 'alwaysOn' }),
    historyCompaction: port({ key: 'compactHistory' }),
    multipleAgents: port({ key: 'multipleAgents' }),
  };
}
