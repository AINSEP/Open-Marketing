/** Wraps the chat transport: adds the engine's instructions to a new run and moves screens in replies
 * into their own slots. A reply with no screen passes through unchanged. */
import type { ChatMessage, ChatTransport, RunHandlers } from '@jini-ai/chat';
import type { ScreenEngine } from './contract.js';
import { liveSplitter, splitEvents, textWithoutScreens } from './events.js';

export interface ScreenTransportDependencies {
  readonly transport: ChatTransport;
  /** The engine to instruct the model with for this send, or null when drawn screens are off here. */
  engine(): Promise<ScreenEngine | null>;
}

export function screenTransport({ transport, engine }: ScreenTransportDependencies): ChatTransport {
  return {
    ...transport,
    async startRun(input, handlers) {
      const chosen = await engine();
      const context = chosen ? { ...input.context, screenEngine: { id: chosen.id, version: chosen.version, instructions: chosen.instructions } } : input.context;
      return transport.startRun({ ...input, context }, screenHandlers({ handlers }));
    },
    reattachRun: (runId, handlers, options) => transport.reattachRun(runId, screenHandlers({ handlers }), options),
  };
}

export function screenMessage({ message }: { message: ChatMessage }): ChatMessage {
  if (message.role !== 'assistant') return message;
  const events = message.events ?? [{ kind: 'text' as const, text: message.content }];
  const text = events.flatMap(event => event.kind === 'text' ? [event.text] : []).join('');
  const content = textWithoutScreens({ text });
  if (content === null) return message;
  return { ...message, content: message.content ? content : message.content, events: splitEvents({ events }) };
}

function screenHandlers({ handlers }: { handlers: RunHandlers }): RunHandlers {
  const splitter = liveSplitter();
  const checkpoint = handlers.onCheckpoint;
  const flush = (): void => { for (const event of splitter.end()) handlers.onEvent(event); };
  return {
    ...handlers,
    onEvent(event) {
      if (event.kind !== 'text') { handlers.onEvent(event); return; }
      for (const piece of splitter.push({ text: event.text })) handlers.onEvent(piece);
    },
    onError(error) { flush(); handlers.onError(error); },
    onCheckpoint: checkpoint && (message => { flush(); checkpoint(message.events ? { ...message, events: splitEvents({ events: message.events }) } : message); }),
    onDone(events) { flush(); handlers.onDone(splitEvents({ events })); },
  };
}
