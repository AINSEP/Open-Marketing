import { idSchema } from '@open-marketing/contracts';
import type { ChatSession } from '../../features/chat-run/index.js';
import type { AppearanceHost } from '../../shared/ui/index.js';

const key = 'om.open-conversation.v1';
type Host = { session: ChatSession; storage?: AppearanceHost['storage'] };

/** Restore only an ID. The owner-scoped conversation API supplies the transcript and run. */
export async function restoreChatHistory({ session, storage }: Host): Promise<void> {
  try {
    const id = idSchema.safeParse(storage?.getItem(key));
    if (id.success) await session.selectConversation({ conversationId: id.data });
  } catch { /* The in-memory session also works with blocked storage. */ }
}

export function rememberChatHistory({ session, storage }: Host): () => void {
  let previous = session.getSnapshot().conversationId;
  return session.subscribe({ listener() {
    const { conversationId } = session.getSnapshot();
    if (conversationId === previous) return;
    previous = conversationId;
    try { storage?.setItem(key, conversationId ?? ''); } catch { /* Browser storage can be blocked. */ }
  } });
}
