import type { useT } from '@jini-ai/ui';

type OpenPrompt = (input: { text: string }) => void;

export function inboxActions({ openPrompt, t }: { openPrompt: OpenPrompt; t: ReturnType<typeof useT> }) {
  const comments = () => openPrompt({ text: t('Check my recent comments in the connected browser. Summarize them without posting a reply.') });
  const messages = () => openPrompt({ text: t('Check my recent messages in the connected browser. Summarize them without sending a reply.') });
  return { comments, messages };
}
