import { expect, it, vi } from 'vitest';
import type { AgentEvent } from '@jini-ai/chat';
import {
  a2uiSurfacePayloadSchema, agentPluginsPayloadSchema, assistantSettingsStatusSchema, chatMessageSchema,
  cliFailureSchema, conversationSummarySchema, runEventSchema, type ChatMessage, type CliFailure, type RunEvent,
} from '@open-marketing/contracts';
import {
  displayPayload, displayStatus, eventCursor, eventFailure, failureNotice, finishEvent, isActive,
  matchingFrontendReceipt, mergeMessage, newestConversation, pluginUsageEvent, prepareMessage, retainEvent,
  runtimeSelectionSettings, safeFailureCode, settledTurnOutcome, tracingChanged, validReceipt, type ChatState,
} from '../src/features/chat-run/model/session.js';
import type { StudioPayload, StudioRun } from '../src/shared/api/index.js';
import { parseStudioEvent } from '../src/shared/api/validation.js';
import { localizeChatRunNotice } from '../src/features/chat-run/model/localized-transport.js';
import { chatRunDictionaries } from '../src/features/chat-run/chat-run-i18n.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';

const conversation = conversationSummarySchema.parse({
  conversationId: 'chat-saved', title: 'Campaign review', createdAt: 1000, updatedAt: 2000,
});
const receipt: StudioRun = { runId: 'run-original', status: 'pending', expiresAt: 61000 };
const event = runEventSchema.parse({
  protocolVersion: 1, eventId: 'event-1', runId: receipt.runId, sequence: 1,
  correlationId: 'correlation', traceId: 'trace', kind: 'delta', payload: { type: 'text_delta', text: 'Café' },
});
const state: ChatState = {
  transcriptVersion: 2, surfaces: [], mcpSurfaces: [], messages: [{ id: 'reply', role: 'assistant', text: 'Start' }],
  cards: [], status: 'running', notice: 'Receiving a response…', navigation: null, conversationId: conversation.conversationId,
  activeConversation: conversation, conversations: [conversation], historyStatus: 'ready', settings: null, settingsPending: false,
  mode: 'model', tools: [],
};
const interruption = 'This response was interrupted. Check Activity before trying again.';

function retained(overrides: Partial<Parameters<typeof retainEvent>[0]['run']> = {}) {
  return { receipt, controller: testRuntime().runtime.abort(), timer: null, count: 0, bytes: 0,
    sequence: 0, cardIds: new Set<string>(), seen: new Map<string, string>(), ...overrides };
}

function mismatch({ message }: { message: string }) {
  return { ok: false, error: { code: 'protocol_mismatch', message, retryable: false } };
}

it.each([
  ['idle', null, false], ['starting', 'queued', true], ['running', 'running', true],
  ['cancelling', 'running', true], ['cancelled', 'canceled', false], ['expired', 'failed', false],
  ['complete', 'succeeded', false], ['unavailable', 'failed', false],
] as const)('maps %s to display status %s and active=%s', (status, display, active) => {
  expect(displayStatus({ status })).toBe(display);
  expect(isActive({ status })).toBe(active);
});

it.each([
  [undefined, 'non_error'], ['React error #185', 'non_error'],
  [new Error('Minified React error #185; reply text'), 'react_error_185'],
  [new TypeError('private reply text'), 'TypeError'],
  [Object.assign(new Error(), { name: 'Sensitive-185' }), 'error'],
  [Object.assign(new Error(), { name: 'X'.repeat(41) }), 'error'],
] as const)('reduces a diagnostic to fixed code %s → %s', (error, code) => {
  expect(safeFailureCode({ error })).toBe(code);
});

it.each([
  { label: 'same timestamp', cached: { ...conversation, title: 'Renamed chat' }, title: 'Renamed chat' },
  { label: 'newer cached title', cached: { ...conversation, title: 'Renamed chat', updatedAt: 3000 }, title: 'Renamed chat' },
  { label: 'older cached title', cached: { ...conversation, title: 'Older chat', updatedAt: 1000 }, title: 'Campaign review' },
  { label: 'placeholder', cached: { ...conversation, title: 'New chat', updatedAt: 3000 }, title: 'Campaign review' },
  { label: 'no cached title', cached: null, title: 'Campaign review' },
])('selects the correct conversation summary with $label', ({ cached, title }) => {
  expect(newestConversation({ cached, incoming: conversation })).toBe(title === 'Renamed chat' ? cached : conversation);
});

it('replaces a full message in place and bounds appends to the latest 200', () => {
  const messages = Array.from({ length: 200 }, (_, index) =>
    chatMessageSchema.parse({ id: 'message-' + index, role: 'assistant', text: 'Message ' + index }));
  const revised: ChatMessage = { ...messages[0], text: 'Updated reply' };
  expect(mergeMessage({ messages, message: revised })).toEqual([revised, ...messages.slice(1)]);
  const next: ChatMessage = { id: 'message-200', role: 'user', text: 'Latest question' };
  expect(mergeMessage({ messages, message: next })).toEqual([...messages.slice(1), next]);
  expect(messages[0].text).toBe('Message 0');
});

it.each([
  { label: 'pending', value: receipt, valid: true },
  { label: 'requested', value: { ...receipt, status: 'requested' }, valid: true },
  { label: 'empty run ID', value: { ...receipt, runId: '' }, valid: false },
  { label: 'negative expiry', value: { ...receipt, expiresAt: -1 }, valid: false },
  { label: 'invalid transport status', value: { ...receipt, status: 'complete' }, valid: false },
  { label: 'credential in transport receipt', value: { ...receipt, conversationId: 'Bearer confidential-value' }, valid: false },
])('validates a $label receipt before use', ({ value, valid }) => {
  // Transport input can violate the port type at runtime.
  expect(validReceipt(value as StudioRun)).toBe(valid);
});

it.each([
  { binding: null, matches: true }, { binding: { runId: receipt.runId }, matches: true },
  { binding: { runId: 'foreign' }, matches: false },
])('compares frontend binding $binding to the server receipt', ({ binding, matches }) => {
  expect(matchingFrontendReceipt({ binding, receipt })).toBe(matches);
});

it('applies a permission patch and sends only the selected native browser toggle', () => {
  const status = assistantSettingsStatusSchema.parse({ ready: true, status: 'ready', settings: {
    mode: 'cli', runtimeId: 'fixture', provider: 'fixture', model: 'standard', connectionId: null,
    fullCliAccess: false, nativeBrowserExtensions: { previous: true },
  } });
  expect(runtimeSelectionSettings({ status, selection: { cliPermissions: { fullCliAccess: true } } }))
    .toStrictEqual({ ...status.settings, fullCliAccess: true });
  expect(runtimeSelectionSettings({ status, selection: { nativeBrowserExtension: { runtimeId: 'fixture', enabled: false } } }))
    .toStrictEqual({ ...status.settings, nativeBrowserExtensions: { fixture: false } });
});

it('uses the current CLI identity for effort-only picks and rejects unavailable choices', () => {
  const status = assistantSettingsStatusSchema.parse({ ready: true, status: 'ready',
    settings: { mode: 'cli', runtimeId: 'fixture', provider: 'fixture', model: 'standard', connectionId: null },
    runtimes: [{ id: 'cli:fixture', runtimeId: 'fixture', provider: 'fixture', name: 'Fixture CLI', mode: 'cli',
      available: true, authStatus: 'ok', models: [{ id: 'standard', label: 'Standard' }], reasoningOptions: [{ id: 'high', label: 'High' }] }],
  });
  expect(runtimeSelectionSettings({ status, selection: { effort: 'high' } })).toStrictEqual({ ...status.settings, effort: 'high' });
  expect(runtimeSelectionSettings({ status, selection: { effort: 'unsupported' } })).toBeNull();
  expect(runtimeSelectionSettings({ status, selection: { provider: 'cli:fixture', model: 'removed' } })).toBeNull();
});

it('keeps the current model connection when changing its model and handles a providerless sandbox', () => {
  const status = assistantSettingsStatusSchema.parse({ ready: true, status: 'ready',
    settings: { mode: 'model', provider: 'fixture', model: 'standard', connectionId: 'saved-connection' },
    runtimes: [{ id: 'fixture', runtimeId: 'fixture', provider: 'fixture', name: 'Fixture API', mode: 'model',
      available: true, authStatus: 'ok', models: [{ id: 'standard', label: 'Standard' }, { id: 'small', label: 'Small' }], reasoningOptions: [] }],
  });
  expect(runtimeSelectionSettings({ status, selection: { provider: 'fixture', model: 'small' } }))
    .toStrictEqual({ ...status.settings, model: 'small' });
  expect(runtimeSelectionSettings({ status: { ready: true, status: 'sandbox', settings: { mode: 'sandbox', model: 'sample', connectionId: null } },
    selection: { effort: 'high' } })).toBeNull();
});

it('records exact event identity and UTF-8 bytes once for a replay', () => {
  const run = retained();
  const signature = JSON.stringify(event);
  const bytes = Buffer.byteLength(signature, 'utf8');
  expect(retainEvent({ event, run })).toEqual({ ok: true, value: 'new' });
  expect(retainEvent({ event, run })).toEqual({ ok: true, value: 'duplicate' });
  expect(run).toMatchObject({ count: 1, bytes, sequence: 1, traceId: 'trace', correlationId: 'correlation',
    seen: new Map([[event.eventId, signature]]) });
});

it.each([
  { label: 'foreign run', next: { runId: 'foreign', sequence: 2 }, message: 'Event scope or replay mismatch.' },
  { label: 'altered replay', next: { payload: { type: 'text_delta', text: 'changed' } }, message: 'Event scope or replay mismatch.' },
  { label: 'sequence gap', next: { eventId: 'next', sequence: 3 }, message: 'Event cursor gap rejected.' },
  { label: 'shifted trace identity', next: { eventId: 'next', sequence: 2, traceId: 'shifted' }, message: 'Event tracing identity changed.' },
])('rejects a $label without advancing the retained cursor', ({ next, message }) => {
  const run = retained();
  expect(retainEvent({ event, run })).toEqual({ ok: true, value: 'new' });
  const value: RunEvent = { ...event, ...next };
  expect(eventCursor({ event: value, run, signature: JSON.stringify(value) })).toEqual(mismatch({ message }));
  expect(retainEvent({ event: value, run })).toEqual(mismatch({ message }));
  expect(run).toMatchObject({ sequence: 1, count: 1, seen: new Map([[event.eventId, JSON.stringify(event)]]) });
});

it.each([
  { label: 'count', count: 8192, bytes: 0 },
  { label: 'byte', count: 0, bytes: 2097152 - Buffer.byteLength(JSON.stringify(event)) + 1 },
])('rejects the first event past the $label cap without mutating retention', ({ count, bytes }) => {
  const run = retained({ count, bytes });
  expect(retainEvent({ event, run })).toEqual(mismatch({ message: 'Event limit reached. Reconnect with the server to reconcile.' }));
  expect(run).toMatchObject({ count, bytes, sequence: 0, seen: new Map() });
  expect(run.traceId).toBeUndefined();
  expect(run.correlationId).toBeUndefined();
});

it('retains an event at exactly both limits and still accepts its replay', () => {
  const run = retained({ count: 8191, bytes: 2097152 - Buffer.byteLength(JSON.stringify(event)) });
  expect(retainEvent({ event, run })).toEqual({ ok: true, value: 'new' });
  expect(retainEvent({ event, run })).toEqual({ ok: true, value: 'duplicate' });
  expect(run).toMatchObject({ count: 8192, bytes: 2097152, sequence: 1 });
});

it('pins both tracing identities only after a prior event supplies them', () => {
  expect(tracingChanged({ event, run: retained() })).toBe(false);
  expect(tracingChanged({ event, run: retained({ correlationId: 'correlation', traceId: 'trace' }) })).toBe(false);
  expect(tracingChanged({ event, run: retained({ correlationId: 'different', traceId: 'trace' }) })).toBe(true);
  expect(tracingChanged({ event, run: retained({ correlationId: 'correlation', traceId: 'different' }) })).toBe(true);
  expect(eventFailure({ message: 'Event cursor gap rejected.' })).toStrictEqual(mismatch({ message: 'Event cursor gap rejected.' }));
});

it.each([
  { kind: 'ended', patch: { status: 'complete', notice: 'Response complete. No action result is implied by an approval.' } },
  { kind: 'cancelled', patch: { status: 'cancelled', notice: 'Server reported cancellation.', mcpSurfaces: [] } },
  { kind: 'error', patch: { status: 'unavailable', notice: interruption } },
])('stops observation with the exact $kind terminal patch', ({ kind, patch }) => {
  const update = vi.fn<(patch: Partial<ChatState>) => void>();
  expect(finishEvent({ kind, payload: {}, update })).toBe(false);
  expect(update).toHaveBeenCalledExactlyOnceWith(patch);
});

it('continues observation on a nonterminal event without updating status', () => {
  const update = vi.fn();
  expect(finishEvent({ kind: 'delta', payload: event.payload, update })).toBe(true);
  expect(update).not.toHaveBeenCalled();
});

const textEvent = ({ text }: { text: string }): AgentEvent => ({ kind: 'text', text });
const toolEvent = (): AgentEvent => ({ kind: 'tool_use', id: 'tool', name: 'om_brand_get', input: {} });
const extEvent = ({ name }: { name: string }): AgentEvent => ({ kind: 'ext', name, data: { id: 'card' } });
it.each([
  { label: 'a reply', status: 'complete', events: [textEvent({ text: 'Done.' })], shown: false, outcome: undefined },
  { label: 'no output', status: 'complete', events: [], shown: false, outcome: { kind: 'empty' } },
  { label: 'whitespace only', status: 'complete', events: [textEvent({ text: '  ' })], shown: false, outcome: { kind: 'empty' } },
  { label: 'tool activity without a reply', status: 'complete', events: [toolEvent()], shown: false, outcome: { kind: 'empty' } },
  { label: 'plugin bookkeeping only', status: 'complete', events: [extEvent({ name: 'agent_plugins' })], shown: false, outcome: { kind: 'empty' } },
  { label: 'a rendered surface', status: 'complete', events: [extEvent({ name: 'om.approval' })], shown: false, outcome: undefined },
  { label: 'a pending card or navigation', status: 'complete', events: [], shown: true, outcome: undefined },
  { label: 'a runtime error', status: 'unavailable', events: [], shown: false, outcome: { kind: 'failed' } },
  { label: 'a cancelled run', status: 'cancelled', events: [], shown: false, outcome: undefined },
] as const)('settles $label as $outcome', ({ status, events, shown, outcome }) => {
  expect(settledTurnOutcome({ status, events, shown })).toEqual(outcome);
});

it('trims safe outgoing text without changing its identity', () => {
  expect(prepareMessage({ id: 'question', text: '  Review the campaign.\n' }))
    .toStrictEqual({ ok: true, value: { id: 'question', role: 'user', text: 'Review the campaign.' } });
});

it.each([
  { id: 'question', text: ' \n ', message: 'Enter a message of at most 65,536 characters.' },
  { id: 'question', text: 'a'.repeat(65537), message: 'Enter a message of at most 65,536 characters.' },
  { id: 'question', text: 'Bearer confidential-value', message: 'Message rejected: keep credentials out of chat.' },
])('rejects invalid outgoing text with "$message"', ({ id, text, message }) => {
  expect(prepareMessage({ id, text })).toStrictEqual({ ok: false, error: { code: 'invalid_input', message, retryable: false } });
});

const card = sampleCards({ clock: testRuntime().runtime.clock })[0];
const call = { name: 'om_brand_get', operationId: 'operation', input: {} };
const usage = agentPluginsPayloadSchema.parse({ type: 'agent_plugins', conversationId: conversation.conversationId,
  state: { decision: null, excluded: [] }, plugins: [{ id: 'guide', name: 'Fixture guide' }] });
const expectedUsage = { kind: 'ext', name: 'agent_plugins',
  data: { conversationId: conversation.conversationId, state: { decision: null, excluded: [] }, plugins: [{ id: 'guide', name: 'Fixture guide' }] } };

const displayCases = [
  { label: 'a text delta', payload: { type: 'text_delta', text: ' continuation' }, display: { kind: 'text', text: ' continuation' } },
  { label: 'just the unseen suffix', payload: { type: 'message', message: { id: 'reply', role: 'assistant', text: 'Start and finish' } }, display: { kind: 'text', text: ' and finish' } },
  { label: 'a new assistant message in full', payload: { type: 'message', message: { id: 'new-reply', role: 'assistant', text: 'New answer' } }, display: { kind: 'text', text: 'New answer' } },
  { label: 'no user message emission', payload: { type: 'message', message: { id: 'user', role: 'user', text: 'Question' } }, display: null },
  { label: 'the friendly tool title and exact arguments', payload: { type: 'tool_requested', call }, display: { kind: 'tool_use', id: 'operation', name: 'Brand Get', input: {}, title: 'Brand Get' } },
  { label: 'a plugin display name instead of its catalog ID', payload: { type: 'tool_requested',
    call: { ...call, name: 'mcp_d0866ce44d127dc9_spreadsheet_tables' }, displayName: 'Spreadsheets' },
    display: { kind: 'tool_use', id: 'operation', name: 'Spreadsheets', input: {}, title: 'Spreadsheets' } },
  { label: 'a completed tool result', payload: { type: 'tool_result', operationId: 'operation', result: { status: 'completed', output: { revision: 7 } } },
    display: { kind: 'tool_result', toolUseId: 'operation', content: '{"revision":7}', isError: false } },
  { label: 'a failed tool result', payload: { type: 'tool_result', operationId: 'operation',
    result: { status: 'failed', error: { code: 'invalid_input', message: 'The tool arguments need correction.' } } },
    display: { kind: 'tool_result', toolUseId: 'operation', content: 'The tool arguments need correction.', isError: true } },
  { label: 'an unknown tool result', payload: { type: 'tool_result', operationId: 'operation',
    result: { status: 'unknown', error: { code: 'unavailable', message: 'OM could not verify the outcome. Reconcile before retrying.' } } },
    display: { kind: 'tool_result', toolUseId: 'operation', content: 'OM could not verify the outcome. Reconcile before retrying.', isError: true } },
  { label: 'no result for a pending tool', payload: { type: 'tool_result', operationId: 'operation', result: { status: 'pending', operationId: 'operation', cardId: card.cardId } }, display: null },
  { label: 'a cancelled confirmation', payload: { type: 'confirmation_resolved', cardId: card.cardId, operationId: 'operation', status: 'cancelled' },
    display: { kind: 'tool_result', toolUseId: 'operation', content: 'Cancelled', isError: true } },
  { label: 'no result for a completed confirmation', payload: { type: 'confirmation_resolved', cardId: card.cardId, operationId: 'operation', status: 'completed' }, display: null },
  { label: 'no confirmation card emission', payload: { type: 'confirmation', card }, display: null },
  { label: 'no surface emission', payload: a2uiSurfacePayloadSchema.parse({ type: 'a2ui', surfaceId: 'summary', invocationId: 'invoke',
    runId: receipt.runId, frontendSessionId: 'studio', version: 'v1.0', messages: [{ createSurface: { surfaceId: 'summary', catalogId: 'fixture' } }] }), display: null },
  { label: 'no navigation emission', payload: { type: 'navigation', action: { kind: 'navigate', actionId: 'navigate', target: 'campaigns' } }, display: null },
  { label: 'no agent status emission', payload: { type: 'status', text: 'Claims completion' }, display: null },
  { label: 'scoped Jini plugin usage', payload: usage, display: expectedUsage },
] satisfies { label: string; payload: StudioPayload; display: unknown }[];

it.each(displayCases)('translates the payload into $label', ({ payload, display }) => {
  expect(displayPayload({ payload, state })).toStrictEqual(display);
});

it('emits plugin usage only for the active conversation and rejects foreign usage', () => {
  expect(pluginUsageEvent({ payload: usage, expectedConversation: null })).toBeNull();
  expect(pluginUsageEvent({ payload: usage, expectedConversation: conversation.conversationId })).toStrictEqual(expectedUsage);
  expect(() => pluginUsageEvent({ payload: usage, expectedConversation: 'another-chat' })).toThrow('Plugin usage conversation mismatch');
});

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
} satisfies Record<CliFailure['category'], string>;

it.each(cliFailureSchema.shape.category.options)('uses the safe CLI notice for %s', category => {
  const payload = cliFailureSchema.parse({ code: 'unavailable', category, usage: { inputTokens: 10 } });
  expect(failureNotice({ payload })).toBe(notices[category]);
});

it('uses a generic interruption for an unrecognized failure and never echoes its message', () => {
  expect(failureNotice({ payload: { code: 'unavailable', category: 'unexpected', message: 'Raw CLI output' } })).toBe(interruption);
});

const failureDetails: { payload: Record<string, string> & { detail: string }; sentence: string }[] = [
  { payload: { code: 'unavailable', category: 'cli_failed', detail: 'Free usage limit reached for [REDACTED:exact_secret]' }, sentence: notices.cli_failed },
  { payload: { code: 'unavailable', detail: 'CSV too large (HTTP 413)' }, sentence: interruption },
];

it.each(failureDetails)('shows the error detail on its own line after the existing notice', ({ payload, sentence }) => {
  const runEvent = { ...event, kind: 'error', payload };
  const parsed = parseStudioEvent({ input: runEvent });
  expect(parsed).toEqual({ ok: true, value: { event: runEvent, payload: { type: 'status', text: '' } } });
  const patches: Partial<ChatState>[] = [];
  expect(finishEvent({ kind: runEvent.kind, payload, update(patch) { patches.push(patch); } })).toBe(false);
  const notice = sentence + '\nDetails: ' + payload.detail;
  expect(patches).toEqual([{ status: 'unavailable', notice }]);
  expect(localizeChatRunNotice({ message: notice, t: (key, vars) =>
    (chatRunDictionaries.es[key] ?? key).replace('{detail}', () => String(vars?.detail ?? '')) }))
    .toBe(sentence + '\nDetalles: ' + payload.detail);
});
