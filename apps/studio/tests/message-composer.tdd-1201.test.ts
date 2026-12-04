/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { boundedJsonSchema } from '@open-marketing/contracts';
import type { ToolResult } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { connectionKey, readMessageConnections } from '../src/pages/addons/model/message-composer.hooks.js';
import type { MessageConnection } from '../src/pages/addons/model/message-composer.hooks.js';
import { MessageComposer } from '../src/pages/addons/ui/MessageComposer.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

type Tool = NonNullable<StudioApiPort['tool']>;
type ToolOutcome = Awaited<ReturnType<Tool>>;
const connection: MessageConnection = { pluginId: 'fixture-messaging', connectionId: 'connection', accountId: 'account', channel: 'sms',
  inboundWebhookUrl: 'https://om.example.test/hooks/agent-plugins/fixture-messaging/connection/account' };
const second = { ...connection, connectionId: 'second', accountId: 'account-2', inboundWebhookUrl: null };
const recipient = '+15555550100';
const content = 'Pickup ready at the front desk.';
const purpose = 'pickup-notices';
const problem = { code: 'unavailable', retryable: true, message: 'Messaging fixture offline' } as const;
const invalid = 'Choose a contact and connection, then enter text, consent purpose and a whole-cent maximum.';
afterEach(cleanup);

function completed({ output }: { output: unknown }): ToolOutcome {
  return { ok: true, value: { status: 'completed', output: boundedJsonSchema.parse(output) } };
}
function fixture({ tool }: { tool: Tool }, overrides: Partial<StudioApiPort> = {}) {
  const host = testRuntime();
  const api = { ...createSampleStudioApi({ runtime: host.runtime }), tool, ...overrides };
  return { host, api, runtime: host.runtime };
}
function checkConnections(call: Parameters<Tool>[0]['call']) {
  expect([call.name, call.input]).toEqual(['om_message_connections', {}]);
}
function checkLookup(call: Parameters<Tool>[0]['call']) {
  expect([call.name, call.input]).toEqual(['om_contacts_resolve', { identifier: { kind: 'phone', raw: recipient } }]);
}
function checkPreview({ call, row = connection, text = content }: { call: Parameters<Tool>[0]['call']; row?: MessageConnection; text?: string }) {
  expect([call.name, call.input]).toEqual(['om_message_preview', { pluginId: row.pluginId, connectionId: row.connectionId, accountId: row.accountId, content: text }]);
}
function exactSend({ call, cents }: { call: Parameters<Tool>[0]['call']; cents: number }) {
  expect([call.name, call.input]).toEqual(['om_message_send', { operationId: call.operationId, pluginId: connection.pluginId, connectionId: connection.connectionId,
    accountId: connection.accountId, recipient, purpose, intent: 'transactional', message: { content }, maxCost: { currency: 'USD', minorUnits: cents } }]);
}
function change({ label, value }: { label: string; value: string }) {
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
}
function button({ name }: { name: string }) {
  return screen.getByRole<HTMLButtonElement>('button', { name });
}
async function draft() {
  change({ label: 'Contact phone', value: ` ${recipient} ` });
  fireEvent.click(button({ name: 'Find contact' }));
  expect((await screen.findByText('OM contact fixture-subject')).textContent).toBe('OM contact fixture-subject');
  change({ label: 'Message', value: content });
  change({ label: 'Consent purpose', value: ` ${purpose} ` });
  fireEvent.click(screen.getByRole('combobox', { name: 'Intent' }));
  fireEvent.click(await screen.findByRole('option', { name: 'Transactional' }));
  change({ label: 'Maximum cost (USD cents)', value: '25' });
}
function commonReads(call: Parameters<Tool>[0]['call']): ToolOutcome | null {
  if (call.name === 'om_contacts_resolve') { checkLookup(call); return completed({ output: { subjectId: 'fixture-subject' } }); }
  if (call.name === 'om_message_preview') { checkPreview({ call }); return completed({ output: { segments: 2 } }); }
  return null;
}

it('C1 parses messaging connections exactly and rejects invalid callback URLs and unbounded pages', async () => {
  let items: unknown[] = [];
  const ports = fixture({ tool: async ({ call }) => { checkConnections(call); return completed({ output: { items } }); } });
  expect(await readMessageConnections(ports)).toEqual({ ok: true, value: [] });
  items = [connection, second];
  expect(await readMessageConnections(ports)).toEqual({ ok: true, value: [connection, second] });
  for (const invalidItems of [[{ ...connection, inboundWebhookUrl: 'http://insecure.example/hook' }], Array.from({ length: 101 }, () => second)]) {
    items = invalidItems;
    expect(await readMessageConnections(ports)).toEqual({ ok: false, error: {
      code: 'unavailable', message: 'Messaging connections response invalid.', retryable: false,
    } });
  }
});

it('C2 reports remote rejection or incomplete reads and permits a valid second read', async () => {
  const failure = { ok: false, error: problem } as const;
  const pending = { ok: true, value: { status: 'pending', operationId: 'pending-read' } } as const;
  let response: ToolOutcome | Error = failure;
  const ports = fixture({ tool: async ({ call }) => {
    checkConnections(call);
    if (response instanceof Error) throw response;
    return response;
  } });
  for (const [outcome, message] of [[failure, problem.message], [pending, 'Messaging read unavailable.'], [new Error('socket reset'), 'Messaging read unavailable.']] as const) {
    response = outcome;
    expect(await readMessageConnections(ports)).toEqual({ ok: false, error: { code: 'unavailable', message, retryable: false } });
  }
  response = completed({ output: { items: [second] } });
  expect(await readMessageConnections(ports)).toEqual({ ok: true, value: [second] });
});

it('C3 aborts a hung connection read at 25 seconds and leaves a second read usable', async () => {
  let expired: AbortSignal | undefined;
  const ports = fixture({ tool: ({ call, signal }) => {
    checkConnections(call);
    if (expired) return Promise.resolve(completed({ output: { items: [connection] } }));
    expired = signal;
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Connection read timeout', 'AbortError')), { once: true }));
  } });
  const pending = readMessageConnections(ports);
  ports.host.advance({ ms: 24999 });
  expect(expired?.aborted).toBe(false);
  ports.host.advance({ ms: 1 });
  expect(expired?.aborted).toBe(true);
  expect(await pending).toEqual({ ok: false, error: { code: 'unavailable', message: 'Messaging read unavailable.', retryable: false } });
  expect(await readMessageConnections(ports)).toEqual({ ok: true, value: [connection] });
  expect(ports.host.pending()).toBe(0);
});

it('C4 distinguishes every identity coordinate even when generated rows share two coordinates', () => {
  let seed = 1201;
  for (let trial = 0; trial < 24; trial++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const id = `generated-${seed}`;
    const rows = [{ ...connection, pluginId: id }, { ...connection, connectionId: id }, { ...connection, accountId: id }];
    expect(rows.map(row => connectionKey({ connection: row }))).toEqual([
      `${id}/connection/account`, `fixture-messaging/${id}/account`, `fixture-messaging/connection/${id}`,
    ]);
  }
});

it('C5 changing the phone clears the resolved contact before a second lookup', async () => {
  const other = '+15555550101';
  let phone = recipient;
  const ports = fixture({ tool: async ({ call }) => {
    expect([call.name, call.input]).toEqual(['om_contacts_resolve', { identifier: { kind: 'phone', raw: phone } }]);
    return completed({ output: { subjectId: phone === recipient ? 'old-subject' : 'new-subject' } });
  } });
  render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  change({ label: 'Contact phone', value: phone });
  fireEvent.click(button({ name: 'Find contact' }));
  expect((await screen.findByRole('status')).textContent).toBe('OM contact old-subject');
  phone = other;
  change({ label: 'Contact phone', value: phone });
  expect(screen.queryByRole('status')).toBeNull();
  fireEvent.click(button({ name: 'Find contact' }));
  expect((await screen.findByRole('status')).textContent).toBe('OM contact new-subject');
});

it('C6 clears stale segments when the selected connection changes and previews for the second account', async () => {
  let selected = connection;
  const ports = fixture({ tool: async ({ call }) => { checkPreview({ call, row: selected }); return completed({ output: { segments: selected === connection ? 1 : 3 } }); } });
  render(createElement(MessageComposer, { ...ports, connections: [connection, second] }));
  change({ label: 'Message', value: content });
  fireEvent.blur(screen.getByLabelText('Message'));
  expect((await screen.findByText('1 segment')).textContent).toBe('1 segment');
  selected = second;
  fireEvent.click(screen.getByRole('combobox', { name: 'Connection' }));
  fireEvent.click(await screen.findByRole('option', { name: 'sms · fixture-messaging · second' }));
  expect(screen.queryByText('1 segment')).toBeNull();
  fireEvent.blur(screen.getByLabelText('Message'));
  expect((await screen.findByText('3 segments')).textContent).toBe('3 segments');
});

it('C7 validates whole cents across seeded values before sending the exact frozen transaction', async () => {
  let cents = 0;
  const deliveries: number[] = [];
  const ports = fixture({ tool: async ({ call }) => {
    const read = commonReads(call);
    if (read) return read;
    exactSend({ call, cents });
    deliveries.push(cents);
    return completed({ output: { status: 'accepted', reason: 'fixture delivery' } });
  } });
  render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  await draft();
  let seed = 1201;
  const generated = Array.from({ length: 6 }, () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return (seed % 100000000) + 1; });
  const accepted = [1, 100000000, ...generated];
  for (cents of [...accepted, 0, -1, 1.5, 100000001]) {
    change({ label: 'Maximum cost (USD cents)', value: String(cents) });
    await act(async () => fireEvent.submit(button({ name: 'Review and send' }).form!));
    const expected = accepted.includes(cents) ? 'Send accepted: fixture delivery.' : invalid;
    expect(screen.getByText(expected).textContent).toBe(expected);
  }
  expect(deliveries).toEqual(accepted);
});

it('C8 holds an unknown send for reconciliation and unlocks only on a terminal result', async () => {
  let operation = '';
  let state: 'unknown' | 'cancelled' = 'unknown';
  const ports = fixture({ tool: async ({ call }) => {
    const read = commonReads(call);
    if (read) return read;
    exactSend({ call, cents: 25 });
    operation = call.operationId;
    return { ok: true, value: { status: 'pending', operationId: operation } };
  } }, { operation: async ({ operationId }) => {
    expect(operationId).toBe(operation);
    return { ok: true, value: state === 'unknown' ? { status: state, operationId, error: problem } : { status: state, operationId } };
  } });
  render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  await draft();
  fireEvent.click(button({ name: 'Review and send' }));
  expect((await screen.findByText('Awaiting approval. Check status after answering.')).textContent).toBe('Awaiting approval. Check status after answering.');
  fireEvent.click(button({ name: 'Check send status' }));
  expect((await screen.findByText('Send outcome unknown. Do not resend; check status to reconcile.')).textContent).toBe('Send outcome unknown. Do not resend; check status to reconcile.');
  expect(button({ name: 'Review and send' }).matches(':disabled')).toBe(true);
  state = 'cancelled';
  fireEvent.click(button({ name: 'Check send status' }));
  expect((await screen.findByText('Send cancelled.')).textContent).toBe('Send cancelled.');
  expect(button({ name: 'Review and send' }).matches(':disabled')).toBe(false);
});

// Regression: unmount aborted the preview but the submit continuation still dispatched a send through the API port.
it('C9 never dispatches a send after unmount aborts its prerequisite preview', async () => {
  const preview = Promise.withResolvers<ToolOutcome>();
  const deliveries: unknown[] = [];
  let previewSignal: AbortSignal | undefined;
  const ports = fixture({ tool: ({ call, signal }) => {
    if (call.name === 'om_contacts_resolve') { checkLookup(call); return Promise.resolve(completed({ output: { subjectId: 'fixture-subject' } })); }
    if (call.name === 'om_message_preview') { checkPreview({ call }); previewSignal = signal; return preview.promise; }
    exactSend({ call, cents: 25 });
    deliveries.push(call.input);
    return Promise.resolve(completed({ output: { status: 'accepted' } }));
  } });
  const view = render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  await draft();
  fireEvent.click(button({ name: 'Review and send' }));
  expect(previewSignal?.aborted).toBe(false);
  view.unmount();
  expect(previewSignal?.aborted).toBe(true);
  await act(async () => preview.resolve(completed({ output: { segments: 1 } })));
  expect(deliveries).toEqual([]);
});

it('C10 refuses a review card bound to another operation and keeps the actual send checkable', async () => {
  let requested: Extract<ToolResult, { status: 'pending' }> | undefined;
  const ports = fixture({ tool: async ({ call }) => {
    const read = commonReads(call);
    if (read) return read;
    exactSend({ call, cents: 25 });
    requested = { status: 'pending', operationId: call.operationId, cardId: 'message-card' };
    return { ok: true, value: requested };
  } }, { approvalCard: async ({ cardId }) => {
    expect(cardId).toBe(requested?.cardId);
    return { ok: true, value: { cardId, operationId: 'different-operation', argumentsDigest: 'a'.repeat(64),
      arguments: { tool: 'om_message_send' }, classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 301000 } };
  } });
  render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  await draft();
  fireEvent.click(button({ name: 'Review and send' }));
  expect((await screen.findByText('Approval card unavailable. Check status.')).textContent).toBe('Approval card unavailable. Check status.');
  expect(screen.queryByRole('article', { name: 'Review tool call' })).toBeNull();
  expect(button({ name: 'Check send status' }).disabled).toBe(false);
  expect(button({ name: 'Review and send' }).matches(':disabled')).toBe(true);
});

it('C11 propagates external cancellation to a pending connections read and a new read succeeds', async () => {
  const controller = new AbortController();
  let requestSignal: AbortSignal | undefined;
  const ports = fixture({ tool: ({ call, signal }) => {
    checkConnections(call);
    if (requestSignal) return Promise.resolve(completed({ output: { items: [second] } }));
    requestSignal = signal;
    return new Promise((_, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Requester stopped the read', 'AbortError')), { once: true }));
  } });
  const pending = readMessageConnections({ ...ports, signal: controller.signal });
  expect(requestSignal?.aborted).toBe(false);
  controller.abort();
  expect(requestSignal?.aborted).toBe(true);
  expect(await pending).toEqual({ ok: false, error: { code: 'unavailable', message: 'Messaging read unavailable.', retryable: false } });
  expect(await readMessageConnections(ports)).toEqual({ ok: true, value: [second] });
});

it('C12 keeps a pending send checkable after a failed operation read and reconciles it on explicit retry', async () => {
  let sent = '';
  let available = false;
  const ports = fixture({ tool: async ({ call }) => {
    const read = commonReads(call);
    if (read) return read;
    exactSend({ call, cents: 25 });
    sent = call.operationId;
    return { ok: true, value: { status: 'pending', operationId: sent } };
  } }, { operation: async ({ operationId }) => {
    expect(operationId).toBe(sent);
    return available ? { ok: true, value: { status: 'completed', operationId, output: { status: 'delivered' } } } : { ok: false, error: problem };
  } });
  render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  await draft();
  fireEvent.click(button({ name: 'Review and send' }));
  expect((await screen.findByText('Awaiting approval. Check status after answering.')).textContent).toBe('Awaiting approval. Check status after answering.');
  fireEvent.click(button({ name: 'Check send status' }));
  expect((await screen.findByText('Send status unavailable.')).textContent).toBe('Send status unavailable.');
  expect(button({ name: 'Review and send' }).matches(':disabled')).toBe(true);
  available = true;
  fireEvent.click(button({ name: 'Check send status' }));
  expect((await screen.findByText('Send delivered.')).textContent).toBe('Send delivered.');
  expect(button({ name: 'Review and send' }).matches(':disabled')).toBe(false);
});

// Regression: switching API scope aborted the old lookup but left the composer's busy fieldset locked.
it('C13 enables a fresh contact lookup when the API changes during an active lookup', async () => {
  let requestSignal: AbortSignal | undefined;
  const response = Promise.withResolvers<ToolOutcome>();
  const ports = fixture({ tool: ({ call, signal }) => { checkLookup(call); requestSignal = signal; return response.promise; } });
  const view = render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  change({ label: 'Contact phone', value: recipient });
  fireEvent.click(button({ name: 'Find contact' }));
  expect(button({ name: 'Find contact' }).matches(':disabled')).toBe(true);
  const tool: Tool = async ({ call }) => { checkLookup(call); return completed({ output: { subjectId: 'current-subject' } }); };
  view.rerender(createElement(MessageComposer, { ...ports, api: { ...ports.api, tool }, connections: [connection] }));
  await act(async () => response.resolve(completed({ output: { subjectId: 'obsolete-subject' } })));
  expect(requestSignal?.aborted).toBe(true);
  expect(screen.queryByText('OM contact obsolete-subject')).toBeNull();
  expect(button({ name: 'Find contact' }).matches(':disabled')).toBe(false);
  fireEvent.click(button({ name: 'Find contact' }));
  expect((await screen.findByText('OM contact current-subject')).textContent).toBe('OM contact current-subject');
});

it('C14 suppresses malformed preview segments and computes a valid estimate for edited text', async () => {
  let edited = false;
  const revised = 'Pickup is now ready at the east entrance.';
  const ports = fixture({ tool: async ({ call }) => {
    checkPreview({ call, text: edited ? revised : content });
    return completed({ output: { segments: edited ? 1 : -1 } });
  } });
  render(createElement(MessageComposer, { ...ports, connections: [connection] }));
  change({ label: 'Message', value: content });
  await act(async () => fireEvent.blur(screen.getByLabelText('Message')));
  expect(screen.queryByText(/-1 segments/)).toBeNull();
  edited = true;
  change({ label: 'Message', value: revised });
  fireEvent.blur(screen.getByLabelText('Message'));
  expect((await screen.findByText('1 segment')).textContent).toBe('1 segment');
});
