import { chatDisplaySchema } from '@open-marketing/contracts';
import type { z } from 'zod';

type Display = z.infer<typeof chatDisplaySchema>;
export type ChatDisplayStorage = Pick<Storage, 'getItem' | 'setItem'> | null | undefined;
const defaults: Display = { tools: 'collapsed', done: true, thinking: false };
const key = 'om.chat-display.v1';

function readDisplay({ storage }: { storage: ChatDisplayStorage }): Display {
  try {
    const raw = storage?.getItem(key);
    if (!raw || raw.length > 256) return defaults;
    return chatDisplaySchema.safeParse(JSON.parse(raw)).data ?? defaults;
  } catch { /* Malformed display preferences use the built-in defaults. */ return defaults; }
}

export function createChatDisplay(input: { storage: ChatDisplayStorage }) {
  let display = readDisplay(input);
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => display,
    subscribe({ listener }: { listener: () => void }) { listeners.add(listener); return () => listeners.delete(listener); },
    set(change: Partial<Display>) { display = { ...display, ...change }; for (const listener of listeners) listener(); },
    persist({ storage }: { storage: ChatDisplayStorage }) {
      try { storage?.setItem(key, JSON.stringify(display)); } catch { /* Blocked storage still permits in-memory choices. */ }
    },
  };
}
export type ChatDisplay = ReturnType<typeof createChatDisplay>;
