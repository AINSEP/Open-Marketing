import { useT } from '@jini-ai/ui';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { ChatSettingsSection } from '@jini-ai/chat/react';

const displaySchema = z.strictObject({ tools: z.enum(['show', 'collapsed', 'hidden']), done: z.boolean(), thinking: z.boolean() });
type Display = z.infer<typeof displaySchema>;
type DisplayStorage = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
const defaults: Display = { tools: 'collapsed', done: true, thinking: false };
const key = 'om.chat-display.v1';
/** Device-local display choices contain no messages, credentials or approval state. */
function readDisplay(required: { storage: DisplayStorage }): Display {
  try {
    const raw = required.storage?.getItem(key);
    if (!raw || raw.length > 256) return defaults;
    const parsed = displaySchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : defaults;
  } catch { return defaults; }
}
/** Jini owns the settings controls; the host persists only their validated display values. */
export function useChatDisplay(required: { storage: DisplayStorage }) {
  const t = useT();
  const [display, setDisplay] = useState(() => readDisplay(required));
  useEffect(() => {
    try { required.storage?.setItem(key, JSON.stringify(display)); }
    catch { /* Blocked storage still permits session-local choices. */ }
  }, [required.storage, display]);
  const sections: ChatSettingsSection[] = [
    { key: 'tools', label: t('Tool calls'), items: (['show', 'collapsed', 'hidden'] as const).map(choice => ({ key: choice, label: t(choice),
      role: 'menuitemradio', checked: display.tools === choice, onSelect: () => setDisplay(current => ({ ...current, tools: choice })) })) },
    { key: 'messages', label: t('Messages'), items: [
      { key: 'done', label: t('Done line'), role: 'menuitemcheckbox', checked: display.done, onSelect: () => setDisplay(current => ({ ...current, done: !current.done })) },
      { key: 'thinking', label: t('Thinking'), role: 'menuitemcheckbox', checked: display.thinking, onSelect: () => setDisplay(current => ({ ...current, thinking: !current.thinking })) },
    ] },
  ];
  return { display, sections };
}
