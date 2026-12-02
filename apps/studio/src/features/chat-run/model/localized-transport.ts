import type { AgentEvent, ChatTransport, RunHandlers } from '@jini-ai/chat';
import type { I18nContextValue } from '@jini-ai/ui';

type Text = I18nContextValue['t'];

/** Translate presentation strings as they cross into Jini, preserving stored and live run data. */
export function localizedChatTransport({ transport, t }: { transport: ChatTransport; t: Text }): ChatTransport {
  return {
    ...transport,
    async startRun(input, handlers) {
      return translateFailure({ result: transport.startRun(input, translatedHandlers({ handlers, t })), t });
    },
    async reattachRun(runId, handlers, options) {
      return translateFailure({ result: transport.reattachRun(runId, translatedHandlers({ handlers, t }), options), t });
    },
    async stopRun(runId) {
      return translateFailure({ result: transport.stopRun(runId), t });
    },
  };
}

async function translateFailure<T>({ result, t }: { result: Promise<T>; t: Text }): Promise<T> {
  try { return await result; }
  catch (error) { throw error instanceof Error ? translatedError({ error, t }) : error; }
}

function translatedError({ error, t }: { error: Error; t: Text }): Error {
  const message = t(error.message);
  return message === error.message ? error : new Error(message, { cause: error });
}

function translatedEvent({ event, t }: { event: AgentEvent; t: Text }): AgentEvent {
  if (event.kind === 'status' && event.code === 'run_terminal') return { ...event, label: t(event.label ?? '') };
  if (event.kind === 'tool_result' && event.isError && typeof event.content === 'string') return { ...event, content: translatedToolError({ content: event.content, t }) };
  return event;
}

function translatedHandlers({ handlers, t }: { handlers: RunHandlers; t: Text }): RunHandlers {
  const checkpoint = handlers.onCheckpoint;
  return {
    ...handlers,
    onEvent(event) { handlers.onEvent(translatedEvent({ event, t })); },
    onError(error) { handlers.onError(translatedError({ error, t })); },
    onCheckpoint: checkpoint && (message => checkpoint({ ...message, events: message.events?.map(event => translatedEvent({ event, t })) })),
    onDone(events) { handlers.onDone(events.map(event => translatedEvent({ event, t }))); },
  };
}

/** The campaign ledger prefixes uncertainty notices with the immutable operation ID. */
function translatedToolError({ content, t }: { content: string; t: Text }): string {
  const operation = /^(operationId: [^;]+); (.+)$/.exec(content);
  return operation ? operation[1] + '; ' + t(operation[2]) : t(content);
}
