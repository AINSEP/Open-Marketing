import { useI18n } from '@jini-ai/ui';
import { useEffect, useState } from 'react';
import { CHAT_TOOL_CALL_OPTIONS } from '@jini-ai/admin/shell/components/AssistantDock/chat-display-preferences';
import { dockSettingsMenuSections, type DockChatDisplay } from '@jini-ai/admin/shell/components/AssistantDock/dock-header-rules';
import { createChatDisplay, type ChatDisplay, type ChatDisplayStorage } from '../../shared/ui/chat-display.js';
import { usePortSnapshot } from '../../shared/ui/index.js';
import { dockText } from './dock-chrome.hooks.js';
/** Jini owns the settings controls; the host persists only their validated display values. */
export function useChatDisplay(required: { storage: ChatDisplayStorage; store?: ChatDisplay }) {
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
  const controller = { preferences, update, saveFailed: false };
  const sections = dockSettingsMenuSections({ t: key => dockText({ ...i18n, key }), toolCallOptions: CHAT_TOOL_CALL_OPTIONS, replyLengthOptions: [] },
    { display: controller });
  return { display, sections, controller };
}
