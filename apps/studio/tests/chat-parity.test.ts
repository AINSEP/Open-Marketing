/** @vitest-environment jsdom */
/** Written-only parity regressions: published Jini controls + fixture server boundaries. */
import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { AssistantSettingsStatus, AssistantSettings, AssistantUsage } from '@open-marketing/contracts';
import { useOMChatPane, savedMessages } from '../src/widgets/om-chat/OMChatPane.hooks.js';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { ChatApproval } from '../src/widgets/om-chat/ChatApproval.js';
import { pickerAgents, pickerSelection, runtimeChoice, runtimeInventory, runtimeReadiness, sampleRuntimes } from '../src/widgets/om-chat/runtime.rules.js';
import { approvalSummary } from '../src/widgets/om-chat/approval-summary.rules.js';
import { usageEvents } from '../src/features/chat-run/index.js';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { conversationUsage, formatUsageCost } from '@jini-ai/chat';
import { testStudio } from './support/studio.js';

afterEach(() => { cleanup(); localStorage.clear(); });

function status(): AssistantSettingsStatus {
  return { settings: { mode: 'model', provider: 'sample-provider-a', model: 'sample-large', connectionId: 'sample-key', effort: 'default' },
    models: sampleRuntimes[0].models, runtimes: [...sampleRuntimes], ready: true, status: 'ready' };
}

it('uses only server choices when connected and only the explicit fixture catalogue in sample mode', () => {
  expect(runtimeInventory({ sample: false, settings: null })).toEqual([]);
  const config = status();
  config.runtimes = [{ ...sampleRuntimes[1], models: [{ id: 'server-model', label: 'Server model', reasoning: [] }], reasoningOptions: [] }];
  const runtimes = runtimeInventory({ sample: false, settings: config });
  expect(runtimes).toEqual(config.runtimes);
  const agents = pickerAgents({ runtimes, selection: { agentId: 'om-runtime:sample-provider-b', model: 'server-model' } });
  expect(agents[0].models).toEqual([{ id: 'server-model', label: 'Server model', reasoning: [] }]);
  expect(agents[0].reasoningOptions).toEqual([]);
  expect(runtimeInventory({ sample: true, settings: config })).toEqual(sampleRuntimes);
});

it('lists an uploaded provider and saves its exact server ID through the session', async () => {
  const host = testStudio(), writes: AssistantSettings[] = [], config = status();
  config.runtimes = [...sampleRuntimes, { id: 'acme-models', name: 'Acme models', available: true, authStatus: 'ok',
    models: [{ id: 'acme-model', label: 'Acme model', reasoning: [{ id: 'careful', label: 'Careful' }] }], reasoningOptions: [] }];
  host.props.api.settings = async () => ({ ok: true, value: config });
  host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { ...config, settings: input.settings } }; };
  try {
    const runtimes = runtimeInventory({ sample: false, settings: config });
    const selection = { agentId: 'om-runtime:acme-models', model: 'acme-model', reasoning: 'careful' };
    expect(pickerAgents({ runtimes, selection }).find(agent => agent.id === 'om-runtime:acme-models')).toMatchObject({
      name: 'Acme models', models: [{ id: 'acme-model', label: 'Acme model', reasoning: [{ id: 'careful', label: 'Careful' }] }],
      reasoningOptions: [{ id: 'careful', label: 'Careful' }],
    });
    expect(runtimeChoice({ runtimes, selection })).toEqual({ provider: 'acme-models', model: 'acme-model', effort: 'careful' });
    await host.props.session.refresh();
    await host.props.session.selectRuntime({ provider: 'acme-models', model: 'acme-model', effort: 'careful' });
    expect(writes).toEqual([{ mode: 'model', provider: 'acme-models', model: 'acme-model', effort: 'careful', connectionId: null }]);
    expect(pickerSelection({ settings: host.props.session.getSnapshot().settings, runtimes })).toEqual(selection);
  } finally { host.dispose(); }
});

it('prefixes a provider ID reserved by Jini and maps the selection back to the server ID', () => {
  const runtimes = [{ ...sampleRuntimes[0], id: 'gemini' }];
  const selection = { agentId: 'om-runtime:gemini', model: 'sample-large', reasoning: 'high' };
  expect(pickerAgents({ runtimes, selection })[0].id).toBe('om-runtime:gemini');
  expect(runtimeChoice({ runtimes, selection })).toEqual({ provider: 'gemini', model: 'sample-large', effort: 'high' });
});

it('normalizes per-model effort without granting an unadvertised model or vendor', () => {
  const runtimes = sampleRuntimes;
  expect(runtimeChoice({ runtimes, selection: { agentId: 'om-runtime:sample-provider-a', model: 'sample-small', reasoning: 'max' } })).toEqual({ provider: 'sample-provider-a', model: 'sample-small', effort: 'default' });
  expect(runtimeChoice({ runtimes, selection: { agentId: 'unknown', model: 'sample-large' } })).toBeNull();
  expect(runtimeChoice({ runtimes, selection: { agentId: 'om-runtime:sample-provider-a', model: 'unadvertised' } })).toBeNull();
  const config = status();
  config.models = [{ id: 'server-model', label: 'Server model' }];
  config.runtimes = [{ ...sampleRuntimes[0], models: config.models, reasoningOptions: [] }];
  config.settings = { ...config.settings, model: 'server-model', effort: undefined };
  expect(pickerSelection({ settings: config, runtimes: runtimeInventory({ sample: false, settings: config }) })).toEqual({ agentId: 'om-runtime:sample-provider-a', model: 'server-model' });
});

it('does not treat an unsaved fallback or server preview mode as a ready vendor route', () => {
  const config = status(), choice = { provider: 'sample-provider-a' as const, model: 'sample-large', effort: 'default' };
  config.settings.mode = 'sandbox';
  expect(runtimeReadiness({ sample: false, status: config, selected: sampleRuntimes[0], choice }).ready).toBe(false);
  config.settings.mode = 'model';
  expect(runtimeReadiness({ sample: false, status: config, selected: sampleRuntimes[0], choice }).ready).toBe(true);
  expect(runtimeReadiness({ sample: false, status: config, selected: sampleRuntimes[1], choice: { provider: 'sample-provider-b', model: 'sample-balanced' } }).ready).toBe(false);
});

it('explains how to enable chat and disables Send in sandbox without credentials', async () => {
  const host = testStudio();
  host.props.api.settings = async () => ({ ok: true, value: {
    settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, ready: true, status: 'sandbox', runtimes: [],
  } });
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
    expect((screen.getByPlaceholderText('Ask the assistant to do something…') as HTMLTextAreaElement).disabled).toBe(true);
    expect((screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Chat needs a signed-in CLI or a connected API model.').closest('[role="status"]')).toBeTruthy();
  } finally { host.dispose(); }
});

it('renders real model and effort drop-ups in sample mode and never writes preview selections', async () => {
  const host = testStudio(), writes: unknown[] = [];
  host.props.api.setSettings = async input => { writes.push(input); return { ok: true, value: status() }; };
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    expect(screen.queryByRole('button', { name: 'Agents' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose AI runtime' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Chat history' })).toBeDefined();
    expect(screen.queryByRole('combobox')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reasoning: Default' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'High' }));
    expect(screen.getByRole('button', { name: 'Reasoning: High' })).toBeDefined();
    expect(writes).toEqual([]);
    expect(screen.queryByText(/coming soon|sandbox/i)).toBeNull();
  } finally { host.dispose(); }
});

it('Escape dismisses the active Jini effort menu before closing the dock', async () => {
  const host = testStudio(); let closes = 0;
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() { closes++; } }));
    await user.click(screen.getByRole('button', { name: 'Reasoning: Default' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Reasoning' })).toBeNull();
    expect(closes).toBe(0);
    await user.keyboard('{Escape}'); expect(closes).toBe(1);
  } finally { host.dispose(); }
});

it('Escape inside chat settings leaves the dock open', async () => {
  const host = testStudio(); let closes = 0;
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() { closes++; } }));
    await user.click(screen.getByRole('button', { name: 'Chat settings' }));
    fireEvent.keyDown(document.querySelector('dialog')!, { key: 'Escape' });
    expect(closes).toBe(0);
  } finally { host.dispose(); }
});

it('persists vendor/model/effort through the existing server write and clears a different vendor key ID', async () => {
  const host = testStudio(), writes: AssistantSettings[] = [];
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { ...status(), settings: input.settings } }; };
  try {
    await host.props.session.refresh();
    await host.props.session.selectRuntime({ provider: 'sample-provider-b', model: 'sample-balanced', effort: 'high' });
    expect(writes).toEqual([{ mode: 'model', provider: 'sample-provider-b', model: 'sample-balanced', effort: 'high', connectionId: null }]);
    await host.props.session.selectRuntime({ provider: 'sample-provider-b', model: 'unadvertised', effort: 'high' });
    await host.props.session.selectRuntime({ provider: 'sample-provider-b', model: 'sample-balanced', effort: 'max' });
    expect(writes).toHaveLength(1);
  } finally { host.dispose(); }
});

it('blocks overlapping selection writes and holds a send until the save settles; a failed save does not send', async () => {
  const host = testStudio(), pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.setSettings>>>>();
  let writes = 0, starts = 0;
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.setSettings = async () => { writes++; return pending.promise; };
  host.props.api.start = async () => { starts++; return { ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: false } }; };
  try {
    await host.props.session.refresh();
    const selecting = host.props.session.selectRuntime({ provider: 'sample-provider-b', model: 'sample-balanced', effort: 'high' });
    expect(host.props.session.getSnapshot().settingsPending).toBe(true);
    await host.props.session.selectRuntime({ provider: 'sample-provider-c', model: 'sample-fast' });
    const sending = host.props.session.send({ text: 'Do not start with the previous model' });
    await Promise.resolve();
    expect(writes).toBe(1); expect(starts).toBe(0);
    pending.resolve({ ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: false } }); await selecting; await sending;
    expect(starts).toBe(0);
    expect(host.props.session.getSnapshot().settingsPending).toBe(false);
    expect(host.props.session.getSnapshot().notice).toBe('Assistant selection could not be saved.');
    expect(host.props.session.getSnapshot().settings?.settings.provider).toBe('sample-provider-a');
  } finally { host.dispose(); }
});

it('sends a message written during a model save once the save finishes', async () => {
  const host = testStudio(), pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.setSettings>>>>();
  const order: string[] = [];
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.setSettings = async () => pending.promise;
  host.props.api.start = async () => { order.push('start'); return { ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: false } }; };
  try {
    await host.props.session.refresh();
    const selecting = host.props.session.selectRuntime({ provider: 'sample-provider-b', model: 'sample-balanced', effort: 'high' });
    const sending = host.props.session.send({ text: 'Use the new model' });
    await Promise.resolve();
    expect(order).toEqual([]);
    order.push('saved'); pending.resolve({ ok: true, value: status() }); await selecting; await sending;
    expect(order).toEqual(['saved', 'start']);
    expect(host.props.session.getSnapshot().messages.at(-1)?.text).toBe('Use the new model');
  } finally { host.dispose(); }
});

it('keeps unconnected vendors browsable with a connection explanation while sending remains disabled', async () => {
  const host = testStudio(); const config = status();
  config.ready = false; config.status = 'disconnected'; config.runtimes = config.runtimes!.map(item => ({ ...item, available: false, authStatus: 'missing', diagnostic: 'Connect in Integrations' }));
  host.props.api.settings = async () => ({ ok: true, value: config });
  try {
    await host.props.session.refresh();
    const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }));
    expect(view.result.current.pane.byokRuntime?.models).toHaveLength(4);
    expect(view.result.current.pane.disabled).toBe(true);
    expect(view.result.current.modeText).toBe("Sample provider A can't run in chat yet. Choose another runtime.");
    expect(view.result.current.pane.agents?.find(agent => agent.id === 'om-runtime:sample-provider-a')?.diagnostic).toBe('Connect in Integrations'); view.unmount();
  } finally { host.dispose(); }
});

it('deduplicates enabled plugin context and removes it without granting any tool authority', async () => {
  const host = testStudio();
  const addon = { id: 'fixture-plugin', kind: 'agent-plugin' as const, name: 'Fixture plugin', description: 'Fixture context', version: '1', revision: '1', enabled: true };
  host.props.api.addons!.list = async () => ({ ok: true, value: { items: [addon], cursor: null } });
  try {
    const view = renderHook(() => useOMChatPane({ ...host.props, sample: true, available: true, open: true, toggle() {} }));
    await act(async () => {});
    const item = view.result.current.pane.composerSlots!.discoveryGroups![0].items[0];
    await act(async () => { await view.result.current.pane.composerSlots!.onDiscoverySelect!({ item, source: 'plus' }); });
    await act(async () => { await view.result.current.pane.composerSlots!.onDiscoverySelect!({ item, source: 'plus' }); });
    expect(view.result.current.selectedPlugins).toHaveLength(1);
    await act(async () => { view.result.current.selectedPlugins[0].remove(); });
    expect(view.result.current.selectedPlugins).toEqual([]); view.unmount();
  } finally { host.dispose(); }
});

it('shows a readable approval before collapsed exact JSON and echoes the original spend identifiers', async () => {
  const host = testStudio(), submitted: unknown[] = [];
  const snapshot = await host.props.api.snapshot({}); if (!snapshot.ok) throw new Error('Fixture unavailable');
  const card = snapshot.value.cards.find(item => item.cardId === 'sample-spend')!;
  host.props.api.approve = async input => { submitted.push(input.response); return { ok: true, value: { status: 'recorded' } }; };
  try {
    const user = userEvent.setup(); const view = render(createElement(ChatApproval, { ...host.props, card, sample: true }));
    expect(view.container.querySelector('.om-chat-approval>header')?.textContent).toContain('spring-ritual');
    const details = view.container.querySelector('details')!; expect(details.open).toBe(false);
    expect(within(details).getByText(/"campaignId"/).textContent).toContain('spring-ritual');
    expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Allow' }));
    expect(submitted).toEqual([{ cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' }]);
    expect(approvalSummary({ card: { ...card, allowedChoices: ['always_allow'] } }).title).toBe('Approval unavailable');
  } finally { host.dispose(); }
});

it('uses Jini prefix totals without inventing zero-cost unknown replies and preserves estimate provenance', () => {
  const first = usageEvents({ usage: { kind: 'usage', costUsdMicros: '70000', durationMs: 8000, costBasis: 'estimated', complete: false } });
  const unknown = usageEvents({ usage: { kind: 'usage', costUsdMicros: '99000000', durationMs: 1000, costBasis: 'unavailable', complete: false } });
  expect(first).toContainEqual({ kind: 'ext', name: 'om.usage-evidence', data: { costBasis: 'estimated', complete: false, totalCostUsdMicros: undefined } });
  expect(unknown[0]).not.toHaveProperty('costUsd');
  const messages = [{ id: 'one', role: 'assistant' as const, content: 'one', events: first }, { id: 'two', role: 'assistant' as const, content: 'two', events: unknown }];
  const totals = conversationUsage({ messages });
  expect(totals.get('one')?.totalCostUsd).toBe(.07);
  expect(totals.get('two')?.costUsd).toBeUndefined();
  expect(formatUsageCost({ costUsd: .07, totalCostUsd: .07 })).toBe('$0.07 · total $0.07');
});

it('confines fabricated timing and prices to sample transcript presentation', () => {
  const host = testStudio();
  try {
    const state = { ...host.props.session.getSnapshot(), messages: [{ id: 'reply', role: 'assistant' as const, text: 'Fixture' }] };
    expect(savedMessages({ state })[0].events).toBeUndefined();
    expect(savedMessages({ state, sample: true })[0].events).toContainEqual({ kind: 'usage', durationMs: 8000, costUsd: .07 });
  } finally { host.dispose(); }
});

/** Exercise the real session transport with fixture server events and usage, never sample hydration. */
function serverUsageFixture(required: { usage: AssistantUsage; cancelled: boolean }) {
  const host = testStudio(), completion = Promise.withResolvers<void>(), usageRequests: string[] = [];
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.start = async () => ({ ok: true, value: { runId: 'server-run', mode: 'model', status: 'pending', expiresAt: 61000 } });
  host.props.api.events = async function* () {
    yield { ok: true, value: { protocolVersion: 1, eventId: 'server-text', runId: 'server-run', sequence: 1,
      correlationId: 'correlation', traceId: 'trace', kind: 'delta', payload: { type: 'text_delta', text: 'Server reply' } } };
    await completion.promise;
    yield { ok: true, value: { protocolVersion: 1, eventId: 'server-end', runId: 'server-run', sequence: 2,
      correlationId: 'correlation', traceId: 'trace', kind: required.cancelled ? 'cancelled' : 'ended', payload: { type: 'status', text: 'Terminal' } } };
  };
  host.props.api.runStatus = async ({ runId }) => {
    usageRequests.push(runId);
    return { ok: true, value: { runId, status: required.cancelled ? 'cancelled' : 'completed', usage: required.usage } };
  };
  return { ...host, completion, usageRequests };
}

// Jini parity request #1: release the existing duration precedence correction (unreleased).
it.fails.each([
  { name: 'estimated completion', cancelled: false, durationMs: 13000, costBasis: 'estimated', costUsdMicros: '230000', complete: true, line: 'Done · 13s · $0.23 · total $0.23' },
  { name: 'unavailable cost', cancelled: false, durationMs: 21000, costBasis: 'unavailable', complete: false, line: 'Done · 21s' },
  { name: 'partial cancellation', cancelled: true, durationMs: 23000, costBasis: 'estimated', costUsdMicros: '110000', complete: false, line: 'Stopped · 23s · $0.11 · total $0.11' },
] as const)('renders server usage through Jini for $name without sample prices or false success', async scenario => {
  const usage: AssistantUsage = { kind: 'usage', durationMs: scenario.durationMs, costBasis: scenario.costBasis,
    complete: scenario.complete, ...('costUsdMicros' in scenario ? { costUsdMicros: scenario.costUsdMicros } : {}) };
  const host = serverUsageFixture({ usage, cancelled: scenario.cancelled });
  try {
    await host.props.session.refresh();
    const user = userEvent.setup();
    const view = render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
    await user.type(screen.getByPlaceholderText('Ask the assistant to do something…'), 'Report progress');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    const reply = (await screen.findByText('Server reply')).closest<HTMLElement>('.jini-message-assistant')!;
    expect(within(reply).queryByRole('button', { name: 'Copy message' })).toBeNull();
    expect(reply.querySelector('.jini-message-usage')).toBeNull();
    await act(async () => { host.completion.resolve(); });
    const line = await screen.findByRole('note');
    const finishedReply = line.closest<HTMLElement>('.jini-message-assistant')!;
    expect(line.textContent?.replace('●', '').trim()).toBe(scenario.line);
    expect(within(finishedReply).getByRole('button', { name: 'Copy message' })).toBeDefined();
    expect(within(finishedReply).getByText('Estimated cost / incomplete usage; totals include reported amounts only.')).toBeDefined();
    expect(host.usageRequests).toEqual(['server-run']);
    expect(host.props.session.getSnapshot().mode).toBe('model');
    expect(host.props.session.getSnapshot().status).toBe(scenario.cancelled ? 'cancelled' : 'complete');
    expect(view.container.textContent).not.toMatch(/Sample timing|\$0\.07/);
    if (scenario.cancelled) expect(line.textContent).not.toContain('Done');
    if (scenario.costBasis === 'unavailable') expect(line.textContent).not.toContain('$');
  } finally { host.completion.resolve(); host.dispose(); }
});

// Jini parity request #1: release the existing duration precedence correction (unreleased).
it.fails('a server run keeps streaming while the dock is closed and reopened', async () => {
  const host = serverUsageFixture({ cancelled: false, usage: { kind: 'usage', durationMs: 13000,
    costBasis: 'estimated', costUsdMicros: '230000', complete: true } });
  const start = vi.spyOn(host.props.api, 'start'), cancel = vi.spyOn(host.props.api, 'cancel');
  try {
    await host.props.session.refresh();
    const user = userEvent.setup();
    const props = { ...host.props, sample: false, available: true, open: true, toggle() {} };
    const view = render(createElement(OMChatPane, props));
    await user.type(screen.getByPlaceholderText('Ask the assistant to do something…'), 'Report progress');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Server reply');
    expect(host.props.session.getSnapshot().status).toBe('running');
    view.rerender(createElement(OMChatPane, { ...props, open: false }));
    expect(host.props.session.getSnapshot().status).toBe('running');
    view.rerender(createElement(OMChatPane, props));
    expect(screen.getByText('Server reply')).toBeDefined();
    await act(async () => { host.completion.resolve(); });
    const line = await screen.findByRole('note');
    expect(screen.getAllByRole('note')).toHaveLength(1);
    expect(line.textContent?.replace('●', '').trim()).toBe('Done · 13s · $0.23 · total $0.23');
    expect(screen.getByText('Server reply')).toBeDefined();
    expect(start).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(host.props.session.getSnapshot().status).toBe('complete');
  } finally {
    host.completion.resolve(); host.dispose();
    start.mockRestore(); cancel.mockRestore();
  }
});

it.each(['empty', 'user', 'assistant'] as const)('restores pending cards and surfaces with %s history without mutating session state', async role => {
  const host = testStudio();
  try {
    const snapshot = await host.props.api.snapshot({});
    if (!snapshot.ok) throw new Error('Fixture unavailable');
    const card = snapshot.value.cards[0];
    const surfaces = ['surface', 'second'].map(surfaceId => ({ type: 'a2ui' as const, version: 'v1.0' as const, surfaceId, invocationId: 'invocation-' + surfaceId, runId: 'run', frontendSessionId: 'frontend',
      messages: [{ version: 'v1.0', updateComponents: { surfaceId, components: [{ id: 'root', component: 'Text', text: 'Fixture' }] } }] }));
    const state = { ...host.props.session.getSnapshot(), messages: role === 'empty' ? [] : [{ id: 'message', role, text: 'Fixture' }], cards: [card], surfaces };
    const before = structuredClone(state);
    const messages = savedMessages({ state });
    expect(messages.slice(0, state.messages.length).map(message => message.content)).toEqual(state.messages.map(message => message.text));
    expect(messages.at(-1)?.role).toBe('assistant');
    expect(messages.at(-1)?.events?.filter(event => event.kind === 'ext')).toEqual([
      { kind: 'ext', name: 'om.approval', data: { id: card.cardId } },
      { kind: 'ext', name: 'om.surface', data: { id: 'run:surface' } },
      { kind: 'ext', name: 'om.surface', data: { id: 'run:second' } },
    ]);
    expect(state).toEqual(before);
    expect(savedMessages({ state })).toEqual(messages);
  } finally { host.dispose(); }
});

function cliStatus(): AssistantSettingsStatus {
 const notice = getAgentDef({ id: 'antigravity' })!.fullCliAccessNote!;
 return { ...status(), settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, runtimes: [...sampleRuntimes,
  { id: 'cli:codex', provider: 'openai', mode: 'cli', runtimeId: 'codex', name: 'Codex CLI', installed: true, available: true, authStatus: 'unknown', modelsSource: 'fallback',
   models: [{ id: 'offline-model', label: 'Offline model', reasoning: [{ id: 'high', label: 'High' }] }], reasoningOptions: [] },
  { id: 'cli:opencode', provider: 'openai', mode: 'cli', runtimeId: 'opencode', name: 'OpenCode', installed: true, available: false, authStatus: 'unknown', modelsSource: 'fallback',
   models: [], reasoningOptions: [], diagnostic: 'Required native-tool OFF policy is unsupported.' },
  { id: 'cli:antigravity', provider: 'google', mode: 'cli', runtimeId: 'antigravity', name: 'Gemini (Antigravity)', installed: true, available: false, authStatus: 'unknown', modelsSource: 'fallback',
   models: [], reasoningOptions: [], fullAccessOnly: true, notice, diagnostic: 'Execution deferred: persistent bridge registration and stdio callback host required.' },
 ] };
}
it('passes native registry IDs to Jini for its icons and compact model labels', () => {
 const config = cliStatus();
 config.settings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-model', effort: 'high', connectionId: null };
 const selection = pickerSelection({ settings: config, runtimes: config.runtimes! });
 expect(selection).toEqual({ agentId: 'codex', model: 'offline-model', reasoning: 'high' });
 expect(pickerAgents({ runtimes: config.runtimes!, selection }).find(agent => agent.name === 'Codex CLI')?.id).toBe('codex');
 expect(runtimeChoice({ runtimes: config.runtimes!, selection })).toEqual({ provider: 'cli:codex', model: 'offline-model', effort: 'high' });
});
it('starts an empty dock on an available CLI once without inference or API credentials', async () => {
 const host = testStudio(); const config = cliStatus(); const writes: AssistantSettings[] = [];
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => { writes.push(input.settings); config.settings = input.settings; config.ready = true; return { ok: true, value: config }; };
 const start = vi.spyOn(host.props.api, 'start');
 try {
  await host.props.session.refresh();
  const view = render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
  expect(screen.getByText('Hello! Ask me to help with your marketing.')).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Open Marketing assistant' })).toBeDefined();
  await act(async () => {});
  expect(writes).toEqual([{ mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-model', effort: 'high', connectionId: null }]);
  view.rerender(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: false, toggle() {} }));
  expect(writes).toHaveLength(1); expect(start).not.toHaveBeenCalled();
 } finally { start.mockRestore(); host.dispose(); }
});
it('persists CLI identity without a server credential and keeps Antigravity OFF until explicitly picked', async () => {
 const host = testStudio(); const config = cliStatus(); const writes: AssistantSettings[] = [];
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { ...config, settings: input.settings, ready: input.settings.runtimeId === 'codex', status: input.settings.runtimeId === 'codex' ? 'ready' : 'unavailable' } }; };
 try {
  await host.props.session.refresh(); expect(host.props.session.getSnapshot().settings?.settings.mode).toBe('sandbox');
  const initial = pickerSelection({ settings: config, runtimes: config.runtimes! }); expect(initial.agentId).not.toContain('antigravity');
  await host.props.session.selectRuntime({ provider: 'cli:codex', model: 'offline-model', effort: 'high' });
  expect(writes).toEqual([{ mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-model', effort: 'high', connectionId: null }]);
  await host.props.session.selectRuntime({ provider: 'cli:antigravity', model: 'unavailable' });
  const current = host.props.session.getSnapshot().settings!;
  const choice = { provider: 'cli:antigravity', model: 'unavailable' };
  const selected = config.runtimes!.find(item => item.runtimeId === 'antigravity');
  expect(runtimeReadiness({ sample: false, status: current, selected, choice })).toEqual({ ready: false, notice: "Gemini (Antigravity) can't run in chat yet. Choose another runtime." });
  expect(pickerAgents({ runtimes: [selected!], selection: { agentId: 'antigravity' } })[0]).toMatchObject({ fullCliAccessNote: selected!.notice, diagnostic: selected!.diagnostic });
  expect(current.settings.runtimeId).toBe('antigravity');
 } finally { host.dispose(); }
});
it('shows honest unavailable reasons in the published picker and the exact Antigravity notice at selection', async () => {
 const host = testStudio(); const config = cliStatus();
 config.runtimes = config.runtimes!.map(row => row.runtimeId === 'opencode' ? { ...row, authStatus: 'missing' } : row);
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => ({ ok: true, value: { ...config, settings: input.settings, ready: false, status: 'unavailable' } });
 try {
  await host.props.session.refresh(); const user = userEvent.setup();
  render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
  await user.click(screen.getByRole('button', { name: 'Choose AI runtime' }));
  expect(screen.getByRole('radio', { name: /OpenCode/ }).textContent).toContain('native-tool OFF');
  expect(screen.getByRole('radio', { name: /OpenCode/ }).textContent).toContain('Sign-in required');
  await user.click(screen.getByRole('radio', { name: /Gemini \(Antigravity\)/ }));
  await user.hover(screen.getAllByRole('button', { name: 'Full computer access' })[0]);
  await vi.waitFor(() => expect(document.querySelector('.info-tip-bubble')?.textContent).toBe(config.runtimes!.find(item => item.runtimeId === 'antigravity')!.notice));
  expect(host.props.session.getSnapshot().settings?.ready).toBe(false);
 } finally { host.dispose(); }
});

it('Jini normalization cannot turn a selected server-model path into a different CLI', async () => {
 const host = testStudio(); const config = cliStatus(); const writes: unknown[] = [];
 config.settings = status().settings;
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { ...config, settings: input.settings } }; };
 try {
  await host.props.session.refresh(); render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
  await act(async () => {});
  expect(writes).toEqual([]); expect(host.props.session.getSnapshot().settings?.settings.mode).toBe('model');
 } finally { host.dispose(); }
});
it('the only full-access-only runtime stays OFF when Jini normalizes an empty selection', async () => {
 const host = testStudio(); const config = cliStatus(); const writes: unknown[] = [];
 config.runtimes = config.runtimes!.filter(item => item.fullAccessOnly);
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { ...config, settings: input.settings } }; };
 try {
  await host.props.session.refresh(); render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
  await act(async () => {}); expect(writes).toEqual([]);
  expect(host.props.session.getSnapshot().settings?.settings.mode).toBe('sandbox');
 } finally { host.dispose(); }
});

for (const mode of ['model', 'cli'] as const) it(mode + ' wires Jini uploads and rejects unsupported files before upload', async () => {
 const host = testStudio(); const config = status();
 config.settings = { ...config.settings, mode };
 const upload = vi.fn(async ({ file }: { file: File }) => ({ ok: true as const, value: { path: 'asset', name: file.name, kind: 'image' as const, size: file.size } }));
 host.props.api.attachments = { upload };
 host.props.api.settings = async () => ({ ok: true, value: config });
 try {
  await host.props.session.refresh();
  const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }));
  const uploader = view.result.current.pane.uploadAttachments!;
  const screenshot = new File([new Uint8Array(2_000_000)], 'shot.png', { type: 'image/png' });
  expect(await uploader([screenshot])).toEqual([{ path: 'asset', name: 'shot.png', kind: 'image', size: 2_000_000 }]);
  upload.mockClear();
  await expect(uploader([screenshot, new File(['text'], 'notes.txt', { type: 'text/plain' })])).rejects.toThrow('Other files are not supported yet');
  await expect(uploader([new File([new Uint8Array(25_000_001)], 'huge.png', { type: 'image/png' })])).rejects.toThrow('25 MB');
  expect(upload).not.toHaveBeenCalled(); view.unmount();
 } finally { host.dispose(); }
});
for (const intake of ['picker', 'paste', 'drop']) it(intake + ' stages a removable Jini preview through the attachment dropdown', async () => {
 const host = testStudio(); const user = userEvent.setup();
 host.props.api.settings = async () => ({ ok: true, value: status() });
 host.props.api.addons!.list = async () => ({ ok: true, value: { items: [], cursor: null } });
 host.props.api.attachments = { upload: async ({ file }) => ({ ok: true, value: { path: 'asset', name: file.name, kind: 'image', size: file.size } }) };
 try {
  await host.props.session.refresh();
  render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
  await user.click(await screen.findByRole('button', { name: 'Add context' }));
  await user.click(screen.getByRole('menuitem', { name: 'Attach files' }));
  const file = new File(['image'], 'shot.png', { type: 'image/png' });
  const transfer = { files: [file], types: ['Files'], items: [{ kind: 'file', type: file.type, getAsFile: () => file }] };
  if (intake === 'picker') await user.upload(screen.getByTestId('composer-attachment-input'), file);
  if (intake === 'paste') fireEvent.paste(screen.getByRole('textbox'), { clipboardData: transfer });
  if (intake === 'drop') fireEvent.drop(screen.getByTestId('chat-pane-file-drop-target'), { dataTransfer: transfer });
  await user.click(await screen.findByRole('button', { name: 'Remove shot.png' }));
  expect(screen.queryByTestId('composer-attachment-tray')).toBeNull();
 } finally { host.dispose(); }
});

it.each(['click', 'enter'] as const)('keeps token paste out of Jini transcript and recall on %s, clearing only after save', async method => {
  const host = testStudio(), token = 'fixture' + 'A'.repeat(60), starts: unknown[] = [], displayed: unknown[] = [];
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.tokenPaste>>>>();
  host.props.api.tokenPaste = vi.fn(() => pending.promise);
  host.props.api.start = async input => { starts.push(input.message); return { ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 61000 } }; };
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    const composer = screen.getByPlaceholderText('Ask the assistant to do something…');
    fireEvent.change(composer, { target: { value: token + ' Check it' } });
    if (method === 'click') await user.click(screen.getByRole('button', { name: 'Send' }));
    else await user.type(composer, '{Enter}');
    expect((composer as HTMLTextAreaElement).value).toBe(token + ' Check it'); expect(starts).toEqual([]);
    expect(document.querySelector('.jini-message-list')?.textContent).not.toContain(token);
    expect(JSON.stringify(localStorage)).not.toContain(token);
    await act(async () => { pending.resolve({ ok: true, value: { status: 'saved', pluginId: 'fixture', target: 'fixture-token', title: 'Fixture', text: 'Check it' } }); });
    await vi.waitFor(() => expect(starts).toHaveLength(1));
    displayed.push(document.querySelector('.jini-message-list')?.textContent);
    expect((composer as HTMLTextAreaElement).value).toBe(''); expect(JSON.stringify([starts, displayed, localStorage, host.props.session.getSnapshot()])).not.toContain(token);
    expect(screen.getByText('Saved your Fixture token securely. Checking it now.')).toBeTruthy();
  } finally { host.dispose(); }
});
it.each(['ambiguous', 'failure'] as const)('retains the unsent token draft on %s without a bubble or run', async status => {
  const host = testStudio(), token = 'fixture' + 'A'.repeat(60), start = vi.fn();
  host.props.api.start = start;
  host.props.api.tokenPaste = async () => status === 'ambiguous' ? { ok: true, value: { status } } : { ok: false, error: { code: 'unavailable', message: token, retryable: false } };
  try {
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    const composer = screen.getByPlaceholderText('Ask the assistant to do something…');
    fireEvent.change(composer, { target: { value: token } }); await user.click(screen.getByRole('button', { name: 'Send' }));
    expect((composer as HTMLTextAreaElement).value).toBe(token); expect(start).not.toHaveBeenCalled();
    expect(document.querySelector('.jini-message-list')?.textContent).not.toContain(token); expect(JSON.stringify(localStorage)).not.toContain(token);
  } finally { host.dispose(); }
});
it('shows a refusal by the composer and keeps the draft when a token-like message has no match', async () => {
  const host = testStudio(), token = 'aB3xQ9mZ'.repeat(6), start = vi.fn();
  host.props.api.start = start;
  host.props.api.tokenPaste = async () => ({ ok: true, value: { status: 'no-match' } });
  try {
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    const composer = screen.getByPlaceholderText('Ask the assistant to do something…');
    fireEvent.change(composer, { target: { value: token } }); await user.click(screen.getByRole('button', { name: 'Send' }));
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain('so it was not sent'));
    expect((composer as HTMLTextAreaElement).value).toBe(token); expect(start).not.toHaveBeenCalled();
    expect(screen.getByRole('alert').textContent).not.toContain(token);
  } finally { host.dispose(); }
});
it.each(['disabled', 'edited'] as const)('tells the owner when the send cannot finish (%s)', async problem => {
  const host = testStudio(), text = 'Open neutral-campaign-' + '0123456789abcdef'.repeat(2) + '01234567', start = vi.fn();
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.tokenPaste>>>>();
  host.props.api.start = start;
  host.props.api.tokenPaste = vi.fn(() => pending.promise);
  try {
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    const composer = screen.getByPlaceholderText('Ask the assistant to do something…');
    const send = screen.getByRole('button', { name: 'Send' }) as HTMLButtonElement;
    fireEvent.change(composer, { target: { value: text } }); await user.click(send);
    if (problem === 'disabled') send.disabled = true; else fireEvent.change(composer, { target: { value: text + ' more' } });
    await act(async () => { pending.resolve({ ok: true, value: { status: 'no-match' } }); });
    await vi.waitFor(() => expect(screen.getByRole('alert').textContent).toContain(problem === 'disabled' ? 'Could not send right now' : 'Press Send again'));
    expect((composer as HTMLTextAreaElement).value).toContain(text); expect(start).not.toHaveBeenCalled();
  } finally { host.dispose(); }
});
it('saves a token during an active run and queues only its sanitized continuation', async () => {
  const host = testStudio(), token = 'fixture' + 'A'.repeat(60), starts: string[] = [];
  const completion = Promise.withResolvers<void>();
  host.props.api.start = async input => { starts.push(input.message.text); return { ok: true, value: { runId: 'run-' + starts.length, status: 'pending', expiresAt: 61000, conversationId: 'saved-conversation' } }; };
  host.props.api.events = async function* (input) {
    if (input.runId === 'run-1') await completion.promise;
    yield { ok: true, value: { protocolVersion: 1, eventId: 'end-' + input.runId, runId: input.runId, sequence: 1, correlationId: 'correlation', traceId: 'trace', kind: 'ended', payload: { type: 'status', text: 'done' } } };
  };
  host.props.api.tokenPaste = vi.fn(async () => ({ ok: true as const, value: { status: 'saved' as const, pluginId: 'fixture', title: 'Fixture', target: 'fixture-token', text: 'Verify now' } }));
  try {
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    const composer = screen.getByPlaceholderText('Ask the assistant to do something…');
    fireEvent.change(composer, { target: { value: 'Start reading' } }); await user.click(screen.getByRole('button', { name: 'Send' }));
    await vi.waitFor(() => expect(starts).toEqual(['Start reading']));
    expect(host.props.session.getSnapshot().conversationId).toBe('saved-conversation');
    fireEvent.change(composer, { target: { value: token } });
    window.dispatchEvent(new Event('pagehide'));
    expect(JSON.stringify(localStorage)).not.toContain(token);
    // Capture must also precede Jini's active-run queue.
 await user.click(screen.getByRole('button', { name: 'Send' }));
    await vi.waitFor(() => expect(host.props.api.tokenPaste).toHaveBeenCalledTimes(1));
    expect((composer as HTMLTextAreaElement).value).toBe(''); expect(JSON.stringify([starts, localStorage])).not.toContain(token);
    await act(async () => { completion.resolve(); });
    await vi.waitFor(() => expect(starts).toEqual(['Start reading', 'My Fixture token was just saved through the secure path, so do not ask for it again. Verify it with a read and tell me what you find. I also wrote: Verify now']));
    expect(document.querySelector('.jini-message-list')?.textContent).not.toContain(token);
  } finally { completion.resolve(); host.dispose(); }
});

for (const installed of [false, true]) it('keeps the connection composer entry available with add-ons: ' + installed, async () => {
 const host = testStudio(); host.props.api.attachments = undefined;
 const addon = { id: 'fixture-plugin', kind: 'agent-plugin' as const, name: 'Fixture plugin', description: 'Fixture context', version: '1', revision: '1', enabled: true };
 host.props.api.addons!.list = async () => ({ ok: true, value: { items: installed ? [addon] : [], cursor: null } });
 try {
  const view = renderHook(() => useOMChatPane({ ...host.props, sample: true, available: true, open: true, toggle() {} }));
  await act(async () => {});
  expect(view.result.current.pane.composerSlots!.plusMenuItems).toBeUndefined();
  expect(view.result.current.pane.composerSlots!.discoveryGroups!.flatMap(group => group.items.map(item => item.label))).toEqual([...(installed ? ['Fixture plugin'] : []), 'Connect an account']);
  view.unmount();
 } finally { host.dispose(); }
});
it('shows reported CLI costs and preserves the server partial total without deriving token prices', () => {
 const events = usageEvents({ usage: { kind: 'usage', costBasis: 'reported', costUsdMicros: '125000', totalCostUsdMicros: '375000', complete: false, inputTokens: 12 } });
 expect(events[0]).toMatchObject({ kind: 'usage', costUsd: .125, inputTokens: 12 });
 expect(events[1]).toMatchObject({ kind: 'ext', name: 'om.usage-evidence', data: { costBasis: 'reported', complete: false, totalCostUsdMicros: '375000' } });
 const unknown = usageEvents({ usage: { kind: 'usage', costBasis: 'unavailable', totalCostUsdMicros: '375000', complete: false, inputTokens: 12 } });
 expect(unknown[0]).not.toHaveProperty('costUsd');
 expect(unknown[1]).toMatchObject({ data: { costBasis: 'unavailable', totalCostUsdMicros: '375000' } });
});
