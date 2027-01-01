/** What chat needs to know about screens before any of the code that reads or draws them is loaded. */
import type { ChatMessage } from '@jini-ai/chat';

export const screenSlotName = 'om.screen';
/** How the fence around a screen starts. */
export const screenOpenMark = '```om-screen ';

export function screenSlotKey({ data }: { data: unknown }): string | undefined {
  const index = (data as { index?: unknown } | null)?.index;
  return typeof index === 'number' ? 'screen-' + index : undefined;
}

export function hasScreenReply({ messages }: { messages: readonly ChatMessage[] }): boolean {
  return messages.some(message => message.role === 'assistant' && (message.content.includes(screenOpenMark)
    || !!message.events?.map(event => event.kind === 'text' ? event.text : '').join('').includes(screenOpenMark)));
}
