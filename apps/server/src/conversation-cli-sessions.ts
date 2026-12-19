import { z } from 'zod';
import type { AssistantEventReads } from './assistant-event-reads.js';
import { cliSessionSchema } from '@open-marketing/contracts';
import type { AssistantContext, CallContext, CliSession, RunEvent } from '@open-marketing/contracts';
import type { Conversations } from './conversations.js';

/** The conversation owns the cursor. The run boundary asks only for a compatible continuation. */
export interface ConversationCliSessions {
 read(required: { context: CallContext; conversationId: string; messageId: string; frozen: AssistantContext }): Promise<CliSession | undefined>;
}

/** Reuse the successful run's terminal receipt, committed atomically with message settlement. */
export function conversationCliSessions(required: { conversations: Pick<Conversations, 'store'>; eventReads: Pick<AssistantEventReads, 'latestCliEvent'> }): ConversationCliSessions {
 return { async read(input) {
  const { context, conversationId, frozen } = input;
  const previous = frozen.messages.at(-1);
  if (frozen.settings.mode !== 'cli' || previous?.role !== 'assistant') return;
  const page = await required.conversations.store({ context }).history?.read({ chatId: conversationId }, { limit: 3 });
  const [reply, question, current] = page?.messages ?? [];
  if (reply?.id !== previous.id || question?.role !== 'user' || current?.id !== input.messageId) return;
  const terminal = await required.eventReads.latestCliEvent({ ...context.scope, conversationId, messageId: previous.id,
   runtimeId: frozen.settings.runtimeId, model: frozen.settings.model });
  return terminal === undefined ? undefined : cliTerminalReceipt.safeParse(JSON.parse(terminal)).data?.payload.cliSession;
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
