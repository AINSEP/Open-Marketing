import { sql } from 'kysely';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import type { ChatOwnerScope } from '@jini-ai/chat/store';
import type { CallContext, ConversationDisposition, ConversationMove, Outcome } from '@open-marketing/contracts';
import { localFailure } from './composition/local-auth.js';

export function conversationScope({ context, disposition }: { context: CallContext; disposition?: ConversationDisposition }): ChatOwnerScope {
  const { workspaceId, ownerId } = context.scope;
  if (!disposition) return { scopeId: workspaceId, ownerKind: 'user', ownerId };
  // OM owner and run paths only create user scopes. The reserved scope keeps the original
  // chat ID and its Jini messages, and excludes it from active history and run attachment.
  return { scopeId: JSON.stringify(['om-chat', disposition, workspaceId]), ownerKind: 'guest', ownerId };
}

type Transition = { from?: ConversationDisposition; to?: ConversationDisposition };
export const conversationTransitions = {
  archive: { to: 'archived' },
  restore_archive: { from: 'archived' },
  restore_trash: { from: 'trashed' },
} satisfies Record<ConversationMove['move'], Transition>;

/** Run admission and conversation moves share the scoped SQLite transaction. */
export function moveStoredConversation({ kernel, context, conversationId, transition }: {
  kernel: Pick<KyselyKernel<unknown>, 'query' | 'transaction'>; context: CallContext; conversationId: string; transition: Transition;
}): Promise<Outcome<{ moved: true }>> {
  const source = conversationScope({ context, disposition: transition.from });
  const target = conversationScope({ context, disposition: transition.to });
  return kernel.transaction(async () => {
    const { ownerId, workspaceId } = context.scope;
    const running = await kernel.query(sql`SELECT run_id FROM om_assistant_runs WHERE owner_id=${ownerId}
      AND workspace_id=${workspaceId} AND conversation_id=${conversationId} AND status='running' LIMIT 1`);
    if (running.length) return localFailure({ code: 'conflict', message: 'Stop the active run before moving this chat' });
    const moved = await kernel.query(sql`UPDATE ai_chats SET scope_id=${target.scopeId}, owner_kind=${target.ownerKind}
      WHERE id=${conversationId} AND scope_id=${source.scopeId} AND owner_kind=${source.ownerKind} AND owner_id=${source.ownerId} RETURNING id`);
    if (!moved.length && transition.to !== 'trashed') {
      const alreadyMoved = await kernel.query(sql`SELECT id FROM ai_chats WHERE id=${conversationId} AND scope_id=${target.scopeId}
        AND owner_kind=${target.ownerKind} AND owner_id=${target.ownerId}`);
      if (!alreadyMoved.length) return localFailure({ code: 'forbidden', message: 'Conversation unavailable in owner scope' });
    }
    return { ok: true, value: { moved: true } };
  });
}
