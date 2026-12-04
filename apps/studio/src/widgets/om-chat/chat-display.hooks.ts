import { useI18n } from '@jini-ai/ui';
import { useEffect, useState } from 'react';
import { CHAT_TOOL_CALL_OPTIONS, chatPaneDisplayProps } from '@jini-ai/admin/shell/components/AssistantDock/chat-display-preferences';
import { dockSettingsMenuSections, type DockChatDisplay, type DockSettingsMenuSection } from '@jini-ai/admin/shell/components/AssistantDock/dock-header-rules';
import { createChatDisplay, type ChatDisplay, type ChatDisplayStorage } from '../../shared/ui/chat-display.js';
import { usePortSnapshot } from '../../shared/ui/index.js';
import { dockText } from './dock-chrome.hooks.js';
/** Jini owns the settings controls; the host persists only their validated display values. */
export function useChatDisplay(required: { storage: ChatDisplayStorage; store?: ChatDisplay }, optional: { watch?: DockSettingsMenuSection; showSettings?: () => void } = {}) {
  const i18n = useI18n();
  const [local] = useState(() => required.store ?? createChatDisplay(required));
  const store = required.store ?? local;
  const display = usePortSnapshot(store);
  useEffect(() => store.persist(required), [required.storage, display, store]);
  const preferences = { toolCalls: display.tools, showUsageLine: display.done, showThinking: display.thinking };
  const update: DockChatDisplay['update'] = ({ toolCalls, showUsageLine, showThinking }) => {
    const current = store.getSnapshot();
    // Jini's checkbox rows signal a toggle. Read the live value so batched clicks still toggle twice.
    store.set({ tools: toolCalls ?? current.tools, done: showUsageLine === undefined ? current.done : !current.done,
      thinking: showThinking === undefined ? current.thinking : !current.thinking });
  };
  const menu = dockSettingsMenuSections({ t: key => dockText({ ...i18n, key }), toolCallOptions: CHAT_TOOL_CALL_OPTIONS, replyLengthOptions: [] },
    { display: { preferences, update }, onMoreSettings: optional.showSettings });
  const more = optional.showSettings ? menu.pop() : undefined;
  const sections = optional.watch ? [...menu, optional.watch] : menu;
  return { display, sections, menu: more ? [...sections, more] : sections, pane: chatPaneDisplayProps({ preferences }) };
}
