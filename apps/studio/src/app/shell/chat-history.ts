import { idSchema } from '@open-marketing/contracts';
import type { ChatSession } from '../../features/chat-run/index.js';
import type { AppearanceHost } from '../../shared/ui/index.js';

const key = 'om.open-conversation.v1';
type Host = { session: ChatSession; storage?: AppearanceHost['storage']; workspace: string };

function workspaceHistoryKey({ workspace }: Pick<Host, 'workspace'>): string {
  return key + ':' + encodeURIComponent(workspace);
}

/** Restore only an ID. The owner-scoped conversation API supplies the transcript and run. */
export async function restoreChatHistory({ session, storage, workspace }: Host): Promise<void> {
  try {
    const scoped = workspaceHistoryKey({ workspace });
    const id = idSchema.safeParse(storage?.getItem(scoped) ?? storage?.getItem(key));
    if (!id.success) return;
    await session.selectConversation({ conversationId: id.data });
    if (session.getSnapshot().conversationId === id.data) storage?.setItem(scoped, id.data);
  } catch { /* The in-memory session also works with blocked storage. */ }
}

export function rememberChatHistory({ session, storage, workspace }: Host): () => void {
  const scoped = workspaceHistoryKey({ workspace });
  let previous = session.getSnapshot().conversationId;
  return session.subscribe({ listener() {
    const { conversationId } = session.getSnapshot();
    if (conversationId === previous) return;
    previous = conversationId;
    try { storage?.setItem(scoped, conversationId ?? ''); } catch { /* Browser storage can be blocked. */ }
  } });
}
