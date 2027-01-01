import { displayName as resolveDisplayName } from '../../../shared/api/addon-display-name.js';
import { readAgentPluginChatState } from "@jini-ai/chat/react";
import { redactUserText } from "@jini-ai/chat";
import { redactKeepingSafeIds, postGuardName, browserHandoffStateSchema } from "@open-marketing/contracts";
import type { ChatTextRedactor } from "@open-marketing/contracts";
import type { AgentEvent, ChatTransport, ChatRunStatus } from "@jini-ai/chat";
import { excludedAgentPluginLimit, cliFailureSchema, modelFailureSchema, serviceFailureSchema, chatAttachmentsSchema, chatMaxImages, chatMessageSchema, idSchema, epochSchema, parseBoundary } from "@open-marketing/contracts";
import type { ChatFailure, ChatMessage, Outcome } from "@open-marketing/contracts";
import type { StudioApiPort, StudioPayload, StudioRun } from "../../../shared/api/index.js";
import { isSafeUiValue } from "../../../shared/api/index.js";
import { replyLengthSchema, screenEngineRunSchema } from "@open-marketing/contracts";
import type { AssistantRunRequest } from "@open-marketing/contracts";
import type { StudioRuntime } from "../../../shared/api/index.js";
import { composerPrompt } from './composer-context.js';
import { failureDetailSeparator, unconfirmedStartNotice } from './localized-transport.js';
import { type ChatState, type ActiveRun } from './session-types.js';

/** Observation backstop for a run reattached without a receipt; the server's own deadline decides the run. */
export const reattachObservationMs = 3600000;
/** A Studio hint, never an inference deadline or permission to repeat a tool call. */
export const noProgressMs = 60_000;
/** The agent run has ended, but a tool call or queued job from it may already have reached a vendor. */
export const runStoppedNotice = 'This run stopped before it finished. Anything it already started may still have gone through, so check Activity before you send a message to try again.';
export const runInterruptedNotice = 'This response was interrupted. Check Activity before trying again.';
export type StartResult = Awaited<ReturnType<StudioApiPort['start']>>;

export function unconfirmedStart({ result }: { result?: StartResult }): StartResult {
  const diagnostic = result?.ok === false ? result.error : undefined;
  const error = diagnostic ? { ...diagnostic, message: unconfirmedStartNotice + ' ' + diagnostic.message }
    : { code: 'unavailable' as const, message: unconfirmedStartNotice, retryable: false };
  return { ok: false, acceptanceUnknown: true, error };
}

export type ReplyLength = NonNullable<AssistantRunRequest['replyLength']>;

export function composerTurn(input: Parameters<ChatTransport['startRun']>[0]) {
  const attachments = chatAttachmentsSchema.safeParse(input.attachments ?? []);
  if (!attachments.success) throw new Error('Invalid attachment.');
  if (attachments.data.filter(ref => ref.kind === 'image').length > chatMaxImages) {
    throw new Error('Send at most 100 images per turn. Remove an image and try again.');
  }
  const message = input.history.findLast(item => item.role === 'user');
  const text = composerPrompt({ text: message?.content ?? '', context: input.context, folders: message?.folders });
  const replyLength = replyLengthSchema.safeParse(input.context?.replyLength).data;
  const screenEngine = screenEngineRunSchema.safeParse(input.context?.screenEngine).data;
  return { text, watchText: message?.content, displayId: message?.id, attachments: attachments.data, signal: input.signal, replyLength, screenEngine };
}
export const transcriptLimit = 200;
export const startingNotice = 'Still starting… Checking saved chat for your message.';
export const SECRET_REFUSAL = 'This looks like a key or token, so it was not sent. Your draft is still here. Ask me for the connection card to save it.';
export function validReceipt(receipt: StudioRun): boolean { return isSafeUiValue({ value: receipt, maxCharacters: 4096 }) && idSchema.safeParse(receipt.runId).success && epochSchema.safeParse(receipt.expiresAt).success && ["requested", "pending"].includes(receipt.status); }
/** Append/replace a full shared ChatMessage, bounded to the latest 200 messages. */
export function mergeMessage(required: { messages: readonly ChatMessage[]; message: ChatMessage }): readonly ChatMessage[] {
  const previous = required.messages.findIndex(message => message.id === required.message.id);
  if (previous === -1) return [...required.messages, required.message].slice(-transcriptLimit);
  return required.messages.map((message, index) => index === previous ? required.message : message);
}
/** A bind frame can arrive while start awaits I/O; headless starts have no binding to compare. */
export function matchingFrontendReceipt(required: { binding: { runId: string } | null; receipt: StudioRun }): boolean {
  return required.binding === null || required.binding.runId === required.receipt.runId;
}
/** Only a byte-identical known event is a replay; new identities must be contiguous and scoped. */
export function eventCursor(required: { event: import('@open-marketing/contracts').RunEvent; run: ActiveRun; signature: string }): Outcome<'new' | 'duplicate'> {
 const { event, run, signature } = required;
 if (event.runId !== run.receipt.runId) return eventFailure({ message: 'Event scope or replay mismatch.' });
 const previous = run.seen.get(event.eventId);
 if (previous !== undefined) {
  if (previous !== signature) return eventFailure({ message: 'Event scope or replay mismatch.' });
  return { ok: true, value: 'duplicate' };
 }
 if (event.sequence !== run.sequence + 1) return eventFailure({ message: 'Event cursor gap rejected.' });
 if (tracingChanged({ event, run })) return eventFailure({ message: 'Event tracing identity changed.' });
 return { ok: true, value: 'new' };
}
export function tracingChanged(required: { event: import('@open-marketing/contracts').RunEvent; run: ActiveRun }): boolean {
 return (required.run.correlationId !== undefined && required.run.correlationId !== required.event.correlationId)
  || (required.run.traceId !== undefined && required.run.traceId !== required.event.traceId);
}
export function eventFailure(required: { message: string }): Outcome<never> { return { ok: false, error: { code: 'protocol_mismatch', message: required.message, retryable: false } }; }
/** Count retained unique events only. Duplicate deliveries consume neither count nor byte allowance. */
export function retainEvent(required: { event: import('@open-marketing/contracts').RunEvent; run: ActiveRun }): Outcome<'new' | 'duplicate'> {
 const signature = JSON.stringify(required.event);
 const cursor = eventCursor({ ...required, signature });
 if (!cursor.ok || cursor.value === 'duplicate') return cursor;
 const bytes = new TextEncoder().encode(signature).length;
 if (required.run.count + 1 > 8192 || required.run.bytes + bytes > 2097152) return eventFailure({ message: 'Event limit reached. Reconnect with the server to reconcile.' });
 required.run.count++; required.run.bytes += bytes;
 required.run.correlationId = required.event.correlationId; required.run.traceId = required.event.traceId;
 required.run.seen.set(required.event.eventId, signature); required.run.sequence = required.event.sequence;
 return cursor;
}
/** How a run the server ended over the frontend connection reads. A failure with a readable reason goes on
 * the reply; without one the footer alone says the run stopped. */
export function voidedRun({ status, failure }: { status: 'cancelled' | 'interrupted'; failure?: ChatFailure }): { patch: Partial<ChatState>; footerOnly: boolean } {
  if (status === 'cancelled') return { patch: { status: 'cancelled', notice: runStoppedNotice, turnOutcome: undefined }, footerOnly: false };
  if (!failure) return { patch: { status: 'unavailable', notice: runStoppedNotice, turnOutcome: { kind: 'failed' } }, footerOnly: true };
  const payload = { code: 'unavailable' as const, ...failure };
  const notice = failureNotice({ payload });
  return { patch: { status: 'unavailable', notice, turnOutcome: failedOutcome({ payload }) },
    footerOnly: !notice.includes(failureDetailSeparator) || !readableFailure({ notice }) };
}
function failedOutcome({ payload }: { payload: unknown }): NonNullable<ChatState['turnOutcome']> {
  const service = serviceFailureSchema.safeParse(cliFailureSchema.safeParse(payload).data?.category).data;
  return { kind: 'failed', ...(service ? { service } : {}) };
}
export function finishEvent(required: { kind: string; payload: import('@open-marketing/contracts').RunEvent['payload']; update: (patch: Partial<ChatState>) => void }): boolean {
  if (required.kind === "ended") { required.update({ status: "complete", notice: "Response complete. No action result is implied by an approval." }); return false; }
  if (required.kind === "cancelled") { required.update({ status: "cancelled", notice: "Server reported cancellation.", mcpSurfaces: [] }); return false; }
  if (required.kind === "error") {
    const service = serviceFailureSchema.safeParse(cliFailureSchema.safeParse(required.payload).data?.category).data;
    required.update({ status: "unavailable", notice: failureNotice({ payload: required.payload }), ...(service ? { turnOutcome: { kind: 'failed' as const, service } } : {}) });
    return false;
  }
  return true;
}

/** Anything the owner could act on besides assistant prose: navigation, cards, surfaces or a saved reply. */
export function turnShown(required: { run: ActiveRun; state: ChatState }): boolean {
  const { run, state } = required;
  return run.navigated === true || run.cardIds.size > 0
    || state.surfaces.some(surface => surface.runId === run.receipt.runId) || (state.mcpSurfaces?.length ?? 0) > 0
    || state.messages.some(message => message.role === 'assistant' && (message.text.trim().length > 0 || (message.attachments?.length ?? 0) > 0)
      && (message.id === run.receipt.runId + '-reply' || message.runId === run.receipt.runId));
}

/** Tool activity alone is not a reply: a completed turn needs rendered text, a surface or a card.
 * Plugin-usage bookkeeping rides every turn, so it never counts as assistant output. */
export function settledTurnOutcome(required: { status: ChatState['status']; events: readonly AgentEvent[]; shown?: boolean; current?: ChatState['turnOutcome'] }): ChatState['turnOutcome'] {
  if (required.status === 'unavailable') return required.current ?? { kind: 'failed' };
  if (required.status !== 'complete') return undefined;
  const answered = required.shown || required.events.some(event =>
    (event.kind === 'ext' && event.name !== 'agent_plugins') || (event.kind === 'text' && event.text.trim().length > 0));
  return answered ? undefined : { kind: 'empty' };
}

/** Jini's text boundary, keeping readable prefixed IDs that its entropy rule would strip. */
export const redactChatText: ChatTextRedactor = (required, optional) => redactKeepingSafeIds({ text: required.text, redact: redactUserText }, optional);

/** Outgoing message boundary excludes recognizable credentials before optimistic transcript insertion. */
export function prepareMessage(required: { text: string; id: string }): Outcome<ChatMessage> {
  const parsed = parseBoundary({ schema: chatMessageSchema, input: { id: required.id, role: "user", text: required.text.trim() } });
  if (!parsed.ok || !parsed.value.text) return { ok: false, error: { code: "invalid_input", message: "Enter a message of at most 65,536 characters.", retryable: false } };
  if (!isSafeUiValue({ value: parsed.value, maxCharacters: 65536 })) return { ok: false, error: { code: "invalid_input", message: "Message rejected: keep credentials out of chat.", retryable: false } };
  return parsed;
}

/** An unchanged message keeps what the person typed apart from the composer's hints. */
export function afterSecuring<Input extends { text: string; watchText?: string }>(required: { input: Input; text: string }): Input {
  return required.text === required.input.text ? required.input : { ...required.input, text: required.text, watchText: required.text };
}

/** The person's own words, only when the sent text also carries composer hints. */
export function typedText(required: { text: string; watchText?: string }): string | undefined {
  if (required.watchText === undefined || required.watchText === required.text) return undefined;
  return redactChatText({ text: required.watchText }).text.trim() || undefined;
}

/** Jini owns the browser preference. Forward only valid IDs for the selected conversation. */
export function excludedPlugins({ conversationId, storage }: { conversationId?: string; storage?: StudioRuntime['draftStorage'] }): string[] | undefined {
  if (!conversationId) return;
  const { excluded } = readAgentPluginChatState({ conversationId }, { storage });
  const recent = [...new Set(excluded)].filter(id => idSchema.safeParse(id).success).slice(-excludedAgentPluginLimit);
  return recent.length ? recent : undefined;
}

/** Pure display translation; authority remains in the validated OM payload/session. */
export function displayPayload(required: { payload: StudioPayload; state: ChatState }): AgentEvent | null {
  const p = required.payload;
  switch (p.type) {
    case 'text_delta': return { kind: 'text', text: p.text };
    case 'message': return displayAssistantMessage({ message: p.message, messages: required.state.messages });
    case 'tool_requested': return displayToolRequest(p);
    case 'tool_result': return displayToolResult(p);
    case 'confirmation_resolved': return p.status === 'cancelled' ? { kind: 'tool_result', toolUseId: p.operationId, content: 'Cancelled', isError: true } : null;
    case 'agent_plugins': return pluginUsageEvent({ payload: p, expectedConversation: required.state.conversationId });
    default:
      void (p satisfies Extract<StudioPayload, { type: 'confirmation' | 'a2ui' | 'navigation' | 'status' }>);
      return null;
  }
}
function displayAssistantMessage({ message, messages }: { message: ChatMessage; messages: ChatState['messages'] }): AgentEvent | null {
  if (message.role !== 'assistant') return null;
  const previous = messages.find(entry => entry.id === message.id);
  return { kind: 'text', text: message.text.slice(previous?.text.length ?? 0) };
}

function displayToolRequest({ call, displayName }: Extract<StudioPayload, { type: 'tool_requested' }>): AgentEvent | null {
  if (call.name === postGuardName) return null;
  const id = call.name.replace(/^(?:om_|mcp_[a-f0-9]{8,}_)/u, '');
  const title = displayName || (id !== call.name ? resolveDisplayName({ id }) : undefined);
  return { kind: 'tool_use', id: call.operationId, name: title ?? call.name, input: call.input, ...(title ? { title } : {}) };
}

function displayToolResult({ result, operationId }: Extract<StudioPayload, { type: 'tool_result' }>): AgentEvent | null {
  if (result.status === 'completed') return { kind: 'tool_result', toolUseId: operationId, content: JSON.stringify(result.output), isError: false };
  if (result.status === 'failed' || result.status === 'unknown') return { kind: 'tool_result', toolUseId: operationId, content: result.error.message, isError: true };
  return null;
}

export function displayBrowserHandoff({ payload, tools }: { payload: StudioPayload; tools: ChatState['tools'] }): AgentEvent | null {
  if (payload.type !== 'tool_result' || payload.result.status !== 'completed') return null;
  const tool = tools.find(entry => entry.operationId === payload.operationId);
  if (tool?.name !== 'om_browser_handoff') return null;
  const handoff = browserHandoffStateSchema.safeParse(payload.result.output).data;
  return handoff?.state === 'waiting_for_user' ? { kind: 'ext', name: 'om.browser-handoff', data: handoff } : null;
}

export function pluginUsageEvent(required: { payload: Extract<StudioPayload, { type: 'agent_plugins' }>; expectedConversation: string | null }): AgentEvent | null {
  if (!required.expectedConversation) return null;
  const { conversationId, state, plugins } = required.payload;
  if (conversationId !== required.expectedConversation) throw new Error('Plugin usage conversation mismatch');
  return { kind: 'ext', name: 'agent_plugins', data: { conversationId, state, plugins } };
}
export function displayStatus(required: { status: ChatState['status'] }): ChatRunStatus | null {
  switch (required.status) {
    case 'starting': return 'queued';
    case 'running': case 'cancelling': return 'running';
    case 'complete': return 'succeeded';
    case 'cancelled': return 'canceled';
    case 'expired': case 'unavailable': return 'failed';
    case 'idle': return null;
    default: { const exhaustive: never = required.status; return exhaustive; }
  }
}

/** Fixed categories only: error messages can quote reply text, so they never reach diagnostics. */
export function safeFailureCode(required: { error: unknown }): string {
 if (!(required.error instanceof Error)) return 'non_error';
 const reactError = /React error #(\d+)/.exec(required.error.message)?.[1];
 if (reactError) return 'react_error_' + reactError;
 return /^[A-Za-z]{1,40}$/.test(required.error.name) ? required.error.name : 'error';
}

const redactionMarker = /\[REDACTED(?::[a-z_]+)?\]/giu;
/** A detail that redaction removed entirely says less than the card's own plain sentence. */
export function readableFailure({ notice }: { notice: string }): boolean {
  const at = notice.indexOf(failureDetailSeparator);
  return at < 0 || /[\p{L}\p{N}]/u.test(notice.slice(at + failureDetailSeparator.length).replace(redactionMarker, ''));
}

/** Jini reads an `agent_error` status on a failed reply as its cause. */
export function failureReplyEvent({ notice }: { notice: string }): Extract<AgentEvent, { kind: 'status' }> {
  return { kind: 'status', code: 'agent_error', label: notice };
}

/** Keep the existing guidance and append the bounded diagnostic from the terminal event. */
export function failureNotice(required: { payload: unknown }): string {
 const failure = cliFailureSchema.safeParse(required.payload);
 const notices = {
  missing_executable: 'The selected CLI executable is unavailable. Rescan runtimes after installing it.',
  login_required: 'The selected CLI needs sign-in. Sign in with that CLI in your terminal.',
  unsupported_policy: 'The selected CLI cannot enforce this run’s required tool limits.',
  unsupported_model: 'The selected CLI model or reasoning effort is no longer supported. Select it again.',
  bridge_failed: 'The OM tool bridge could not be prepared. Inference was not started.',
  timeout: 'The CLI run reached its deadline and was stopped. Outcomes are unconfirmed.',
  cancelled: 'The CLI run was cancelled.',
  cli_failed: 'The selected CLI stopped before finishing. Check Activity before trying again. No other runtime was used.',
  AGENT_AUTH_REQUIRED: 'The selected AI needs sign-in or a valid API key.',
  RATE_LIMITED: 'The selected AI has reached its usage limit. Try again later or choose another AI.',
  UPSTREAM_UNAVAILABLE: 'The selected AI service is overloaded or unavailable. Try again in a moment.',
 };
 const sentence = failure.success ? notices[failure.data.category] : runInterruptedNotice;
 const detail = failure.success ? failure.data.detail : modelFailureSchema.safeParse(required.payload).data?.detail;
 return detail ? sentence + failureDetailSeparator + detail : sentence;
}
