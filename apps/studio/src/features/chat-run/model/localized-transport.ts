import type { AgentEvent, ChatTransport, RunHandlers } from '@jini-ai/chat';
import type { I18nContextValue } from '@jini-ai/ui';
import { assistantRunFieldMessage } from '@open-marketing/contracts';

type Text = I18nContextValue['t'];
export const failureDetailSeparator = '\nDetails: ';
export const unconfirmedStartNotice = "We couldn't confirm your message. Check saved chat before sending again.";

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
  const message = localizeChatRunNotice({ message: error.message, t });
  return message === error.message ? error : new Error(message, { cause: error });
}

/** Translate the stable run rejection copy with its wire field kept searchable. */
export function localizeChatRunNotice({ message, t }: { message: string; t: Text }): string {
  const detailAt = message.indexOf(failureDetailSeparator);
  if (detailAt >= 0) return t(message.slice(0, detailAt)) + '\n' + t('Details: {detail}', {
    detail: message.slice(detailAt + failureDetailSeparator.length),
  });
  const recoveryPrefix = unconfirmedStartNotice + ' ';
  if (message.startsWith(recoveryPrefix)) return t(unconfirmedStartNotice) + ' ' + message.slice(recoveryPrefix.length);
  const field = /\(([a-z][A-Za-z0-9.]{0,79})\)/.exec(message)?.[1];
  return field && assistantRunFieldMessage.replace('{field}', field) === message
    ? t(assistantRunFieldMessage, { field })
    : t(message);
}

function translatedEvent({ event, t }: { event: AgentEvent; t: Text }): AgentEvent {
  // Both the folded tool row and the activity clock use this presentation event.
  if (event.kind === 'tool_use' && event.name === 'assistant_render_ui') return { ...event, name: t('Report') };
  if (event.kind === 'tool_use' && event.name === 'assistant_chart_surface') return { ...event, name: t('Chart update') };
  if (event.kind === 'status' && event.code === 'run_terminal') return { ...event, label: t(event.label ?? '') };
  if (event.kind === 'status' && event.code === 'agent_error') return { ...event, label: localizeChatRunNotice({ message: event.label ?? '', t }) };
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
