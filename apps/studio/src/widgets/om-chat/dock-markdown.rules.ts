import type { AgentEvent, ChatMessage } from '@jini-ai/chat';

const fence = /^( {0,3})(`{3,}|~{3,})(.*)$/u;
const deepHeading = /^( {0,3})#{4,6}(?=[ \t])/u;

/** Compatibility with Jini Chat 0.7.9's three rendered heading levels. Remove when Markdown supports all six. */
export function supportedHeadings({ text }: { text: string }): string {
  let opened = '';
  return text.split('\n').map(line => {
    const marker = fence.exec(line);
    if (opened) {
      if (marker && marker[2]!.startsWith(opened) && !marker[3]!.trim()) opened = '';
      return line;
    }
    if (marker) opened = marker[2]!;
    return line.replace(deepHeading, '$1###');
  }).join('\n');
}

function readableEvents({ events }: { events: readonly AgentEvent[] }): AgentEvent[] {
  const result: AgentEvent[] = [];
  let chunks: string[] = [];
  function flush(): void {
    if (!chunks.length) return;
    result.push({ kind: 'text', text: supportedHeadings({ text: chunks.join('') }) });
    chunks = [];
  }
  for (const event of events) {
    if (event.kind === 'text') chunks.push(event.text);
    else { flush(); result.push(event); }
  }
  flush();
  return result;
}

export function readableAssistantMessage({ message }: { message: ChatMessage }): ChatMessage {
  if (message.role !== 'assistant') return message;
  return { ...message, content: supportedHeadings({ text: message.content }),
    ...(message.events ? { events: readableEvents({ events: message.events }) } : {}) };
}

/** Jini updates the transcript array while retaining unchanged message objects. */
export function createTranscriptProjection({ project }: { project: (input: { message: ChatMessage }) => ChatMessage }) {
  const cached = new WeakMap<ChatMessage, ChatMessage>();
  return ({ messages }: { messages: readonly ChatMessage[] }) => messages.map(message => {
    const existing = cached.get(message);
    if (existing) return existing;
    const rendered = project({ message });
    cached.set(message, rendered);
    return rendered;
  });
}
