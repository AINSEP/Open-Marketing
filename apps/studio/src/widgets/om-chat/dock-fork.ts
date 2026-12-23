import { planMessageFork } from '@jini-ai/chat';
import type { StudioChatBinding } from './dock-transcript.hooks.js';

const summaryLimit = 60_000;

/** The split button on a reply: a new chat seeded with what was said up to that message. */
export function forkHandler(binding: Pick<StudioChatBinding, 'session' | 'renderedMessages' | 'sample'>) {
  if (binding.sample) return undefined;
  return ({ messageId }: { messageId: string }): void => {
    const messages = [...binding.renderedMessages.current];
    // A stale click or an empty transcript has nothing to carry over, so it does nothing.
    if (!messages.some(message => message.id === messageId && message.content.trim())) return;
    const { title, summary } = planMessageFork({ messages, messageId });
    // Keep the newest excerpts when a long chat is over the server's size limit.
    void binding.session.forkConversation({ title, summary: summary.slice(-summaryLimit) });
  };
}
