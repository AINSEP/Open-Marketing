/** @vitest-environment jsdom */
/** Written-only parity regressions: published Jini controls + fixture server boundaries. */
import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { act, cleanup, fireEvent, renderHook, screen, waitFor, within } from '@testing-library/react';
import { openChatSettings, renderWithStudioUi as render } from './support/render.js';
import { userEvent } from '@testing-library/user-event';
// The real limits are large. These tests shrink them to exercise the same refusal at a size jsdom can render.
vi.mock('@open-marketing/contracts', async original => ({ ...await original<typeof import('@open-marketing/contracts')>(), chatMaxImages: 4, chatMaxAttachments: 10 }));
import { addonZipExtension, chatDocumentExtension, chatDocumentMaxBytes, chatImageMaxBytes } from '@open-marketing/contracts';
import type { AssistantSettingsStatus, AssistantSettings, AssistantUsage, ChatAttachmentRef, ConfirmationCard, RunEvent } from '@open-marketing/contracts';
import { useOMChatPane, savedMessages } from '../src/widgets/om-chat/OMChatPane.hooks.js';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { ChatApproval } from '../src/widgets/om-chat/ChatApproval.js';
import { chatRecovery, pickerAgents, pickerSelection, recoveryRuntime, runtimeChoice, runtimeInventory, runtimeReadiness, sampleRuntimes } from '../src/widgets/om-chat/runtime.rules.js';
import { approvalSummary } from '../src/widgets/om-chat/approval-summary.rules.js';
import { usageEvents } from '../src/features/chat-run/index.js';
import { updateChatSurface } from '../src/features/chat-run/model/a2ui-slot.js';
import { createHttpStudioApi, parseStudioEvent } from '../src/shared/api/index.js';
import { getAgentDef } from '@jini-ai/agent-runtime';
import { conversationUsage } from '@jini-ai/chat';
import { stubStudioDialogs, testStudio, TestChatProviders } from './support/studio.js';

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
  expect(runtimeChoice({ runtimes, selection: { agentId: 'om-runtime:sample-provider-a', model: 'sample-small', reasoning: 'max' } })).toEqual({ provider: 'sample-provider-a', model: 'sample-small', effort: 'high' });
  expect(runtimeChoice({ runtimes, selection: { agentId: 'unknown', model: 'sample-large' } })).toBeNull();
  expect(runtimeChoice({ runtimes, selection: { agentId: 'om-runtime:sample-provider-a', model: 'unadvertised' } })).toBeNull();
  const config = status();
  config.models = [{ id: 'server-model', label: 'Server model' }];
  config.runtimes = [{ ...sampleRuntimes[0], models: config.models, reasoningOptions: [] }];
  config.settings = { ...config.settings, model: 'server-model', effort: undefined };
  expect(pickerSelection({ settings: config, runtimes: runtimeInventory({ sample: false, settings: config }) })).toEqual({ agentId: 'om-runtime:sample-provider-a', model: 'server-model' });
});

it('explains a silent turn and retries it on a different runtime', () => {
  const first = { ...sampleRuntimes[0], id: 'cli:first', runtimeId: 'first', mode: 'cli' as const, name: 'First CLI' };
  const second = { ...sampleRuntimes[1], id: 'second', mode: 'model' as const, name: 'Second API' };
  const selection = { agentId: 'first', model: 'sample-large' };
  const retry = vi.fn();
  expect(recoveryRuntime({ runtimes: [second, first], current: first })?.id).toBe('second');
  expect(chatRecovery({ outcome: undefined, runtimes: [first, second], selection, lastPrompt: 'Retry me', busy: false, retry })).toBeUndefined();
  expect(chatRecovery({ outcome: { kind: 'failed', service: 'RATE_LIMITED' }, runtimes: [first, second], selection, lastPrompt: 'Retry me', busy: false, retry })?.message).toContain('has reached its usage limit.');
  const shown = chatRecovery({ outcome: { kind: 'empty' }, runtimes: [first, second], selection, lastPrompt: 'Retry me', busy: false, retry });
  expect(shown?.message).toBe('First CLI finished without a reply.');
  shown?.retry?.();
  expect(retry).toHaveBeenCalledExactlyOnceWith({ choice: { provider: 'second', model: 'sample-balanced', effort: 'low' }, text: 'Retry me' });
  expect(chatRecovery({ outcome: { kind: 'empty' }, runtimes: [first, second], selection, lastPrompt: 'Retry me', busy: true, retry })?.retry).toBeUndefined();
  // The preview workspace has no runtime to blame or switch, and preview selection never writes server settings.
  expect(chatRecovery({ outcome: { kind: 'empty' }, runtimes: [first, second], selection, lastPrompt: 'Retry me', busy: false, retry, sample: true })).toBeUndefined();
  expect(chatRecovery({ outcome: { kind: 'failed' }, runtimes: [first], selection, lastPrompt: 'Retry me', busy: false, retry }))
    .toEqual({ message: 'First CLI stopped before finishing.' });
});

it('does not treat an unsaved fallback or server preview mode as a ready vendor route', () => {
  const config = status(), choice = { provider: 'sample-provider-a' as const, model: 'sample-large', effort: 'default' };
  config.settings.mode = 'sandbox';
  expect(runtimeReadiness({ sample: false, status: config, selected: sampleRuntimes[0], choice }).ready).toBe(false);
  config.settings.mode = 'model';
  expect(runtimeReadiness({ sample: false, status: config, selected: sampleRuntimes[0], choice }).ready).toBe(true);
  expect(runtimeReadiness({ sample: false, status: config, selected: sampleRuntimes[1], choice: { provider: 'sample-provider-b', model: 'sample-balanced' } }).ready).toBe(false);
});

it('explains how to enable chat and keeps the composer typeable in sandbox without credentials', async () => {
  const host = testStudio();
  host.props.api.settings = async () => ({ ok: true, value: {
    settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, ready: true, status: 'sandbox', runtimes: [],
  } });
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    expect((screen.getByPlaceholderText('Ask the assistant to do something…') as HTMLTextAreaElement).disabled).toBe(false);
    expect(screen.getByText('No AI connected.').closest('[role="status"]')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set up AI' })).toBeTruthy();
    expect(screen.queryByText(/CLI|API model|Choose another AI/)).toBeNull();
  } finally { host.dispose(); }
});

it('allows a ready API model while a local CLI is still being discovered', async () => {
  const host = testStudio(), config = status();
  config.runtimes = [...sampleRuntimes, { id: 'cli:fixture', runtimeId: 'fixture', mode: 'cli', name: 'Fixture CLI',
    available: false, discoveryPending: true, authStatus: 'unknown', models: [], reasoningOptions: [] }];
  host.props.api.settings = async () => ({ ok: true, value: config });
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    expect(screen.queryByText('Checking your AI tools…')).toBeNull();
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>('Ask the assistant to do something…').disabled).toBe(false);
  } finally { host.dispose(); }
});

it('waits for the selected model catalog without showing a standing banner', async () => {
  const host = testStudio();
  host.props.api.settings = async () => ({ ok: true, value: {
    settings: { mode: 'cli', provider: 'fixture', runtimeId: 'fixture', model: 'default', connectionId: null },
    ready: false, status: 'ready', runtimes: [{ id: 'cli:fixture', runtimeId: 'fixture', mode: 'cli', name: 'Fixture CLI',
      available: true, discoveryPending: true, authStatus: 'unknown', models: [], reasoningOptions: [] }],
  } });
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    expect(screen.queryByText('Waiting for the active model catalog.')).toBeNull();
    expect(screen.queryByText('Checking your AI tools…')).toBeNull();
    expect(screen.getByPlaceholderText<HTMLTextAreaElement>('Ask the assistant to do something…').disabled).toBe(false);
  } finally { host.dispose(); }
});

it('accepts Send for a saved model during a cold catalog scan and starts before the other CLI settles', async () => {
  const host = testStudio();
  const settings: AssistantSettings = { mode: 'cli', provider: 'fixture-provider', runtimeId: 'fixture', model: 'saved-model', connectionId: null };
  const selected = { id: 'cli:fixture', runtimeId: 'fixture', provider: settings.provider, mode: 'cli' as const, name: 'Fixture CLI',
    available: false, discoveryPending: true, authStatus: 'unknown' as const, models: [], reasoningOptions: [] };
  const slow = { ...selected, id: 'cli:slow', runtimeId: 'slow', name: 'Slow CLI' };
  let selectedReady = false;
  host.props.api.settings = async () => ({ ok: true, value: { settings, ready: selectedReady, status: selectedReady ? 'ready' : 'unavailable',
    runtimes: [selectedReady ? { ...selected, available: true, discoveryPending: false, models: [{ id: settings.model, label: 'Saved model' }] } : selected, slow],
  } });
  const start = vi.fn(host.props.api.start);
  const save = vi.fn(host.props.api.setSettings!);
  host.props.api.start = start;
  host.props.api.setSettings = save;
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    fireEvent.change(screen.getByPlaceholderText('Ask the assistant to do something…'), { target: { value: 'Count the forms' } });
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await waitFor(() => expect(host.props.session.getSnapshot().secureNotice).toBe('Checking your AI tools. Your message will send when ready.'));
    expect(start).not.toHaveBeenCalled();
    selectedReady = true;
    await act(async () => { host.timer.advance({ ms: 1000 }); });
    await waitFor(() => expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: expect.objectContaining({ text: 'Count the forms' }),
    })));
    expect(host.props.session.getSnapshot().settings).toMatchObject({ settings, runtimes: expect.arrayContaining([slow]) });
    expect(save).not.toHaveBeenCalled();
  } finally { host.dispose(); }
});

it('renders real model and effort drop-ups in sample mode and never writes preview selections', async () => {
  const host = testStudio(), writes: unknown[] = [];
  host.props.api.setSettings = async input => { writes.push(input); return { ok: true, value: status() }; };
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    expect(screen.queryByRole('button', { name: 'Agents' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Choose agent' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Chat history' })).toBeDefined();
    expect(screen.queryByRole('combobox')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Reasoning: Low' }));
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
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() { closes++; } }), { wrapper: TestChatProviders });
    await user.click(screen.getByRole('button', { name: 'Reasoning: Low' }));
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Reasoning' })).toBeNull();
    expect(closes).toBe(0);
    await user.keyboard('{Escape}'); expect(closes).toBe(1);
  } finally { host.dispose(); }
});

it('uses the runtime picker for server effort and closes its menu before the dock', async () => {
  const host = testStudio(), writes: AssistantSettings[] = [];
  let config = status(), closes = 0;
  host.props.api.settings = async () => ({ ok: true, value: config });
  host.props.api.setSettings = async ({ settings }) => {
    writes.push(settings);
    config = { ...config, settings };
    return { ok: true, value: config };
  };
  try {
    await host.props.session.refresh();
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() { closes++; } }), { wrapper: TestChatProviders });
    const runtime = screen.getByRole('button', { name: 'Choose agent' });
    const reasoning = screen.getByRole('button', { name: 'Reasoning: Low' });
    expect(runtime.nextElementSibling).toBe(reasoning);
    expect(screen.queryByRole('combobox', { name: 'Server model reasoning' })).toBeNull();
    await user.click(reasoning);
    await screen.findByRole('menu', { name: 'Reasoning' });
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu', { name: 'Reasoning' })).toBeNull();
    expect(document.activeElement).toBe(reasoning);
    expect(closes).toBe(0);

    await user.keyboard('{Enter}');
    await screen.findByRole('menu', { name: 'Reasoning' });
    await user.keyboard('{End}{Enter}');
    await waitFor(() => expect(writes).toEqual([{ ...status().settings, effort: 'high' }]));
    expect(reasoning.textContent).toBe('High');
    expect(reasoning.getAttribute('data-agent-element')).toBe('chat-runtime-reasoning');
    await user.keyboard('{Escape}');
    expect(closes).toBe(1);
  } finally { host.dispose(); }
});

it('shows the private subagent tip for a capable CLI and dismisses it on Escape', async () => {
  const host = testStudio(), config = cliStatus();
  config.settings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-model', effort: 'high', connectionId: null };
  config.runtimes = config.runtimes?.map(runtime => runtime.runtimeId === 'codex' ? { ...runtime, supportsSubagents: true } : runtime);
  host.props.api.settings = async () => ({ ok: true, value: config });
  try {
    await host.props.session.refresh();
    const user = userEvent.setup();
    const toggle = vi.fn();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle }), { wrapper: TestChatProviders });
    const label = 'This chat can use subagents';
    const tip = screen.getByRole('button', { name: label });
    expect(tip.hasAttribute('data-agent-element')).toBe(false);
    fireEvent.focus(tip);
    expect(screen.getByText(label)).toBeTruthy();
    fireEvent.keyDown(tip, { key: 'Escape' });
    expect(screen.queryByText(label)).toBeNull();
    expect(toggle).not.toHaveBeenCalled();
    await user.pointer([{ keys: '[TouchA]', target: tip }, { keys: '[/TouchA]' }]);
    expect(tip.getAttribute('aria-expanded')).toBe('true');
  } finally { host.dispose(); }
});

it('Escape inside chat settings leaves the dock open', async () => {
  const host = testStudio(); let closes = 0;
  try {
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() { closes++; } }), { wrapper: TestChatProviders });
    openChatSettings();
    fireEvent.keyDown(screen.getByRole('dialog', { name: 'Chat settings' }), { key: 'Escape' });
    expect(closes).toBe(0);
  } finally { host.dispose(); }
});

const permissionsCopy = 'With Full CLI access on, the AI can use all its CLI tools. Open Marketing shows approval cards only for spending money, posting, sending, and deleting.';
it('shows the default native capability list in the read-only preview', async () => {
  const host = testStudio(), user = userEvent.setup();
  try {
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    openChatSettings();
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    const permissions = within(screen.getByRole('tabpanel', { name: 'Agent permissions' }));
    expect(permissions.getByText(permissionsCopy)).toBeDefined();
    for (const name of ['Full CLI access', 'Terminal commands', 'File editing', 'Subagents']) expect(permissions.getByRole<HTMLInputElement>('switch', { name }).disabled).toBe(true);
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

it('serializes overlapping selection writes and does not send after the saves fail', async () => {
  const host = testStudio(), pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.setSettings>>>>();
  let writes = 0, starts = 0;
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.setSettings = async () => { writes++; return pending.promise; };
  host.props.api.start = async () => { starts++; return { ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: false } }; };
  try {
    await host.props.session.refresh();
    const selecting = host.props.session.selectRuntime({ provider: 'sample-provider-b', model: 'sample-balanced', effort: 'high' });
    expect(host.props.session.getSnapshot().settingsPending).toBe(true);
    const queued = host.props.session.selectRuntime({ provider: 'sample-provider-c', model: 'sample-fast' });
    const sending = host.props.session.send({ text: 'Do not start with the previous model' });
    await Promise.resolve();
    expect(writes).toBe(1); expect(starts).toBe(0);
    pending.resolve({ ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: false } });
    await Promise.all([selecting, queued, sending]);
    expect(writes).toBe(2);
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

it('saves a back-to-back model and effort on the latest model before sending', async () => {
  const host = testStudio(), config = cliStatus(), writes: AssistantSettings[] = [], launched: AssistantSettings[] = [];
  const options = [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }];
  const cli = config.runtimes!.find(runtime => runtime.mode === 'cli' && runtime.available)!;
  config.runtimes = [{ ...cli, models: [...cli.models.map(model => ({ ...model, reasoning: options })), { id: 'next-model', label: 'Next model', reasoning: options }] }];
  config.settings = { ...config.settings, mode: 'cli', provider: cli.provider, runtimeId: cli.runtimeId, model: cli.models[0].id, effort: 'low' };
  config.ready = true; config.status = 'ready';
  type SettingsResult = Awaited<ReturnType<NonNullable<typeof host.props.api.settings>>>;
  const inventory = Promise.withResolvers<SettingsResult>();
  const modelSave = Promise.withResolvers<SettingsResult>(), effortSave = Promise.withResolvers<SettingsResult>();
  host.props.api.settings = async () => ({ ok: true, value: config });
  host.props.api.setSettings = async ({ settings }) => { writes.push(settings); return writes.length === 1 ? modelSave.promise : effortSave.promise; };
  host.props.api.start = async () => {
    launched.push(host.props.session.getSnapshot().settings!.settings);
    return { ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: false } };
  };
  try {
    await host.props.session.refresh();
    host.props.api.settings = () => inventory.promise;
    const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    const { selection, onSelectionChange } = view.result.current.pane;
    act(() => {
      onSelectionChange!({ ...selection!, model: 'next-model' });
      onSelectionChange!({ ...selection!, reasoning: 'high' });
    });
    const send = host.props.session.send({ text: 'Use the final selection' });
    expect(writes.map(row => [row.model, row.effort])).toEqual([['next-model', 'low']]);
    expect(launched).toEqual([]);
    await act(async () => { modelSave.resolve({ ok: true, value: { ...config, settings: writes[0] } }); });
    expect(writes.map(row => [row.model, row.effort])).toEqual([['next-model', 'low'], ['next-model', 'high']]);
    expect(launched).toEqual([]);
    await act(async () => { effortSave.resolve({ ok: true, value: { ...config, settings: writes[1] } }); await send; });
    await act(async () => { inventory.resolve({ ok: true, value: config }); });
    expect(launched).toEqual([writes[1]]);
    expect(view.result.current.pane.selection).toMatchObject({ model: 'next-model', reasoning: 'high' });
  } finally { host.dispose(); }
});

it('renames the active conversation through Jini’s title callback despite stale history', async () => {
  const host = testStudio(), user = userEvent.setup();
  const saved = { conversationId: 'found', title: 'Search-only chat', createdAt: 100, updatedAt: 100 };
  const other = { ...saved, conversationId: 'other', title: 'Other chat' };
  const renamed = { ...saved, title: 'Accepted normalized title', updatedAt: 200 };
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.conversations = async input => ({ ok: true, value: { items: input.query ? [saved] : [other], cursor: null } });
  host.props.api.conversation = async () => ({ ok: true, value: { conversation: saved, messages: [], cursor: null } });
  host.props.api.renameConversation = vi.fn(async () => {
    host.props.api.conversations = async () => ({ ok: true, value: { items: [saved, other], cursor: null } });
    return { ok: true as const, value: renamed };
  });
  const remove = vi.fn(async () => ({ ok: true as const, value: { deleted: true as const } }));
  host.props.api.deleteConversation = remove;
  const restoreDialogs = stubStudioDialogs();
  try {
    await host.props.session.refresh();
    const view = render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await user.click(screen.getByRole('button', { name: 'Chat history' }));
    await user.type(screen.getByPlaceholderText('Search conversations'), 'Search-only');
    await user.click(await screen.findByTestId('conversation-select-found'));
    const active = await waitFor(() => {
      const heading = view.container.querySelector<HTMLElement>('.jini-chat-pane__heading')!;
      const button = within(heading).getByRole('button', { name: 'Rename chat' });
      expect(button.textContent).toBe(saved.title);
      return button;
    });
    await user.click(active);
    const title = screen.getByRole('textbox', { name: 'Rename chat' });
    fireEvent.change(title, { target: { value: 'My requested title' } });
    fireEvent.keyDown(title, { key: 'Enter' });
    expect(await screen.findByText(renamed.title)).toBeDefined();
    expect(host.props.api.renameConversation).toHaveBeenCalledExactlyOnceWith({ conversationId: saved.conversationId, title: 'My requested title' });
    expect(host.props.session.getSnapshot().conversations.find(row => row.conversationId === saved.conversationId)?.title).toBe(renamed.title);
    await user.click(screen.getByRole('button', { name: 'Chat history' }));
    await user.click(screen.getByTestId('conversation-actions-found'));
    await user.click(screen.getByTestId('conversation-delete-found'));
    expect(remove).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog', { name: 'Delete conversation' });
    await user.click(within(dialog).getByRole('button', { name: 'Delete conversation' }));
    await waitFor(() => expect(host.props.session.getSnapshot().activeConversation).toBeNull());
    await act(async () => { await host.props.session.selectConversation({ conversationId: saved.conversationId }); });
    await act(async () => { await host.props.session.newConversation(); });
    expect(host.props.session.getSnapshot().activeConversation).toBeNull();
  } finally { cleanup(); restoreDialogs(); host.dispose(); }
});

it.each(['ready', 'failed'] as const)('shows history loading then %s while CLI inventory is pending', async result => {
  const host = testStudio(), user = userEvent.setup();
  const list = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.conversations>>>>();
  const inventory = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.settings>>>>();
  host.props.api.conversations = () => list.promise;
  host.props.api.settings = () => inventory.promise;
  try {
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await user.click(screen.getByRole('button', { name: 'Chat history' }));
    expect(screen.getByText('Loading chat history…')).toBeDefined();
    expect(screen.queryByText('No conversations yet')).toBeNull();
    await act(async () => {
      list.resolve(result === 'ready'
        ? { ok: true, value: { items: [{ conversationId: 'saved', title: 'Saved while scanning', createdAt: 100, updatedAt: 100 }], cursor: null } }
        : { ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: false } });
    });
    expect(screen.getByText(result === 'ready' ? 'Saved while scanning' : 'Chat history could not be loaded.')).toBeDefined();
    expect(host.props.session.getSnapshot().settings).toBeNull();
  } finally { inventory.resolve({ ok: true, value: cliStatus() }); host.dispose(); }
});

it('keeps unconnected vendors browsable with a connection explanation while sending remains disabled', async () => {
  const host = testStudio(); const config = status();
  config.ready = false; config.status = 'disconnected'; config.runtimes = config.runtimes!.map(item => ({ ...item, available: false, authStatus: 'missing', diagnostic: 'Connect in Integrations' }));
  host.props.api.settings = async () => ({ ok: true, value: config });
  try {
    await host.props.session.refresh();
    const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    expect(view.result.current.pane.byokRuntime?.models).toHaveLength(4);
    expect(view.result.current.pane.disabled).toBe(false);
    expect(view.result.current.modeText).toBe("Sample provider A can't work right now: Connect in Integrations. Choose another AI to keep chatting.");
    expect(view.result.current.pane.agents?.find(agent => agent.id === 'om-runtime:sample-provider-a')?.diagnostic).toBe('Connect in Integrations'); view.unmount();
  } finally { host.dispose(); }
});

it('keeps the composer typeable when the selected runtime cannot run and offers a way to choose another AI', async () => {
  const host = testStudio(), user = userEvent.setup(); const config = status();
  config.ready = false; config.status = 'disconnected'; config.runtimes = config.runtimes!.map(item => ({ ...item, available: false, authStatus: 'missing', diagnostic: 'Connect in Integrations' }));
  host.props.api.settings = async () => ({ ok: true, value: config });
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }));
    const box = await screen.findByPlaceholderText('Ask the assistant to do something…');
    expect(box).toHaveProperty('disabled', false);
    await user.type(box, 'still typing');
    expect(box).toHaveProperty('value', 'still typing');
    expect(screen.getByRole('button', { name: 'Set up AI' })).toBeTruthy();
  } finally { host.dispose(); }
});

it('deduplicates selected plugins without writing into the draft and removes them from the tray', async () => {
  const host = testStudio(), user = userEvent.setup();
  const addon = { id: 'fixture-plugin', kind: 'agent-plugin' as const, name: 'Fixture plugin', description: 'Fixture context', version: '1', revision: '1', enabled: true };
  host.props.api.addons!.list = async () => ({ ok: true, value: { items: [addon], cursor: null } });
  try {
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }));
    const plus = screen.getByRole('button', { name: 'Add context' });
    for (let index = 0; index < 2; index++) {
      await user.click(plus);
      await user.click(await screen.findByRole('menuitem', { name: /Fixture plugin/ }));
      expect(screen.getAllByRole('button', { name: 'Remove Fixture plugin' })).toHaveLength(1);
      expect(screen.getByPlaceholderText('Ask the assistant to do something…')).toHaveProperty('value', '');
    }
    await user.click(screen.getByRole('button', { name: 'Remove Fixture plugin' }));
    expect(screen.queryByRole('button', { name: 'Remove Fixture plugin' })).toBeNull();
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
    await user.click(screen.getByRole('button', { name: 'Allow once' }));
    expect(submitted).toEqual([{ cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' }]);
    expect(approvalSummary({ card: { ...card, allowedChoices: ['always_allow'] } }).title).toBe('Approval unavailable');
  } finally { host.dispose(); }
});

it('shows the draft, attachment names and signed-in account without opening the browser post details', async () => {
  const host = testStudio();
  const snapshot = await host.props.api.snapshot({}); if (!snapshot.ok) throw new Error('Fixture unavailable');
  const site = 'https://x.com';
  const card: ConfirmationCard = { ...snapshot.value.cards[0], allowedChoices: ['allow', 'cancel'],
    arguments: { tool: 'om_browser_commit', input: { kind: 'post', posting: { destination: site, content: 'Hello from the fixture.', media: ['post.png'] } },
      posting: { origin: site, observed: { handle: '@fixture', label: 'Fixture' }, expected: null } } };
  try {
    const view = render(createElement(ChatApproval, { ...host.props, card, sample: true }));
    const plain = view.container.querySelector('article')!;
    expect(within(plain).getByRole('heading', { name: 'Post to X as @fixture?' })).toBeDefined();
    expect(within(plain).getByText('Hello from the fixture.', { selector: 'p' })).toBeDefined();
    // On the card itself; the closed Details lists the raw inputs, this name among them.
    expect(plain.querySelector(':scope > ul')?.textContent).toBe('post.png');
    expect(within(plain).getByText('Is @fixture the right account? Approving saves it for next time.')).toBeDefined();
    expect(view.container.querySelector('details')?.open).toBe(false);
    expect(within(plain).getByText('Details')).toBeDefined();
    expect(view.container.querySelector('details')?.textContent).toContain('om_browser_commit');
    expect(within(plain).queryByRole('status')).toBeNull();
  } finally { host.dispose(); }
});

it('gives Jini token counts and time without any money', () => {
  const first = usageEvents({ usage: { kind: 'usage', inputTokens: 12, outputTokens: 3, durationMs: 8000 } });
  const unknown = usageEvents({ usage: { kind: 'usage', durationMs: 1000 } });
  for (const events of [first, unknown]) expect(events[0]).not.toHaveProperty('costUsd');
  const messages = [{ id: 'one', role: 'assistant' as const, content: 'one', events: first }, { id: 'two', role: 'assistant' as const, content: 'two', events: unknown }];
  const totals = conversationUsage({ messages });
  expect(totals.get('one')?.totalCostUsd).toBeUndefined();
  expect(totals.get('two')?.costUsd).toBeUndefined();
});

it('confines fabricated timing to sample transcript presentation', () => {
  const host = testStudio();
  try {
    const state = { ...host.props.session.getSnapshot(), messages: [{ id: 'reply', role: 'assistant' as const, text: 'Fixture' }] };
    expect(savedMessages({ state })[0].events).toBeUndefined();
    expect(savedMessages({ state, sample: true })[0].events).toContainEqual({ kind: 'usage', durationMs: 8000 });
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

it.each([
  { name: 'completion', cancelled: false, durationMs: 13000, line: 'Done · 13s' },
  { name: 'completion with tokens', cancelled: false, durationMs: 21000, outputTokens: 120, line: 'Done · 21s' },
  { name: 'cancellation', cancelled: true, durationMs: 23000, line: 'Stopped · 23s' },
] as const)('renders server usage through Jini for $name without sample timing or false success', async scenario => {
  const usage: AssistantUsage = { kind: 'usage', durationMs: scenario.durationMs, ...('outputTokens' in scenario ? { outputTokens: scenario.outputTokens } : {}) };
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
    expect(within(finishedReply).queryByText(/Estimated cost|incomplete usage|Cost unknown|Partial total|120 tokens/)).toBeNull();
    expect(host.usageRequests).toEqual(['server-run']);
    expect(host.props.session.getSnapshot().mode).toBe('model');
    expect(host.props.session.getSnapshot().status).toBe(scenario.cancelled ? 'cancelled' : 'complete');
    expect(view.container.textContent).not.toMatch(/Sample timing/);
    if (scenario.cancelled) expect(line.textContent).not.toContain('Done');
    expect(line.textContent).not.toContain('$');
  } finally { host.completion.resolve(); host.dispose(); }
});

it('a server run keeps streaming while the dock is closed and reopened', async () => {
  const host = serverUsageFixture({ cancelled: false, usage: { kind: 'usage', durationMs: 13000 } });
  const start = vi.spyOn(host.props.api, 'start'), cancel = vi.spyOn(host.props.api, 'cancel');
  try {
    await host.props.session.refresh();
    const user = userEvent.setup();
    const props = { ...host.props, sample: false, available: true, open: true, toggle() {} };
    const view = render(createElement(OMChatPane, props), { wrapper: TestChatProviders });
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
    expect(line.textContent?.replace('●', '').trim()).toBe('Done · 13s');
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
    const state = { ...host.props.session.getSnapshot(), messages: role === 'empty' ? [] : [{ id: 'message', role, text: 'Fixture' }], cards: [card, { ...card, cardId: 'second-card' }], surfaces };
    const before = structuredClone(state);
    const messages = savedMessages({ state });
    expect(messages.slice(0, state.messages.length).map(message => message.content)).toEqual(state.messages.map(message => message.text));
    expect(messages.at(-1)?.role).toBe('assistant');
    expect(messages.at(-1)?.events?.filter(event => event.kind === 'ext')).toEqual([
      { kind: 'ext', name: 'om.approval', data: { id: card.cardId } },
      { kind: 'ext', name: 'om.approval', data: { id: 'second-card' } },
      { kind: 'ext', name: 'a2ui', data: { id: 'run:surface' } },
      { kind: 'ext', name: 'a2ui', data: { id: 'run:second' } },
    ]);
    expect(state).toEqual(before);
    expect(savedMessages({ state })).toEqual(messages);
  } finally { host.dispose(); }
});

it('keeps every chart of a long chat', () => {
  const payload = ({ surfaceId }: { surfaceId: string }) => ({ type: 'a2ui' as const, version: 'v1.0' as const, surfaceId, invocationId: 'invocation', runId: 'run', frontendSessionId: 'frontend', messages: [{ version: 'v1.0' }] });
  const surfaces = Array.from({ length: 30 }, (_, index) => payload({ surfaceId: 'chart-' + index }))
    .reduce<ReturnType<typeof updateChatSurface>>((kept, next) => updateChatSurface({ surfaces: kept, payload: next }), []);
  expect(surfaces.map(surface => surface.surfaceId)).toEqual(Array.from({ length: 30 }, (_, index) => 'chart-' + index));
});

it('marks the reply whose saved charts were left out', () => {
  const host = testStudio();
  try {
    const messages = ['old', 'new'].map(runId => ({ id: runId, role: 'assistant' as const, text: runId, runId }));
    const saved = savedMessages({ state: { ...host.props.session.getSnapshot(), messages, omittedChartRunIds: ['old', 'not-loaded'] } });
    expect(saved).toHaveLength(2);
    expect(saved[0].events).toEqual([{ kind: 'text', text: 'old' }, { kind: 'ext', name: 'om.omitted-charts', data: { id: 'old' } }]);
    expect(saved[1].events).toBeUndefined();
  } finally { host.dispose(); }
});

function cliStatus(): AssistantSettingsStatus {
 const notice = getAgentDef({ id: 'antigravity' })!.fullCliAccessNote!;
 return { ...status(), settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, runtimes: [...sampleRuntimes,
  { id: 'cli:codex', provider: 'openai', mode: 'cli', runtimeId: 'codex', name: 'Codex CLI', installed: true, available: true, authStatus: 'unknown', modelsSource: 'fallback',
   models: [{ id: 'offline-model', label: 'Offline model', reasoning: [{ id: 'high', label: 'High' }] }], reasoningOptions: [] },
  { id: 'cli:opencode', provider: 'openai', mode: 'cli', runtimeId: 'opencode', name: 'OpenCode', installed: true, available: false, authStatus: 'unknown', modelsSource: 'fallback',
   models: [], reasoningOptions: [], diagnostic: 'Required native-tool OFF policy is unsupported.' },
  { id: 'cli:antigravity', provider: 'google', mode: 'cli', runtimeId: 'antigravity', name: 'Gemini (Antigravity)', installed: true, available: true, authStatus: 'unknown', modelsSource: 'fallback',
   models: [{ id: 'gemini-offline', label: 'Offline Gemini' }], reasoningOptions: [], fullAccessOnly: true, notice },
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
  const view = render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  expect(screen.getByText('Hello! Ask me to help with your marketing.')).toBeDefined();
  expect(screen.getByRole('heading', { name: 'Open Marketing assistant' })).toBeDefined();
  await act(async () => {});
  expect(writes).toEqual([{ mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-model', effort: 'high', connectionId: null }]);
  view.rerender(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: false, toggle() {} }));
  expect(writes).toHaveLength(1); expect(start).not.toHaveBeenCalled();
 } finally { start.mockRestore(); host.dispose(); }
});
it('persists the explicitly selected full-access CLI identity without an API credential', async () => {
 const host = testStudio(); const config = cliStatus(); const writes: AssistantSettings[] = [];
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => {
  writes.push(input.settings); config.settings = input.settings; config.ready = true; config.status = 'ready';
  return { ok: true, value: config };
 };
 try {
  await host.props.session.refresh(); expect(host.props.session.getSnapshot().settings?.settings.mode).toBe('sandbox');
  const initial = pickerSelection({ settings: config, runtimes: config.runtimes! }); expect(initial.agentId).not.toContain('antigravity');
  await host.props.session.selectRuntime({ provider: 'cli:codex', model: 'offline-model', effort: 'high' });
  expect(writes).toEqual([{ mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'offline-model', effort: 'high', connectionId: null }]);
  await host.props.session.selectRuntime({ provider: 'cli:antigravity', model: 'gemini-offline' });
  await host.props.session.refresh();
  const current = host.props.session.getSnapshot().settings!;
  const choice = { provider: 'cli:antigravity', model: 'gemini-offline' };
  const selected = config.runtimes!.find(item => item.runtimeId === 'antigravity');
  expect(runtimeReadiness({ sample: false, status: current, selected, choice })).toEqual({ ready: true, notice: '' });
  expect(pickerSelection({ settings: current, runtimes: config.runtimes! })).toEqual({ agentId: 'antigravity', model: 'gemini-offline' });
  expect(current.settings.runtimeId).toBe('antigravity');
 } finally { host.dispose(); }
});
it('shows honest unavailable reasons in the published picker and the exact Antigravity notice at selection', async () => {
 const host = testStudio(); const config = cliStatus();
 config.runtimes = config.runtimes!.map(row => row.runtimeId === 'opencode' ? { ...row, authStatus: 'missing' } : row);
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => ({ ok: true, value: { ...config, settings: input.settings, ready: true, status: 'ready' } });
 try {
  await host.props.session.refresh(); const user = userEvent.setup();
  render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  await user.click(screen.getByRole('button', { name: 'Choose agent' }));
  expect(screen.getByRole('radio', { name: /OpenCode/ }).textContent).toMatch(/sign-in required/i);
  expect(pickerAgents({ runtimes: config.runtimes!, selection: { agentId: 'opencode' } }).find(row => row.id === 'opencode'))
    .toMatchObject({ authStatus: 'missing', diagnostic: 'Required native-tool OFF policy is unsupported.' });
  await user.click(screen.getByRole('radio', { name: /Gemini \(Antigravity\)/ }));
  await user.hover(screen.getAllByRole('button', { name: 'Full computer access' })[0]);
  await vi.waitFor(() => expect(document.querySelector('.jini-ui-info-tip-bubble')?.textContent).toBe(config.runtimes!.find(item => item.runtimeId === 'antigravity')!.notice));
  expect(host.props.session.getSnapshot().settings).toMatchObject({ ready: true, settings: { runtimeId: 'antigravity', model: 'gemini-offline' } });
 } finally { host.dispose(); }
});

it('shows Jini run activity while buffered CLI output is empty and displays the final reply', async () => {
 const host = testStudio(), config = cliStatus(), finish = Promise.withResolvers<void>();
 config.settings = { mode: 'cli', provider: 'google', runtimeId: 'antigravity', model: 'gemini-offline', connectionId: null };
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.start = async () => ({ ok: true, value: { runId: 'cli-run', mode: 'cli', status: 'pending', expiresAt: 61000 } });
 host.props.api.events = async function* (): ReturnType<typeof host.props.api.events> {
  const header = { protocolVersion: 1 as const, runId: 'cli-run', correlationId: 'correlation', traceId: 'trace' };
  yield { ok: true, value: { ...header, eventId: 'started', sequence: 1, kind: 'started', payload: {} } };
  await finish.promise;
  yield { ok: true, value: { ...header, eventId: 'reply', sequence: 2, kind: 'delta', payload: { text: 'Buffered Gemini reply' } } };
  yield { ok: true, value: { ...header, eventId: 'ended', sequence: 3, kind: 'ended', payload: {} } };
 };
 try {
  await host.props.session.refresh();
  const user = userEvent.setup();
  render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  await user.type(screen.getByPlaceholderText('Ask the assistant to do something…'), 'Run a buffered turn');
  await user.click(screen.getByRole('button', { name: 'Send' }));
  expect(await screen.findByText(/Thinking…|Still working…/)).toBeDefined();
  expect(screen.queryByText('Buffered Gemini reply')).toBeNull();
  await act(async () => { finish.resolve(); });
  expect(await screen.findByText('Buffered Gemini reply')).toBeDefined();
 } finally { finish.resolve(); host.dispose(); }
});

it('defaults full CLI access on, persists switching it off and preserves scanning precedence', async () => {
  const host = testStudio(), user = userEvent.setup(), config = cliStatus();
  const cli = config.runtimes!.find(runtime => runtime.mode === 'cli' && runtime.available)!;
  config.settings = { ...config.settings, mode: 'cli', provider: cli.provider, runtimeId: cli.runtimeId, model: cli.models[0].id, effort: 'high' };
  host.props.api.settings = async () => ({ ok: true, value: config });
  host.props.api.setSettings = async ({ settings }) => ({ ok: true, value: { ...config, settings } });
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    openChatSettings();
    await user.click(screen.getByRole('tab', { name: 'Agent permissions' }));
    const master = screen.getByRole<HTMLInputElement>('switch', { name: 'Full CLI access' });
    expect(master.checked).toBe(true);
    expect(master.disabled).toBe(false);
    expect(screen.getByText(permissionsCopy)).toBeDefined();
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Terminal commands' }).checked).toBe(true);
    await user.click(master);
    await waitFor(() => expect(host.props.session.getSnapshot().settings?.settings.fullCliAccess).toBe(false));
    expect(master.checked).toBe(false);
    expect(screen.getByRole<HTMLInputElement>('switch', { name: 'Terminal commands' }).checked).toBe(false);
    const scanning = pickerAgents({ runtimes: [{ ...cli, authStatus: 'missing', discoveryPending: true, diagnostic: 'Login unavailable' }], selection: { agentId: cli.runtimeId! } });
    expect(scanning[0]).toMatchObject({ discoveryPending: true, authStatus: 'unknown', version: 'Scanning…' });
    const scanned = pickerAgents({ runtimes: [{ ...cli, authStatus: 'missing', diagnostic: 'Login unavailable' }], selection: { agentId: cli.runtimeId! } });
    expect(scanned[0].authStatus).toBe('missing');
  } finally { host.dispose(); }
});

it('displays the shared categorized CLI failure when terminal usage is present', async () => {
  const host = testStudio();
  host.props.api.start = async () => ({ ok: true, value: { runId: 'cli-run', mode: 'cli', status: 'pending', expiresAt: 61000 } });
  host.props.api.events = async function* () {
    yield { ok: true, value: { protocolVersion: 1, eventId: 'cli-error', runId: 'cli-run', sequence: 1, correlationId: 'correlation',
      traceId: 'trace', kind: 'error', payload: { code: 'unavailable', category: 'login_required', usage: { inputTokens: 12 } } } };
  };
  try {
    await host.props.session.send({ text: 'Check CLI login' });
    expect(host.props.session.getSnapshot()).toMatchObject({ status: 'unavailable',
      notice: 'The selected CLI needs sign-in. Sign in with that CLI in your terminal.' });
  } finally { host.dispose(); }
});

it('normalizes native success and generic error with bounded reported usage', () => {
  const event = { protocolVersion: 1, eventId: 'native-terminal', runId: 'cli-run', sequence: 1,
    correlationId: 'correlation', traceId: 'trace' };
  const usage = { inputTokens: 12, outputTokens: 4 };
  for (const [kind, fields] of [['ended', {}], ['error', { code: 'unavailable' }]] as const) {
    const payload = { ...fields, usage };
    expect(parseStudioEvent({ input: { ...event, kind, payload } })).toMatchObject({
      ok: true, value: { event: { kind, payload }, payload: { type: 'status', text: '' } },
    });
    expect(parseStudioEvent({ input: { ...event, kind, payload: { ...fields, usage: { inputTokens: -1 } } } }).ok).toBe(false);
  }
});

it('accepts the CLI facts and extra token counts that end a turn', () => {
  const event = { protocolVersion: 1, eventId: 'native-terminal', runId: 'cli-run', sequence: 1,
    correlationId: 'correlation', traceId: 'trace' };
  const report = { usage: { inputTokens: 12, cacheReadTokens: 4, reasoningTokens: 2 }, cliRun: { model: 'fixture-concrete', retries: 1 } };
  for (const [kind, fields] of [['ended', {}], ['error', { code: 'unavailable' }], ['error', { code: 'unavailable', category: 'cli_failed' }]] as const) {
    expect(parseStudioEvent({ input: { ...event, kind, payload: { ...fields, ...report } } }).ok).toBe(true);
  }
});

it('Jini normalization cannot turn a selected server-model path into a different CLI', async () => {
 const host = testStudio(); const config = cliStatus(); const writes: unknown[] = [];
 config.settings = status().settings;
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { ...config, settings: input.settings } }; };
 try {
  await host.props.session.refresh(); render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  await act(async () => {});
  expect(writes).toEqual([]); expect(host.props.session.getSnapshot().settings?.settings.mode).toBe('model');
 } finally { host.dispose(); }
});
it.each(['unavailable', 'explicit opt-out'] as const)('does not auto-select a full-access-only CLI with %s', async blocked => {
 const host = testStudio(); const config = cliStatus(); const writes: unknown[] = [];
 config.runtimes = config.runtimes!.filter(item => item.fullAccessOnly)
   .map(item => ({ ...item, available: blocked !== 'unavailable' }));
 if (blocked === 'explicit opt-out') config.settings = { ...config.settings, fullCliAccess: false };
 host.props.api.settings = async () => ({ ok: true, value: config });
 host.props.api.setSettings = async input => { writes.push(input.settings); return { ok: true, value: { ...config, settings: input.settings } }; };
 try {
  await host.props.session.refresh(); render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  await act(async () => {}); expect(writes).toEqual([]);
  expect(host.props.session.getSnapshot().settings?.settings.mode).toBe('sandbox');
 } finally { host.dispose(); }
});

for (const mode of ['model', 'cli'] as const) it(mode + ' preflights the entire attachment selection and keeps the approved file sizes', async () => {
 const host = testStudio(); const config = status();
 config.settings = { ...config.settings, mode };
 const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: attachmentReference(input) }));
 host.props.api.attachments = { upload };
 host.props.api.settings = async () => ({ ok: true, value: config });
 try {
  await host.props.session.refresh();
  const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  const uploader = view.result.current.pane.uploadAttachments!;
  const screenshot = new File([new Uint8Array(chatImageMaxBytes)], 'shot.png', { type: 'image/png' });
  const document = new File([new Uint8Array(chatDocumentMaxBytes)], 'notes.markdown');
  expect(await uploader([screenshot, document])).toEqual([screenshot, document].map(file => attachmentReference({ file })));
  upload.mockClear();
  await expect(uploader([document, new File(['inert'], 'unsupported.exe')])).rejects.toThrow('Attach a PNG');
  await expect(uploader([new File([new Uint8Array(chatImageMaxBytes + 1)], 'huge.png', { type: 'image/png' })])).rejects.toThrow('25 MiB');
  await expect(uploader([new File([new Uint8Array(chatDocumentMaxBytes + 1)], 'huge.pdf')])).rejects.toThrow('100 MiB');
  await expect(uploader([new File([], 'empty.csv')])).rejects.toThrow('at least one byte');
  expect(upload).not.toHaveBeenCalled(); view.unmount();
 } finally { host.dispose(); }
});
function imageFiles(required: { count: number; prefix: string }): File[] {
 return Array.from({ length: required.count }, (_, index) => new File(['image'], required.prefix + index + '.png', { type: 'image/png' }));
}
function fileTransfer(required: { files: File[] }) {
 return { files: required.files, types: ['Files'], items: required.files.map(file => ({ kind: 'file', type: file.type, getAsFile: () => file })) };
}
function attachmentReference(required: { file: File }): ChatAttachmentRef {
 const { name, size } = required.file;
 return { path: name, name, kind: chatDocumentExtension.test(name) || addonZipExtension.test(name) ? 'file' : 'image', size };
}
for (const intake of ['picker', 'paste', 'drop']) it(intake + ' stages four images and refuses the fifth before upload until a chip is removed', async () => {
 const host = testStudio(); const user = userEvent.setup();
 const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: attachmentReference(input) }));
 host.props.api.settings = async () => ({ ok: true, value: status() });
 host.props.api.addons!.list = async () => ({ ok: true, value: { items: [], cursor: null } });
 host.props.api.attachments = { upload };
 const add = async (input: { files: File[] }) => {
  if (intake === 'picker') await user.upload(screen.getByTestId('composer-attachment-input'), input.files);
  if (intake === 'paste') fireEvent.paste(screen.getByRole('textbox'), { clipboardData: fileTransfer(input) });
  if (intake === 'drop') fireEvent.drop(screen.getByTestId('chat-pane-file-drop-target'), { dataTransfer: fileTransfer(input) });
 };
 try {
  await host.props.session.refresh();
  render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  await user.click(await screen.findByRole('button', { name: 'Add context' }));
  await user.click(screen.getByRole('menuitem', { name: 'Attach files' }));
  const files = imageFiles({ count: 5, prefix: 'shot' });
  await add({ files: files.slice(0, 4) });
  expect(await screen.findAllByTestId('attachment-chip')).toHaveLength(4);
  await add({ files: files.slice(4) });
  expect(await screen.findByText(/Attach at most 100 images\./)).toBeDefined();
  expect(upload).toHaveBeenCalledTimes(4);
  await user.click(screen.getByRole('button', { name: 'Remove shot0.png' }));
  await add({ files: files.slice(4) });
  expect(await screen.findByRole('button', { name: 'Remove shot4.png' })).toBeDefined();
  expect(screen.getAllByTestId('attachment-chip')).toHaveLength(4);
  expect(upload).toHaveBeenCalledTimes(5);
 } finally { host.dispose(); }
});

it('stages a ZIP as a file alongside four images and still rejects a fifth image', async () => {
  const host = testStudio();
  const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: attachmentReference(input) }));
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.attachments = { upload };
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    const target = screen.getByTestId('chat-pane-file-drop-target');
    fireEvent.drop(target, { dataTransfer: fileTransfer({ files: imageFiles({ count: 4, prefix: 'shot' }) }) });
    expect(await screen.findAllByTestId('attachment-chip')).toHaveLength(4);
    const archive = new File(['zip'], 'assets.zip', { type: 'application/zip' });
    fireEvent.drop(target, { dataTransfer: fileTransfer({ files: [archive] }) });
    const removeArchive = await screen.findByRole('button', { name: 'Remove assets.zip' });
    expect(removeArchive.closest('[data-testid="attachment-chip"]')?.getAttribute('data-attachment-kind')).toBe('file');
    expect(upload).toHaveBeenLastCalledWith(expect.objectContaining({ file: archive }));
    expect(upload).toHaveBeenCalledTimes(5);
    expect(screen.getAllByTestId('attachment-chip')).toHaveLength(5);
    fireEvent.drop(target, { dataTransfer: fileTransfer({ files: imageFiles({ count: 1, prefix: 'extra' }) }) });
    expect(await screen.findByText(/Attach at most 100 images\./)).toBeDefined();
    expect(upload).toHaveBeenCalledTimes(5);
  } finally { host.dispose(); }
});

it('shares ten document slots across picker, paste and drop and waits for a message before sending', async () => {
  const host = serverUsageFixture({ cancelled: false, usage: { kind: 'usage' } });
  // Radix menus open on pointerdown, so the two menu clicks stay real; everything else is fireEvent.
  const user = userEvent.setup({ delay: null }), start = vi.spyOn(host.props.api, 'start');
  const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: attachmentReference(input) }));
  host.props.api.attachments = { upload };
  const files = ['pdf', 'csv', 'txt', 'md', 'markdown', 'json', 'csv', 'txt', 'md', 'json', 'pdf']
    .map((extension, index) => new File(['fixture bytes'], 'document-' + index + '.' + extension));
  const drop = (input: { files: File[] }) => fireEvent.drop(screen.getByTestId('chat-pane-file-drop-target'), { dataTransfer: fileTransfer(input) });
  // fireEvent plus one act per intake flushes the upload promises; userEvent paced every event on real timers.
  const add = async (input: { files: File[] }) => { await act(async () => { drop(input); }); };
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await user.click(await screen.findByRole('button', { name: 'Add context' }));
    await user.click(screen.getByRole('menuitem', { name: 'Attach files' }));
    await act(async () => { fireEvent.change(screen.getByTestId('composer-attachment-input'), { target: { files: files.slice(0, 4) } }); });
    await screen.findByRole('button', { name: 'Remove document-3.md' });

    await add({ files: [files[4], new File(['inert'], 'blocked.exe')] });
    await screen.findByText(/Attach a PNG/);
    expect(upload).toHaveBeenCalledTimes(4);
    expect(screen.getAllByTestId('attachment-chip')).toHaveLength(4);

    await act(async () => { fireEvent.paste(screen.getByRole('textbox'), { clipboardData: fileTransfer({ files: files.slice(4, 7) }) }); });
    await screen.findByRole('button', { name: 'Remove document-6.csv' });
    await add({ files: files.slice(7, 10) });
    await screen.findByRole('button', { name: 'Remove document-9.json' });
    await add({ files: files.slice(10) });
    await screen.findByText('Attach at most 200 files.');
    expect(upload).toHaveBeenCalledTimes(10);
    fireEvent.click(screen.getByRole('button', { name: 'Remove document-0.pdf' }));
    await add({ files: files.slice(10) });
    await screen.findByRole('button', { name: 'Remove document-10.pdf' });
    expect(screen.getAllByTestId('attachment-chip')).toHaveLength(10);
    const send = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
    expect(send.disabled).toBe(true);
    expect(start).not.toHaveBeenCalled();
    const text = 'Summarize these documents.';
    fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    await screen.findByText('Server reply');
    expect(start).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.objectContaining({ text }),
      attachments: files.slice(1).map(file => attachmentReference({ file })),
    }));
  } finally { host.completion.resolve(); host.dispose(); }
});

it('rolls back only the failed selection even when its first upload acknowledgement is lost', async () => {
  const host = testStudio();
  const uploads: { batchId: string | null; kind: string | null }[] = [], cleaned: string[] = [];
  const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.props.runtime, observer: { observe() {} },
    async fetch(url, init) {
      if (init?.method === 'DELETE') {
        cleaned.push(JSON.parse(String(init.body)).batchId);
        return Response.json({ ok: true, value: { rolledBack: true } });
      }
      const { searchParams } = new URL(String(url));
      uploads.push({ batchId: searchParams.get('batch'), kind: searchParams.get('kind') });
      expect(init?.signal?.aborted).toBe(false);
      const file = init?.body as File;
      if (file.name === 'lost.txt') throw new Error('Fixture lost the response');
      if (file.name === 'rejected.pdf') return Response.json({ ok: false,
        error: { code: 'invalid_input', message: 'Fixture rejected the document.', retryable: false } }, { status: 400 });
      return Response.json({ ok: true, value: attachmentReference({ file }) });
    } });
  host.props.api.attachments = api.attachments;
  try {
    const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    const upload = view.result.current.pane.uploadAttachments!;
    const [kept, partial, rejected, lost, skipped] = ['kept.txt', 'partial.csv', 'rejected.pdf', 'lost.txt', 'skipped.md']
      .map(name => new File(['fixture'], name));
    await expect(upload([kept])).resolves.toEqual([attachmentReference({ file: kept })]);
    await expect(upload([partial, rejected])).rejects.toThrow('This PDF could not be read. Choose a readable PDF and try again. Fixture rejected the document.');
    await expect(upload([lost, skipped])).rejects.toThrow('outcome unknown');
    expect(uploads).toHaveLength(4);
    expect(uploads.map(upload => upload.kind)).toEqual(Array(4).fill('document'));
    const [first, second, sameSelection, third] = uploads.map(upload => upload.batchId);
    expect(new Set([first, second, third]).size).toBe(3);
    expect(sameSelection).toBe(second);
    expect(cleaned).toEqual([second, third]);
  } finally { host.dispose(); }
});

it('deletes the whole upload batch when the first success response has no attachment reference', async () => {
  const host = testStudio();
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, init) => {
    if (init?.method === 'DELETE') {
      expect(init.signal?.aborted).toBe(false);
      return Response.json({ ok: true, value: { rolledBack: true } });
    }
    return Response.json({ ok: true, value: {} });
  });
  host.props.api.attachments = createHttpStudioApi({
    baseUrl: 'http://localhost', runtime: host.props.runtime, fetch, observer: { observe() {} },
  }).attachments;
  try {
    const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await act(async () => {
      await expect(view.result.current.pane.uploadAttachments!([new File(['fixture'], 'first.txt')])).rejects.toThrow('Boundary validation failed');
    });
    expect(fetch).toHaveBeenCalledTimes(2);
    const [[uploadUrl, upload], [deleteUrl, rollback]] = fetch.mock.calls;
    const batchId = new URL(String(uploadUrl)).searchParams.get('batch');
    expect(upload?.method).toBe('POST');
    expect(batchId).toEqual(expect.any(String));
    expect(new URL(String(deleteUrl)).pathname).toBe('/api/attachments');
    expect(rollback?.method).toBe('DELETE');
    expect(JSON.parse(String(rollback?.body))).toEqual({ batchId, paths: [] });
  } finally { host.dispose(); }
});

it('opens a document from reloaded chat history through the scoped media download URL', async () => {
  const host = testStudio(), user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.props.runtime, fetch: vi.fn(), observer: { observe() {} } });
  host.props.api.media = api.media;
  host.props.api.conversation = async () => ({ ok: true, value: {
    conversation: { conversationId: 'restored', title: 'Saved document chat', createdAt: 100, updatedAt: 100 },
    messages: [{ id: 'saved-message', role: 'user', text: 'Review the attachment.',
      attachments: [{ path: 'saved-document', kind: 'file', name: 'saved-plan.pdf', size: 12 }] }], cursor: null,
  } });
  try {
    await host.props.session.selectConversation({ conversationId: 'restored' });
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await user.click(await screen.findByRole('button', { name: 'Open saved-plan.pdf' }));
    expect(open).toHaveBeenCalledWith('/api/media/saved-document/content', '_blank', 'noopener');
  } finally { open.mockRestore(); host.dispose(); }
});

it('previews a CSV from reloaded chat history instead of downloading it', async () => {
  const host = testStudio(), user = userEvent.setup();
  const open = vi.spyOn(window, 'open').mockReturnValue(null);
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockResolvedValueOnce(Response.json({ ok: false, error: { code: 'unavailable', message: 'Saved file is gone', retryable: false } }, { status: 404 }))
    .mockResolvedValue(new Response('keyword,clicks\nlipstick,12\n'));
  const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.props.runtime, fetch, observer: { observe() {} } });
  host.props.api.media = api.media;
  host.props.api.conversation = async () => ({ ok: true, value: {
    conversation: { conversationId: 'restored-csv', title: 'Saved CSV chat', createdAt: 100, updatedAt: 100 },
    messages: [{ id: 'saved-message', role: 'user', text: 'Review the attachment.',
      attachments: [{ path: 'saved-csv', kind: 'file', name: 'keywords.csv', size: 27 }] }], cursor: null,
  } });
  try {
    await host.props.session.selectConversation({ conversationId: 'restored-csv' });
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    const chip = await screen.findByRole('button', { name: 'Open keywords.csv' });
    await user.click(chip);
    expect(await screen.findByText('keywords.csv: Saved file is gone')).toBeTruthy();
    await user.click(chip);
    expect(await screen.findByRole('cell', { name: 'lipstick', hidden: true })).toBeTruthy();
    expect(String(fetch.mock.calls[0]![0])).toBe('http://localhost/api/media/saved-csv/content');
    expect(open).not.toHaveBeenCalled();
  } finally { open.mockRestore(); host.dispose(); }
});

it('reserves overlapping batches before upload and releases failed or aborted reservations on reset and retry', async () => {
 const host = testStudio(), files = imageFiles({ count: 4, prefix: 'batch' });
 const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.attachments>['upload']>>>();
 const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: attachmentReference(input) }));
 host.props.api.attachments = { upload: vi.fn((input: { file: File }) => input.file === files[1] ? pending.promise : upload(input)) };
 try {
  const view = renderHook(() => useOMChatPane({ ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  const controller = new AbortController(), second = { batchId: 'other', signal: new AbortController().signal };
  const uploader = view.result.current.pane.uploadAttachments!;
  const incoming = uploader(files, { signal: controller.signal, batchId: 'in-flight' });
  await act(async () => { await expect(uploader([files[0]], second)).resolves.toEqual([]); });
  expect(upload).toHaveBeenCalledTimes(1);
  pending.resolve({ ok: false, error: { code: 'unavailable', message: 'Fixture upload failed', retryable: false } });
  await expect(incoming).rejects.toThrow('Fixture upload failed');
  const delayed = Promise.withResolvers<Awaited<ReturnType<typeof upload>>>();
  host.props.api.attachments.upload = vi.fn((input: { file: File }) => input.file === files[0] ? delayed.promise : upload(input));
  const aborted = uploader(files, { signal: controller.signal, batchId: 'in-flight' });
  const cancelled = expect(aborted).rejects.toThrow(/abort|cancel/i);
  controller.abort();
  const retry = imageFiles({ count: 4, prefix: 'retry' });
  await act(async () => { await expect(uploader(retry, second)).resolves.toHaveLength(4); });
  delayed.resolve({ ok: true, value: attachmentReference({ file: files[0] }) });
  await cancelled;
  await act(async () => { await expect(uploader([files[0]], second)).resolves.toEqual([]); });
  host.props.api.attachments.upload = upload;
  await act(async () => { await host.props.session.newConversation(); });
  await act(async () => { await expect(view.result.current.pane.uploadAttachments!(files, second)).resolves.toHaveLength(4); });
 } finally { host.dispose(); }
});

it('keeps a file selected in an empty composer until an explicit send', async () => {
  const host = serverUsageFixture({ cancelled: false, usage: { kind: 'usage' } });
  const user = userEvent.setup();
  const file = new File(['draft attachment'], 'notes.txt');
  const start = vi.fn(host.props.api.start);
  host.props.api.start = start;
  host.props.api.attachments = { upload: async input => ({ ok: true, value: attachmentReference(input) }) };
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await user.upload(screen.getByTestId('composer-attachment-input'), file);
    const staged = within(await screen.findByTestId('composer-attachment-tray'));
    expect(await staged.findByRole('button', { name: 'Remove notes.txt' })).toBeDefined();
    expect(start).not.toHaveBeenCalled();
    await user.type(screen.getByPlaceholderText('Ask the assistant to do something…'), 'Read these notes');
    expect(start).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(start).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      message: expect.objectContaining({ role: 'user', text: 'Read these notes' }), attachments: [attachmentReference({ file })],
    })));
  } finally { host.completion.resolve(); host.dispose(); }
});

it('counts queued images and documents until cancellation or run acceptance and opens capacity for the next turn', async () => {
  const host = serverUsageFixture({ cancelled: false, usage: { kind: 'usage' } });
  const received: (readonly ChatAttachmentRef[])[] = [];
  const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: attachmentReference(input) }));
  const files = imageFiles({ count: 5, prefix: 'queued' });
  const batch = [...files.slice(0, 4), new File(['queued attachment'], 'notes.txt')];
  const start = host.props.api.start;
  host.props.api.start = async input => { received.push(input.attachments ?? []); return start(input); };
  host.props.api.attachments = { upload };
  const drop = (input: { files: File[] }) => fireEvent.drop(screen.getByTestId('chat-pane-file-drop-target'), { dataTransfer: fileTransfer(input) });
  const stageBatch = async () => {
    await act(async () => { drop({ files: batch }); });
    const staged = within(screen.getByTestId('composer-attachment-tray'));
    for (const file of batch) expect(staged.getByRole('button', { name: 'Remove ' + file.name })).toBeDefined();
  };
  const send = ({ text }: { text: string }) => {
    fireEvent.change(screen.getByPlaceholderText('Ask the assistant to do something…'), { target: { value: text } });
    fireEvent.click(screen.getByRole('button', { name: 'Send' }));
  };
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    send({ text: 'Begin run' });
    await screen.findByText('Server reply');
    await stageBatch();
    send({ text: 'Queue these files' });
    const queued = await screen.findByTestId('chat-pane-queued');
    for (const file of batch) expect(within(queued).getByRole('button', { name: 'Open ' + file.name })).toBeDefined();
    drop({ files: files.slice(4) });
    expect(await screen.findByText(/Attach at most 100 images\./)).toBeDefined();
    expect(upload).toHaveBeenCalledTimes(5);
    fireEvent.click(within(queued).getByRole('button', { name: 'Remove queued message' }));
    expect(screen.queryByTestId('chat-pane-queued')).toBeNull();
    await stageBatch();
    send({ text: 'Queue replacement files' });
    await screen.findByTestId('chat-pane-queued');
    drop({ files: files.slice(4) });
    expect((await screen.findByText(/Attach at most 100 images\./)).getAttribute('role')).toBe('alert');
    expect(upload).toHaveBeenCalledTimes(10);
    await act(async () => { host.completion.resolve(); });
    await waitFor(() => expect(received.map(refs => refs.length)).toEqual([0, 5]));
    drop({ files: files.slice(4) });
    expect(await screen.findByRole('button', { name: 'Remove queued4.png' })).toBeDefined();
    expect(received[1].map(ref => ref.path)).toEqual(batch.map(file => file.name));
  } finally { host.completion.resolve(); host.dispose(); }
});

it('clamps a saved FAB position and keeps keyboard activation', async () => {
  const host = testStudio(), user = userEvent.setup(), toggle = vi.fn();
  localStorage.setItem('om.chat-fab.v1', JSON.stringify({ x: -500, y: 1_000_000 }));
  try {
    render(createElement(OMChatPane, { ...host.props, storage: localStorage, sample: true, available: true, open: false, toggle }), { wrapper: TestChatProviders });
    const button = screen.getByRole<HTMLButtonElement>('button', { name: 'Open assistant' });
    expect(parseFloat(button.style.right)).toBe(window.innerWidth - 56 - 20);
    expect(parseFloat(button.style.bottom)).toBe(20);
    expect(JSON.parse(localStorage.getItem('om.chat-fab.v1')!)).toEqual({ rightFraction: 1, bottomFraction: 0 });
    button.focus();
    await user.keyboard('{Enter}');
    expect(toggle).toHaveBeenCalledTimes(1);
  } finally { host.dispose(); }
});

it.each(['click', 'enter'] as const)('keeps token paste out of Jini transcript and recall on %s, clearing only after save', async method => {
  const host = testStudio(), token = 'fixture' + 'A'.repeat(60), starts: unknown[] = [], displayed: unknown[] = [];
  const pending = Promise.withResolvers<Awaited<ReturnType<NonNullable<typeof host.props.api.tokenPaste>>>>();
  const completion = Promise.withResolvers<void>();
  host.props.api.tokenPaste = vi.fn(() => pending.promise);
  host.props.api.start = async input => { starts.push(input.message); return { ok: true, value: { runId: 'run-1', status: 'pending', expiresAt: 61000 } }; };
  host.props.api.events = async function* () {
    await completion.promise;
  };
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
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
  } finally { host.dispose(); completion.resolve(); }
});
it.each(['ambiguous', 'failure'] as const)('retains the unsent token draft on %s without a bubble or run', async status => {
  const host = testStudio(), token = 'fixture' + 'A'.repeat(60), start = vi.fn();
  host.props.api.start = start;
  host.props.api.tokenPaste = async () => status === 'ambiguous' ? { ok: true, value: { status } } : { ok: false, error: { code: 'unavailable', message: token, retryable: false } };
  try {
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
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
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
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
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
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
    const user = userEvent.setup(); render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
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
  const view = renderHook(() => useOMChatPane({ ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
  await act(async () => {});
  expect(view.result.current.composerCapabilities.groups.flatMap(group => group.items.map(item => item.label))).toEqual([...(installed ? ['Fixture plugin'] : []), 'Connect an account']);
  view.unmount();
 } finally { host.dispose(); }
});
it('keeps reported token counts and leaves unreported ones absent', () => {
 const events = usageEvents({ usage: { kind: 'usage', inputTokens: 12, durationMs: 4000 } });
 expect(events[0]).toMatchObject({ kind: 'usage', inputTokens: 12, durationMs: 4000 });
 expect(events[0]).not.toHaveProperty('costUsd');
 expect(events[1]).toEqual({ kind: 'ext', name: 'om.usage-tokens', data: { count: 12 } });
});

it.each([false, true])('uses the saved stop-on-close preference while a reply is running (%s)', async stopOnClose => {
  const host = serverUsageFixture({ usage: { kind: 'usage' }, cancelled: false });
  const snapshot = status();
  snapshot.settings.chatBehavior = { stopOnClose, alwaysOn: false, compactHistory: false };
  host.props.api.settings = async () => ({ ok: true, value: snapshot });
  const cancel = vi.fn(async ({ runId }: { runId: string }) => ({ ok: true as const, value: { runId, status: 'cancelled' as const } }));
  host.props.api.cancel = cancel;
  try {
    await host.props.session.refresh();
    const user = userEvent.setup();
    const props = { ...host.props, sample: false, available: true, open: true, toggle() {} };
    const view = render(createElement(OMChatPane, props));
    openChatSettings();
    await user.click(screen.getByRole('tab', { name: 'Agent behavior' }));
    expect((screen.getByRole('switch', { name: 'Stop the AI when I close the chat' }) as HTMLInputElement).checked).toBe(stopOnClose);
    expect((screen.getByRole('switch', { name: 'Always on' }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('switch', { name: 'Compact chat history' }) as HTMLInputElement).checked).toBe(false);
    expect((screen.getByRole('switch', { name: 'Use multiple agents' }) as HTMLInputElement).checked).toBe(true);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Close' }));
    await user.type(screen.getByPlaceholderText('Ask the assistant to do something…'), 'Report progress');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByText('Server reply');
    view.rerender(createElement(OMChatPane, { ...props, open: false }));
    expect(cancel).toHaveBeenCalledTimes(stopOnClose ? 1 : 0);
    if (stopOnClose) expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ runId: 'server-run', reason: 'owner' }));
  } finally { host.completion.resolve(); host.dispose(); }
});

it('keeps two pending operations distinct across redelivery and a fresh chat session', async () => {
  const host = testStudio(), reloaded = testStudio();
  const secondReady = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const conversationId = 'approval-thread';
  const runId = 'approval-run';
  const first: ConfirmationCard = { cardId: 'approve-one', operationId: 'operation-one', argumentsDigest: 'a'.repeat(64),
    classification: 'destructive', expiresAt: 60000, allowedChoices: ['allow', 'cancel'],
    arguments: { tool: 'om_conversations_delete', input: { conversationId: 'first-target' } } };
  const second: ConfirmationCard = { ...first, cardId: 'approve-two', operationId: 'operation-two', argumentsDigest: 'b'.repeat(64),
    arguments: { tool: 'om_conversations_delete', input: { conversationId: 'second-target' } } };
  const approvalCard = vi.fn(async ({ cardId }: { cardId: string }) => ({ ok: true as const, value: cardId === first.cardId ? first : second }));
  const submit = vi.fn(host.props.api.approve);
  host.props.api.approve = submit;
  reloaded.props.api.approve = submit;
  host.props.api.settings = async () => ({ ok: true, value: status() });
  host.props.api.start = async () => ({ ok: true, value: { runId, conversationId, status: 'pending', expiresAt: 61000 } });
  host.props.api.events = async function* (): ReturnType<typeof host.props.api.events> {
    const identity = { protocolVersion: 1 as const, runId, correlationId: 'correlation', traceId: 'trace' };
    yield { ok: true, value: { ...identity, eventId: 'first', sequence: 1, kind: 'tool_requested', payload: { type: 'confirmation', card: first } } };
    await secondReady.promise;
    yield { ok: true, value: { ...identity, eventId: 'delta', sequence: 2, kind: 'delta', payload: { type: 'text_delta', text: 'Two operations await approval.' } } };
    yield { ok: true, value: { ...identity, eventId: 'second', sequence: 3, kind: 'tool_requested', payload: { type: 'confirmation', card: second } } };
    yield { ok: true, value: { ...identity, eventId: 'repeat', sequence: 4, kind: 'tool_requested', payload: { type: 'confirmation', card: first } } };
    await finish.promise;
  };
  reloaded.props.api.approvalCard = approvalCard;
  reloaded.props.api.conversation = async ({ conversationId: id }) => ({ ok: true, value: {
    conversation: { conversationId: id, title: 'Fixture chat', createdAt: 1, updatedAt: 1 }, cursor: null,
    messages: id === conversationId ? [{ id: 'saved-reply', role: 'assistant', text: 'Two operations await approval.',
      runId, approvalCardIds: [first.cardId, second.cardId] }] : [],
  } });
  const assertCards = async () => {
    const reply = (await screen.findByText('Two operations await approval.')).closest<HTMLElement>('.jini-message-assistant')!;
    await waitFor(() => expect(within(reply).getAllByRole('button', { name: 'Allow once' })).toHaveLength(2));
    expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(2);
  };
  try {
    await host.props.session.refresh();
    const view = render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    const user = userEvent.setup();
    await user.type(screen.getByPlaceholderText('Ask the assistant to do something…'), 'Review two operations');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await screen.findByRole('button', { name: 'Allow once' });
    await act(async () => { secondReady.resolve(); });
    await assertCards();
    view.unmount();
    render(createElement(OMChatPane, { ...reloaded.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await act(async () => reloaded.props.session.selectConversation({ conversationId: 'other-thread' }));
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    await act(async () => reloaded.props.session.selectConversation({ conversationId }));
    await assertCards();
    expect(approvalCard.mock.calls.map(([{ cardId }]) => cardId).sort()).toEqual([first.cardId, second.cardId]);
    expect(submit).not.toHaveBeenCalled();
  } finally { secondReady.resolve(); finish.resolve(); host.dispose(); reloaded.dispose(); }
});

it('renders the approval decision beside its saved assistant reply after reopening a chat', async () => {
  const host = testStudio();
  const card: ConfirmationCard = { cardId: 'decided-card', operationId: 'delete-operation', argumentsDigest: 'a'.repeat(64),
    classification: 'destructive', expiresAt: 0, allowedChoices: ['allow', 'cancel'], decision: 'denied',
    arguments: { tool: 'om_conversations_delete', input: { conversationId: 'old-conversation' } } };
  host.props.api.approvalCard = vi.fn(async () => ({ ok: true as const, value: card }));
  host.props.api.conversation = async ({ conversationId }) => ({ ok: true, value: {
    conversation: { conversationId, title: 'Saved approval', createdAt: 1, updatedAt: 1 }, cursor: null,
    messages: [{ id: 'saved-reply', role: 'assistant', text: 'I kept the conversation.', approvalCardIds: [card.cardId] }],
  } });
  try {
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    await act(async () => host.props.session.selectConversation({ conversationId: 'saved-conversation' }));
    expect(await screen.findByText('Denied · Delete this conversation?')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    expect(host.props.api.approvalCard).toHaveBeenCalledWith(expect.objectContaining({ cardId: card.cardId }));
  } finally { host.dispose(); }
});

it('uses the built-in live plugin strip and sends its exclusion only for the same chat', async () => {
  const host = testStudio(), starts: Array<string[] | undefined> = [];
  const conversationId = 'usage-chat';
  host.props.api.addons!.list = async () => ({ ok: true, value: { items: [
    { id: 'fixture-guide', name: 'Workspace field guide', kind: 'agent-plugin', version: '1', revision: '1', description: '', enabled: true },
  ], cursor: null } });
  host.props.api.conversation = async ({ conversationId }) => ({ ok: true, value: { conversation: { conversationId, title: 'Chat', createdAt: 1, updatedAt: 1 }, messages: [], cursor: null } });
  host.props.api.start = async input => {
    starts.push(input.excludedAgentPluginIds);
    return { ok: true, value: { runId: 'run-' + starts.length, status: 'pending', expiresAt: 61000, conversationId: input.conversationId ?? conversationId } };
  };
  host.props.api.events = async function* (input) {
    const first = input.runId === 'run-1';
    const identity = { protocolVersion: 1 as const, runId: input.runId, correlationId: 'correlation', traceId: 'trace' };
    const events: RunEvent[] = [
      { ...identity, eventId: 'usage', sequence: 1, kind: 'agent_plugins', payload: {
        type: 'agent_plugins', conversationId: input.runId === 'run-3' ? 'other-chat' : conversationId,
        state: { decision: null, excluded: [] }, plugins: first ? [{ id: 'fixture-guide', name: 'fixture-guide' }] : [],
      } },
      { ...identity, eventId: 'end', sequence: 2, kind: 'ended', payload: {} },
    ];
    for (const value of events) yield { ok: true, value };
  };
  try {
    const user = userEvent.setup();
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    const composer = screen.getByPlaceholderText('Ask the assistant to do something…');
    fireEvent.change(composer, { target: { value: 'Load guidance' } });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await user.click(await screen.findByRole('button', { name: 'Stop using Workspace field guide' }));
    expect(screen.queryByRole('button', { name: 'Stop using Workspace field guide' })).toBeNull();
    await waitFor(() => expect(host.props.session.getSnapshot().status).toBe('complete'));
    fireEvent.change(composer, { target: { value: 'Follow up' } });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(starts).toEqual([undefined, ['fixture-guide']]));
    await waitFor(() => expect(host.props.session.getSnapshot().status).toBe('complete'));
    await act(async () => host.props.session.selectConversation({ conversationId: 'other-chat' }));
    fireEvent.change(screen.getByPlaceholderText('Ask the assistant to do something…'), { target: { value: 'Different chat' } });
    await user.click(screen.getByRole('button', { name: 'Send' }));
    await waitFor(() => expect(starts).toEqual([undefined, ['fixture-guide'], undefined]));
  } finally { host.dispose(); }
});

it('restores staged files only in their workspace and remembers removal without uploading again', async () => {
  const host = testStudio();
  const user = userEvent.setup();
  const upload = vi.fn(async (input: { file: File }) => ({ ok: true as const, value: attachmentReference(input) }));
  host.props.api.attachments = { upload };
  const runtime = { ...host.props.runtime, draftStorage: localStorage };
  const mount = ({ workspace }: { workspace: string }) => render(createElement(OMChatPane, {
    ...host.props, workspace, runtime, sample: false, available: true, open: true, toggle() {},
  }), { wrapper: TestChatProviders });
  const remove = () => screen.queryByRole('button', { name: 'Remove notes.txt' });
  try {
    await host.props.session.refresh();
    const initial = mount({ workspace: 'first' });
    await user.upload(screen.getByTestId('composer-attachment-input'), new File(['draft attachment'], 'notes.txt'));
    await screen.findByRole('button', { name: 'Remove notes.txt' });
    initial.unmount();
    const other = mount({ workspace: 'second' });
    expect(remove()).toBeNull();
    other.unmount();
    const reopened = mount({ workspace: 'first' });
    expect(remove()).not.toBeNull();
    await user.click(remove()!);
    reopened.unmount();
    mount({ workspace: 'first' });
    expect(remove()).toBeNull();
    expect(upload).toHaveBeenCalledOnce();
  } finally { host.dispose(); }
});

it('returns focus to the actual agent picker opener on Escape', async () => {
  const host = testStudio();
  host.props.api.settings = async () => ({ ok: true, value: {
    settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, ready: true, status: 'sandbox', runtimes: [],
  } });
  try {
    await host.props.session.refresh();
    render(createElement(OMChatPane, { ...host.props, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    const user = userEvent.setup();
    for (const name of ['Set up AI', 'Choose agent']) {
      const opener = screen.getByRole('button', { name });
      opener.focus();
      await user.keyboard('{Enter}');
      const dialog = await screen.findByRole('dialog', { name: 'Choose agent' });
      await user.keyboard('{Escape}');
      host.timer.advance({ ms: 0 });
      expect(dialog.isConnected).toBe(false);
      expect(document.activeElement).toBe(opener);
    }
  } finally { host.dispose(); }
});
