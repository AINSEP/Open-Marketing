import { z } from 'zod';
import { sql } from 'kysely';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { cliSessionSchema } from '@open-marketing/contracts';
import type { AssistantContext, CallContext, CliSession, RunEvent } from '@open-marketing/contracts';
import type { Conversations } from './conversations.js';

/** The conversation owns the cursor. The run boundary asks only for a compatible continuation. */
export interface ConversationCliSessions {
 read(required: { context: CallContext; conversationId: string; messageId: string; frozen: AssistantContext }): Promise<CliSession | undefined>;
}

/** Reuse the successful run's terminal receipt, committed atomically with message settlement. */
export function conversationCliSessions(required: { conversations: Pick<Conversations, 'store'>; kernel: Pick<KyselyKernel<unknown>, 'query'> }): ConversationCliSessions {
 return { async read(input) {
  const { context, conversationId, frozen } = input;
  const previous = frozen.messages.at(-1);
  if (frozen.settings.mode !== 'cli' || previous?.role !== 'assistant') return;
  const page = await required.conversations.store({ context }).history?.read({ chatId: conversationId }, { limit: 3 });
  const [reply, question, current] = page?.messages ?? [];
  if (reply?.id !== previous.id || question?.role !== 'user' || current?.id !== input.messageId) return;
  const { ownerId, workspaceId } = context.scope;
  const [row] = await required.kernel.query(sql<{ event_json: string }>`SELECT e.data AS event_json
   FROM ai_chat_messages m JOIN om_assistant_runs r ON r.run_id = m.run_id AND r.message_id = m.id
   JOIN jini_event_log_entries e ON e.run_id = r.run_id
   WHERE m.id = ${previous.id} AND m.run_status = 'succeeded' AND r.conversation_id = ${conversationId}
     AND r.owner_id = ${ownerId} AND r.workspace_id = ${workspaceId} AND r.status = 'completed'
     AND json_extract(r.settings_json, '$.settings.runtimeId') = ${frozen.settings.runtimeId}
     AND json_extract(r.settings_json, '$.settings.model') = ${frozen.settings.model}
   ORDER BY e.cursor DESC LIMIT 1`);
  if (!row) return;
  return cliTerminalReceipt.safeParse(JSON.parse(row.event_json)).data?.payload.cliSession;
 } };
}

const cliTerminalReceipt = z.object({ kind: z.literal('ended'), payload: z.object({ cliSession: cliSessionSchema }) });

/** Native resume locators are for the scoped agent context, not owner event subscriptions. */
export function publicAssistantEvent(required: { event: RunEvent }): RunEvent {
 const { event } = required;
 const { payload } = event;
 if (event.kind !== 'ended' || typeof payload !== 'object' || !payload || Array.isArray(payload) || !('cliSession' in payload)) return event;
 const { cliSession: _private, ...visible } = payload;
 return { ...event, payload: visible };
}
