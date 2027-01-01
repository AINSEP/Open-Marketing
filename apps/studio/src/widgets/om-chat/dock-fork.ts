import { planMessageFork } from '@jini-ai/chat';
import type { StudioChatBinding } from './dock-transcript.hooks.js';

/** The new chat is created by a tool call, which carries at most 64 KiB of JSON. */
const summaryBytes = 60_000;

/** The newest excerpts that fit, never starting in the middle of a character. */
function newestExcerpts({ summary }: { summary: string }): string {
  let kept = summary.slice(-summaryBytes);
  while (new TextEncoder().encode(JSON.stringify(kept)).length > summaryBytes) kept = kept.slice(Math.ceil(kept.length / 10));
  return kept.replace(/^[\uDC00-\uDFFF]/, '');
}

/** The split button on a reply: a new chat seeded with what was said up to that message. */
export function forkHandler(binding: Pick<StudioChatBinding, 'renderedMessages' | 'sample'> & { session: Pick<StudioChatBinding['session'], 'forkConversation'> }) {
  if (binding.sample) return undefined;
  return ({ messageId }: { messageId: string }): void => {
    const messages = [...binding.renderedMessages.current];
    // A stale click or an empty transcript has nothing to carry over, so it does nothing.
    if (!messages.some(message => message.id === messageId && message.content.trim())) return;
    const { title, summary } = planMessageFork({ messages, messageId });
    // Keep the newest excerpts when a long chat is over the size limit.
    void binding.session.forkConversation({ title, summary: newestExcerpts({ summary }) });
  };
}
