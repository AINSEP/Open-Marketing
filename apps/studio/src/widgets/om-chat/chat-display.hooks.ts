import { useT } from '@jini-ai/ui';
import { useEffect, useState } from 'react';
import type { ChatSettingsSection } from '@jini-ai/chat/react';
import { chatDisplaySchema } from '@open-marketing/contracts';
import { createChatDisplay, type ChatDisplay, type ChatDisplayStorage } from '../../shared/ui/chat-display.js';
import { usePortSnapshot } from '../../shared/ui/index.js';
/** Jini owns the settings controls; the host persists only their validated display values. */
export function useChatDisplay(required: { storage: ChatDisplayStorage; store?: ChatDisplay }) {
  const t = useT();
  const [local] = useState(() => required.store ?? createChatDisplay(required));
  const store = required.store ?? local;
  const display = usePortSnapshot(store);
  useEffect(() => store.persist(required), [required.storage, display, store]);
  const sections: ChatSettingsSection[] = [
    { key: 'tools', label: t('Tool calls'), items: chatDisplaySchema.shape.tools.options.map(choice => ({ key: choice, label: t(choice),
      role: 'menuitemradio', checked: display.tools === choice, onSelect: () => store.set({ tools: choice }) })) },
    { key: 'messages', label: t('Messages'), items: [
      { key: 'done', label: t('Done line'), role: 'menuitemcheckbox', checked: display.done, onSelect: () => store.set({ done: !store.getSnapshot().done }) },
      { key: 'thinking', label: t('Thinking'), role: 'menuitemcheckbox', checked: display.thinking, onSelect: () => store.set({ thinking: !store.getSnapshot().thinking }) },
    ] },
  ];
  return { display, sections };
}
