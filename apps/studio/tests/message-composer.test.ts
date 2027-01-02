/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { afterEach, expect, it, vi } from 'vitest';
import type { ConfirmationCard, Outcome, ToolCall, ToolResult } from '@open-marketing/contracts';
import { AgentPluginsPage as IntegrationsPage } from '../src/pages/addons/index.js';
import { MessageComposer } from '../src/pages/addons/ui/MessageComposer.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);
const connection = { pluginId: 'fixture-messaging', connectionId: 'connection', accountId: 'account', channel: 'sms',
  inboundWebhookUrl: 'https://om.example.test/hooks/agent-plugins/fixture-messaging/connection/account' };
type ToolFn = NonNullable<StudioApiPort['tool']>;
function completed(required: { output: Extract<ToolResult, { status: 'completed' }>['output'] }): Outcome<ToolResult> { return { ok: true, value: { status: 'completed', output: required.output } }; }

function sendCard(required: { operationId: string; input: ToolCall['input'] }): ConfirmationCard {
  return { cardId: 'send-card', operationId: required.operationId, argumentsDigest: 'a'.repeat(64), arguments: { tool: 'om_message_send', input: required.input },
    classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 301000 };
}

it.each([completed({ output: { found: false } }), { ok: false as const, error: { code: 'unavailable' as const, message: 'Subject not found', retryable: false } }])('shows no contact for an unknown phone and never creates one (%j)', async result => {
  const host = testRuntime();
  const tool = vi.fn<ToolFn>(async () => result);
  render(createElement(MessageComposer, { api: { ...createSampleStudioApi({ runtime: host.runtime }), tool }, runtime: host.runtime, connections: [connection] }));
  fireEvent.change(screen.getByLabelText('Contact phone'), { target: { value: '+15555550199' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find contact' }));
  await screen.findByText('No OM contact for this phone number.');
  expect(tool.mock.calls.map(([input]) => input.call.name)).toEqual(['om_contacts_resolve']);
  expect(tool.mock.calls[0]![0].call.input).toEqual({ identifier: { kind: 'phone', raw: '+15555550199' } });
  await waitFor(() => expect(host.pending()).toBe(0));
});

it('previews segments, sends once with the exact text and maximum, then renders the Allow/Cancel card', async () => {
  const host = testRuntime();
  let card: ConfirmationCard | null = null;
  const tool = vi.fn<ToolFn>(async input => {
    if (input.call.name === 'om_contacts_resolve') return completed({ output: { subjectId: 'subject-1' } });
    if (input.call.name === 'om_message_preview') return completed({ output: { segments: 2 } });
    card = sendCard({ operationId: input.call.operationId, input: input.call.input });
    return { ok: true as const, value: { status: 'pending' as const, operationId: input.call.operationId, cardId: 'send-card' } };
  });
  const approvalCard = vi.fn(async () => ({ ok: true as const, value: card! }));
  const approve = vi.fn<StudioApiPort['approve']>(async () => ({ ok: true, value: { status: 'recorded' } }));
  const operation = vi.fn<NonNullable<StudioApiPort['operation']>>(async () => ({
    ok: true, value: { status: 'completed', operationId: card!.operationId, output: { status: 'delivered' } },
  }));
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime: host.runtime }), tool, approvalCard, approve, operation };
  render(createElement(MessageComposer, { api, runtime: host.runtime, connections: [connection] }));
  const form = screen.getByRole('button', { name: 'Review and send' }).closest('form')!;
  const controls = [form, ...form.querySelectorAll<HTMLElement>('[data-agent-element]')];
  expect(controls.map(control => [control.dataset.agentElement, control.dataset.agentRole, control.dataset.agentLabel])).toEqual([
    ['message-submit', undefined, undefined], ['message-change-phone', undefined, undefined],
    ['message-lookup', undefined, undefined], ['message-change-connection', 'button', 'Connection'],
    ['message-change-text', undefined, undefined], ['message-change-purpose', undefined, undefined],
    ['message-change-intent', 'button', 'Intent'], ['message-change-max-cost', undefined, undefined],
    ['message-review-send', undefined, undefined],
  ]);
  fireEvent.change(screen.getByLabelText('Contact phone'), { target: { value: '+15555550100' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find contact' }));
  await screen.findByText('OM contact subject-1');
  const text = 'Spring sale today. Reply STOP to opt out.';
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: text } });
  fireEvent.blur(screen.getByLabelText('Message'));
  await screen.findByText('2 segments');
  fireEvent.change(screen.getByLabelText('Consent purpose'), { target: { value: 'promotions' } });
  fireEvent.change(screen.getByLabelText('Maximum cost (USD cents)'), { target: { value: '25' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review and send' }));
  const review = await screen.findByRole('article', { name: 'Review tool call' });
  expect(screen.getByRole('button', { name: 'Check send status' }).dataset.agentElement).toBe('message-check-status');
  const sends = tool.mock.calls.filter(([input]) => input.call.name === 'om_message_send');
  expect(sends).toHaveLength(1);
  const call = sends[0]![0].call;
  expect(call.input).toEqual({ operationId: call.operationId, pluginId: 'fixture-messaging', connectionId: 'connection', accountId: 'account', recipient: '+15555550100',
    purpose: 'promotions', intent: 'marketing', message: { content: text }, maxCost: { currency: 'USD', minorUnits: 25 } });
  const allow = within(review).getByRole('button', { name: /^Allow$/ });
  expect(within(review).getByRole('button', { name: /^Cancel$/ })).toBeTruthy();
  expect(within(review).queryByRole('button', { name: 'Always allow' })).toBeNull();
  expect((screen.getByRole('button', { name: 'Review and send' }) as HTMLButtonElement).closest('fieldset')!.disabled).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Review and send' }));
  expect(tool.mock.calls.filter(([input]) => input.call.name === 'om_message_send')).toHaveLength(1);
  fireEvent.click(allow);
  await screen.findByText('Choice recorded · awaiting the server action result');
  expect(approve.mock.calls.map(([{ response }]) => response)).toEqual([{
    cardId: 'send-card', operationId: call.operationId, argumentsDigest: 'a'.repeat(64), choice: 'allow',
  }]);
  fireEvent.click(screen.getByRole('button', { name: 'Check send status' }));
  await screen.findByText('Send delivered.');
  expect(operation).toHaveBeenCalledWith(expect.objectContaining({ operationId: call.operationId }));
  expect(screen.queryByRole('button', { name: 'Check send status' })).toBeNull();
});

it('shows the send tool unavailable reason as-is', async () => {
  const host = testRuntime();
  const tool = vi.fn<ToolFn>(async input => input.call.name === 'om_message_send'
    ? { ok: false as const, error: { code: 'not_implemented' as const, message: 'Local vendor account mode is read-only', retryable: false } }
    : completed({ output: input.call.name === 'om_contacts_resolve' ? { subjectId: 'subject-1' } : { segments: null } }));
  render(createElement(MessageComposer, { api: { ...createSampleStudioApi({ runtime: host.runtime }), tool }, runtime: host.runtime, connections: [connection] }));
  fireEvent.change(screen.getByLabelText('Contact phone'), { target: { value: '+15555550100' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find contact' }));
  await screen.findByText('OM contact subject-1');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hello' } });
  fireEvent.change(screen.getByLabelText('Consent purpose'), { target: { value: 'notice' } });
  fireEvent.change(screen.getByLabelText('Maximum cost (USD cents)'), { target: { value: '5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review and send' }));
  await screen.findByText('Local vendor account mode is read-only');
  expect(screen.queryByText(/segment/)).toBeNull();
});

it('explains a send refused because the number is no longer saved', async () => {
  const host = testRuntime();
  const tool = vi.fn<ToolFn>(async input => input.call.name === 'om_message_send'
    ? completed({ output: { status: 'failed', reason: 'address_removed' } })
    : completed({ output: input.call.name === 'om_contacts_resolve' ? { subjectId: 'subject-1' } : { segments: null } }));
  render(createElement(MessageComposer, { api: { ...createSampleStudioApi({ runtime: host.runtime }), tool }, runtime: host.runtime, connections: [connection] }));
  fireEvent.change(screen.getByLabelText('Contact phone'), { target: { value: '+15555550100' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find contact' }));
  await screen.findByText('OM contact subject-1');
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hello' } });
  fireEvent.change(screen.getByLabelText('Consent purpose'), { target: { value: 'notice' } });
  fireEvent.change(screen.getByLabelText('Maximum cost (USD cents)'), { target: { value: '5' } });
  fireEvent.click(screen.getByRole('button', { name: 'Review and send' }));
  await screen.findByText('Not sent. That number is no longer saved for this contact. Enter a saved number, then find the contact again.');
});

it('shows each messaging connection callback URL and copies it', async () => {
  const host = testRuntime();
  const sample = createSampleStudioApi({ runtime: host.runtime });
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText } });
  const tool = vi.fn<ToolFn>(async () => ({ ok: true as const, value: { status: 'completed' as const, output: { items: [connection, { ...connection, accountId: 'other', inboundWebhookUrl: null }] } } }));
  const api: StudioApiPort = { ...sample, tool, addons: { ...sample.addons!,
    async list() { return { ok: true, value: { items: [{ id: 'fixture-messaging', kind: 'agent-plugin', name: 'Fixture messaging', description: 'Messaging fixture', version: '1.0.0', revision: '1', enabled: false }], cursor: null } }; },
    async integrations() { return { ok: true, value: { items: [{ connectionId: 'connection', pluginId: 'fixture-messaging', status: 'saved' }], cursor: null } }; } } };
  render(createElement(IntegrationsPage, { api, runtime: host.runtime }));
  fireEvent.click(await screen.findByRole('button', { name: 'Connect Fixture messaging' }));
  await screen.findByText(connection.inboundWebhookUrl);
  expect(screen.getByText('Replies can’t arrive here yet, because Open Marketing has no public web address. You can still send messages.')).toBeTruthy();
  expect(tool.mock.calls.filter(([input]) => input.call.name === 'om_message_connections')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Copy webhook URL' }));
  await waitFor(() => expect(writeText).toHaveBeenCalledWith(connection.inboundWebhookUrl));
  await screen.findByText('Webhook URL copied.');
});

const second = { ...connection, connectionId: 'second', accountId: 'account-2' };
async function sendWith(required: { rows: readonly (typeof connection)[]; choose: string }) {
  const host = testRuntime();
  const tool = vi.fn<ToolFn>(async input => input.call.name === 'om_message_send'
    ? { ok: false as const, error: { code: 'not_implemented' as const, message: 'stop', retryable: false } }
    : completed({ output: input.call.name === 'om_contacts_resolve' ? { subjectId: 'subject-1' } : { segments: null } }));
  const api = { ...createSampleStudioApi({ runtime: host.runtime }), tool };
  const view = render(createElement(MessageComposer, { api, runtime: host.runtime, connections: required.rows }));
  fireEvent.change(screen.getByLabelText('Contact phone'), { target: { value: '+15555550100' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find contact' }));
  await screen.findByText('OM contact subject-1');
  fireEvent.click(screen.getByRole('combobox', { name: 'Connection' }));
  fireEvent.click(await screen.findByRole('option', { name: required.choose }));
  fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'Hello' } });
  fireEvent.change(screen.getByLabelText('Consent purpose'), { target: { value: 'notice' } });
  fireEvent.change(screen.getByLabelText('Maximum cost (USD cents)'), { target: { value: '5' } });
  return { tool, view, host, api };
}

it('selects the connection by id: a reordered list keeps the chosen target', async () => {
  const { tool, view, host, api } = await sendWith({ rows: [connection, second], choose: 'sms · fixture-messaging · second' });
  view.rerender(createElement(MessageComposer, { api, runtime: host.runtime, connections: [second, connection] }));
  fireEvent.click(screen.getByRole('button', { name: 'Review and send' }));
  await screen.findByText('stop');
  const send = tool.mock.calls.find(([input]) => input.call.name === 'om_message_send')![0].call.input as Record<string, unknown>;
  expect(send).toMatchObject({ connectionId: 'second', accountId: 'account-2' });
});

it('shows a connections read failure as an error, not an empty-list notice', () => {
  const host = testRuntime();
  render(createElement(MessageComposer, { api: createSampleStudioApi({ runtime: host.runtime }), runtime: host.runtime, connections: [], connectionsError: 'Messaging connections could not be loaded: boom' }));
  expect(screen.getByText(/could not be loaded: boom/)).toBeTruthy();
  expect(screen.queryByText(/No messaging connection is available/)).toBeNull();
});

it('reports a lookup failure differently from no OM contact', async () => {
  const host = testRuntime();
  const tool = vi.fn<ToolFn>(async () => ({ ok: false as const, error: { code: 'unavailable' as const, message: 'database down', retryable: true } }));
  render(createElement(MessageComposer, { api: { ...createSampleStudioApi({ runtime: host.runtime }), tool }, runtime: host.runtime, connections: [connection] }));
  fireEvent.change(screen.getByLabelText('Contact phone'), { target: { value: '+15555550199' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find contact' }));
  await screen.findByText('Contact lookup failed. Try again.');
  expect(screen.queryByText('No OM contact for this phone number.')).toBeNull();
});
