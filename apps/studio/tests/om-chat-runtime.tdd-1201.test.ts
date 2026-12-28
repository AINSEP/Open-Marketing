/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, renderHook, screen, waitFor } from '@testing-library/react';
import { createElement } from 'react';
import { assistantSettingsSchema } from '@open-marketing/contracts';
import type { AssistantSettings, AssistantSettingsStatus, Outcome } from '@open-marketing/contracts';
import { usePortSnapshot } from '../src/shared/ui/index.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createHttpStudioApi } from '../src/shared/api/index.js';
import { useOMChatRuntime } from '../src/widgets/om-chat/OMChatRuntime.hooks.js';
import { OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import type { Runtime } from '../src/widgets/om-chat/runtime.rules.js';
import { sampleRuntimes } from '../src/widgets/om-chat/runtime.rules.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

const effort = [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }];
const codex: Runtime = { id: 'cli:codex', name: 'Codex CLI', mode: 'cli', runtimeId: 'codex',
  provider: 'openai', installed: true, available: true, authStatus: 'ok', modelsSource: 'live', supportsSubagents: true,
  models: [{ id: 'local-model', label: 'Local model', reasoning: effort }], reasoningOptions: [{ id: 'default', label: 'Default' }] };
const fullAccess: Runtime = { ...codex, id: 'cli:full-access', runtimeId: 'full-access', fullAccessOnly: true };
const offline: Runtime = { ...codex, id: 'cli:opencode', name: 'OpenCode', runtimeId: 'opencode', available: false, authStatus: 'missing' };
const sandbox: AssistantSettings = { mode: 'sandbox', model: 'sandbox', connectionId: null };
const connected: AssistantSettings = { mode: 'model', provider: 'sample-provider-a', model: 'sample-large',
  connectionId: 'connected-a', effort: 'low' };
const local: AssistantSettings = { mode: 'cli', provider: 'openai', runtimeId: 'codex', model: 'local-model', connectionId: null, effort: 'low' };
const localSelection = { agentId: 'codex', model: 'local-model', reasoning: 'low' };
const secondSelection = { agentId: 'om-runtime:sample-provider-b', model: 'sample-balanced', reasoning: 'low' };
const unavailable = { ok: false, error: { code: 'unavailable', message: 'Settings service unavailable', retryable: true } } as const;

const hosts: ReturnType<typeof testStudio>[] = [];
afterEach(() => {
  cleanup();
  hosts.splice(0).forEach(host => host.dispose());
});

async function fixture(required: { settings?: AssistantSettings; runtimes?: Runtime[] } = {}) {
  const host = testStudio();
  hosts.push(host);
  const { api, session, runtime } = host.props;
  let server: AssistantSettingsStatus = { settings: required.settings ?? connected, runtimes: required.runtimes ?? [codex, ...sampleRuntimes],
    ready: required.settings?.mode !== 'sandbox', status: required.settings?.mode === 'sandbox' ? 'sandbox' : 'ready' };
  const commit = (settings: AssistantSettings): Outcome<AssistantSettingsStatus> => {
    const parsed = assistantSettingsSchema.parse(settings);
    const id = parsed.mode === 'cli' ? 'cli:' + parsed.runtimeId : parsed.provider;
    const advertised = server.runtimes?.find(runtime => runtime.id === id);
    if (!advertised || !advertised.models.some(model => model.id === parsed.model)) throw new Error('Unadvertised settings write');
    server = { ...server, settings: parsed, ready: advertised.available, status: advertised.available ? 'ready' : 'unavailable' };
    return { ok: true, value: server };
  };
  api.settings = async () => ({ ok: true, value: server });
  api.setSettings = async ({ settings }) => commit(settings);
  await session.refresh();
  const renderRuntime = (initialProps: { busy: boolean; sample: boolean; available: boolean } = { busy: false, sample: false, available: true }) =>
    renderHook(props => useOMChatRuntime({ ...props, state: usePortSnapshot(session), session }), { initialProps });
  return { api, session, runtime, renderRuntime, commit, saved: () => server.settings, catalogue: () => server };
}

it('R01 normalizes preview effort locally while retaining confirmed connected settings', async () => {
  const host = await fixture();
  const { result } = host.renderRuntime({ sample: true, busy: false, available: false });
  await act(async () => { result.current.change({ ...secondSelection, reasoning: 'max' }); });
  expect(result.current.selection).toEqual(secondSelection);
  expect(result.current.notice).toBe('Sample · no vendor calls');
  expect(host.saved()).toEqual(connected);
});

it('R02 automatically selects the first usable CLI in idle sandbox', async () => {
  const host = await fixture({ settings: sandbox, runtimes: [offline, codex] });
  const view = host.renderRuntime();
  await waitFor(() => expect(host.saved()).toEqual(local));
  expect(view.result.current.selection).toEqual(localSelection);
  expect(view.result.current.ready).toBe(true);
});

// Regression for OM-QA-O21: a settled daemon was still saved as the placeholder and the server refused it.
it('resolves a settled CLI discovery before saving its placeholder choice', async () => {
  const claude: Runtime = { ...codex, id: 'cli:claude', runtimeId: 'claude', provider: 'anthropic', available: false, discoveryPending: true, models: [] };
  const host = await fixture({ settings: local, runtimes: [codex, claude] });
  host.catalogue().runtimes = [{ ...claude, available: true, discoveryPending: false,
    models: [{ id: 'claude-model', label: 'Claude model', reasoning: effort }] }];
  let saved = false;
  await act(async () => { saved = await host.session.selectRuntime({ provider: 'cli:claude', model: 'unavailable', effort: 'low' }); });
  expect(saved).toBe(true);
  expect(host.saved()).toEqual({ mode: 'cli', runtimeId: 'claude', provider: 'anthropic', model: 'claude-model', connectionId: null, effort: 'low' });
  expect(host.session.getSnapshot().notice).toBe('Assistant selection saved.');
});

it('tells the server which still-scanning CLI was picked, so it is probed next', async () => {
  const claude: Runtime = { ...codex, id: 'cli:claude', runtimeId: 'claude', provider: 'anthropic', available: false, discoveryPending: true, models: [] };
  const host = await fixture({ settings: local, runtimes: [codex, claude] });
  const asked: (string | undefined)[] = [];
  const read = host.api.settings!;
  host.api.settings = async input => {
    asked.push(input.prefer);
    host.catalogue().runtimes = [{ ...claude, available: true, discoveryPending: false,
      models: [{ id: 'claude-model', label: 'Claude model', reasoning: effort }] }];
    return read(input);
  };
  await act(async () => { await host.session.selectRuntime({ provider: 'cli:claude', model: 'unavailable', effort: 'low' }); });
  expect(asked).toEqual(['claude']);
});

it.each([false, true])('loads the finished scan and saves the default through the settings tool (compact receipt: %s)', async compact => {
  const host = await fixture({ settings: sandbox, runtimes: [{ ...codex, available: false, discoveryPending: true }] });
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname === '/api/assistant/settings' && init?.method === 'GET') return Response.json({ ok: true, value: host.catalogue() });
    if (url.pathname !== '/api/tools/call' || init?.method !== 'POST') return new Response(null, { status: 404 });
    const result = host.commit(assistantSettingsSchema.strip().parse(JSON.parse(String(init.body)).input));
    if (!result.ok) return Response.json(result);
    const { settings, ready, status } = result.value;
    return Response.json({ ok: true, value: { status: 'completed', output: compact ? { settings, ready, status } : result.value } });
  });
  const api = createHttpStudioApi({ baseUrl: 'http://localhost', runtime: host.runtime, fetch, observer: { observe() {} } });
  host.api.settings = api.settings;
  host.api.setSettings = api.setSettings;
  const view = host.renderRuntime();
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  expect(view.result.current.checking).toBe(true);
  host.catalogue().runtimes = [codex];
  await waitFor(() => expect(view.result.current.ready).toBe(true), { timeout: 3000 });
  const posts = fetch.mock.calls.filter(([, request]) => request?.method === 'POST');
  expect(posts.map(([url, request]) => ({ url: String(url), call: JSON.parse(String(request?.body)) }))).toEqual([
    { url: 'http://localhost/api/tools/call', call: { name: 'om_assistant_settings_set', operationId: expect.any(String), input: { ...local, ifUnset: true } } },
  ]);
  expect(fetch.mock.calls.map(([url]) => new URL(String(url)).pathname)).not.toContainEqual(expect.stringMatching(/^\/api\/(safety\/approvals|tools\/operations)\//));
  expect(host.saved()).toEqual(local);
});

it('keeps the manual runtime choice when the automatic selection is already saving', async () => {
  const claude: Runtime = { ...codex, id: 'cli:claude', runtimeId: 'claude', provider: 'anthropic' };
  const host = await fixture({ settings: sandbox, runtimes: [codex, claude] });
  const defaultWrite = Promise.withResolvers<void>();
  const write = vi.fn<NonNullable<typeof host.api.setSettings>>(async ({ settings, ifUnset }) => {
    if (ifUnset) await defaultWrite.promise;
    return host.commit(settings);
  });
  host.api.setSettings = write;
  const { result, unmount } = host.renderRuntime();
  expect(write).toHaveBeenCalledWith(expect.objectContaining({ ifUnset: true }));
  act(() => result.current.change({ ...localSelection, agentId: 'claude' }));
  await act(async () => { defaultWrite.resolve(); });
  expect(host.saved()).toMatchObject({ runtimeId: 'claude', provider: 'anthropic' });
  expect(result.current.selection.agentId).toBe('claude');
  expect(write).toHaveBeenCalledTimes(2);
  unmount();
  await host.session.refresh();
  const reopened = host.renderRuntime();
  await waitFor(() => expect(reopened.result.current.selection.agentId).toBe('claude'));
  expect(write).toHaveBeenCalledTimes(2);
});

it('R03 waits until idle before replacing sandbox with an eligible CLI', async () => {
  const host = await fixture({ settings: sandbox });
  const view = host.renderRuntime({ sample: false, busy: true, available: true });
  await act(async () => {});
  expect(host.saved()).toEqual(sandbox);
  view.rerender({ sample: false, busy: false, available: true });
  await waitFor(() => expect(host.saved()).toEqual(local));
});

it('R04 lets the picker recover after a refused automatic CLI write', async () => {
  const host = await fixture({ settings: sandbox });
  const write = host.api.setSettings!;
  host.api.setSettings = async () => unavailable;
  const { result } = host.renderRuntime();
  await waitFor(() => expect(host.session.getSnapshot().notice).toBe('Assistant selection could not be saved.'));
  expect(result.current.selection).toEqual({ agentId: 'om-runtime:unselected' });
  host.api.setSettings = write;
  await act(async () => { result.current.change(localSelection); });
  expect(host.saved()).toEqual(local);
});

it('R05 keeps sandbox blocked when neither a usable CLI nor an API model is available', async () => {
  const host = await fixture({ settings: sandbox, runtimes: [offline] });
  const { result } = host.renderRuntime();
  await act(async () => {});
  expect(result.current.ready).toBe(false);
  expect(result.current.notice).toBe('No AI connected.');
  expect(host.saved()).toEqual(sandbox);
});

it('R06 preserves a confirmed model when the picker supplies an unadvertised model', async () => {
  const host = await fixture();
  const { result } = host.renderRuntime();
  await act(async () => { result.current.change({ ...secondSelection, model: 'missing-model' }); });
  expect(result.current.selection).toEqual({ agentId: 'om-runtime:sample-provider-a', model: 'sample-large', reasoning: 'low' });
  expect(host.saved()).toEqual(connected);
});

it('R07 applies an effort-only change while the hook is busy', async () => {
  const host = await fixture();
  const { result } = host.renderRuntime({ busy: true, sample: false, available: true });
  await act(async () => { result.current.change({ ...result.current.selection, reasoning: 'high' }); });
  expect(host.saved()).toEqual({ ...connected, effort: 'high' });
});

it('R08 retains the confirmed model when the hook is busy and the picker changes provider', async () => {
  const host = await fixture();
  const { result } = host.renderRuntime({ busy: true, sample: false, available: true });
  await act(async () => { result.current.change(secondSelection); });
  expect(host.saved()).toEqual(connected);
});

it('R09 switches from CLI to the first advertised API model', async () => {
  const host = await fixture({ settings: local });
  const { result } = host.renderRuntime();
  await act(async () => { result.current.changeMode('api'); });
  expect(host.saved()).toEqual({ mode: 'model', provider: 'sample-provider-a', model: 'sample-large', connectionId: null });
  expect(result.current.executionMode).toBe('api');
});

it('R10 keeps the confirmed API model when a BYOK change arrives while busy', async () => {
  const host = await fixture();
  const { result } = host.renderRuntime({ busy: true, sample: false, available: true });
  await act(async () => { result.current.byokChange('sample-provider-b / sample-balanced'); });
  expect(host.saved()).toEqual(connected);
});

it('R11 switches from API to a working full-access-only CLI without changing permissions', async () => {
  const host = await fixture({ runtimes: [fullAccess, codex, ...sampleRuntimes] });
  const { result } = host.renderRuntime();
  await act(async () => { result.current.changeMode('local'); });
  expect(host.saved()).toEqual({ ...local, runtimeId: fullAccess.runtimeId });
  expect(result.current.executionMode).toBe('local');
});

it('R12 keeps the confirmed model when a BYOK identifier is unknown', async () => {
  const host = await fixture();
  const { result } = host.renderRuntime();
  await act(async () => { result.current.byokChange('sample-provider-b / unadvertised'); });
  expect(host.saved()).toEqual(connected);
});

it('R13 saves the direct effort choice from the CLI model-specific options', async () => {
  const host = await fixture({ settings: local });
  const { result } = host.renderRuntime();
  await act(async () => { result.current.changeEffort('high'); });
  expect(result.current.byokRuntime.reasoning).toEqual({ options: effort, value: 'high' });
  expect(host.saved()).toEqual({ ...local, effort: 'high' });
});

it('R14 exposes local agents and subagent capability in local mode', async () => {
  const host = await fixture({ settings: local });
  const { result } = host.renderRuntime();
  expect(result.current.agents.map(agent => agent.name)).toEqual(['Codex CLI']);
  expect(result.current.subagents).toBe(true);
  expect(result.current.byokRuntime.providerLabel).toBe('Server models');
});

it('R15 keeps discovery visible after daemon availability changes', async () => {
  const host = await fixture({ settings: local, runtimes: [{ ...codex, discoveryPending: true }] });
  const view = host.renderRuntime({ busy: false, sample: false, available: true });
  await act(async () => {});
  view.rerender({ busy: false, sample: false, available: false });
  await act(async () => {});
  expect(view.result.current.agents).toContainEqual(expect.objectContaining({ discoveryPending: true }));
  expect(view.result.current.checking).toBe(true);
  expect(view.result.current.notice).toBe('Checking your AI tools…');
  expect(view.result.current.daemonOnline).toBe(false);
});

it('R16 honors an explicit full-access opt-out when switching to local', async () => {
  const settings = { ...connected, fullCliAccess: false };
  const host = await fixture({ settings, runtimes: [fullAccess, ...sampleRuntimes] });
  const { result } = host.renderRuntime();
  await act(async () => { result.current.changeMode('local'); });
  expect(host.saved()).toEqual(settings);
});

it('selects an available full-access-only CLI on first run without a settings detour', async () => {
  const host = await fixture({ settings: sandbox, runtimes: [fullAccess] });
  const { result } = host.renderRuntime();
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(host.saved()).toEqual({ ...local, runtimeId: fullAccess.runtimeId });
});

it('selects an already-connected API model when no local CLI is usable', async () => {
  const host = await fixture({ settings: sandbox, runtimes: [offline, sampleRuntimes[0]] });
  const { result } = host.renderRuntime();
  await waitFor(() => expect(result.current.ready).toBe(true));
  expect(host.saved()).toEqual({ ...connected, connectionId: null });
});

it('R17 queues an effort change behind an in-flight model write for that model', async () => {
  const host = await fixture();
  const first = Promise.withResolvers<void>();
  host.api.setSettings = async ({ settings }) => {
    if (settings.effort === 'low') await first.promise;
    return host.commit(settings);
  };
  const { result } = host.renderRuntime();
  act(() => result.current.change(secondSelection));
  expect(result.current.selection).toEqual(secondSelection);
  act(() => result.current.change({ ...secondSelection, reasoning: 'high' }));
  expect(host.saved()).toEqual(connected);
  await act(async () => { first.resolve(); });
  expect(host.saved()).toEqual({ mode: 'model', provider: 'sample-provider-b', model: 'sample-balanced', effort: 'high', connectionId: null });
});

it('R18 rescans the server catalogue and exposes its updated local model', async () => {
  const host = await fixture({ settings: local });
  const models = [{ id: 'local-model', label: 'Rescanned local model', reasoning: effort }];
  let rescanned = false;
  host.api.settings = async ({ refresh }) => {
    if (refresh) rescanned = true;
    const runtime = refresh ? { ...codex, discoveryPending: true } : rescanned ? { ...codex, models } : codex;
    return { ok: true, value: { ...host.catalogue(), runtimes: [runtime] } };
  };
  const { result } = host.renderRuntime();
  await act(async () => { await result.current.rescan(); });
  expect(result.current.agents.find(agent => agent.id === 'codex')?.discoveryPending).toBe(true);
  await waitFor(() => expect(result.current.agents.find(agent => agent.id === 'codex')?.models).toEqual(models), { timeout: 3000 });
});

it('starts a rescan during a settings write and ignores its stale selection', async () => {
  const host = await fixture();
  const write = Promise.withResolvers<void>();
  const scan = Promise.withResolvers<Outcome<AssistantSettingsStatus>>();
  const oldStatus = host.catalogue();
  host.api.setSettings = async ({ settings }) => { await write.promise; return host.commit(settings); };
  const settings = vi.fn<NonNullable<typeof host.api.settings>>(({ refresh }) => {
    expect(refresh).toBe(true);
    return scan.promise;
  });
  host.api.settings = settings;
  const save = host.session.selectRuntime({ provider: 'cli:codex', model: 'local-model', effort: 'low' });
  const rescan = host.session.refreshRuntime({ rescan: true });
  try {
    expect(settings).toHaveBeenCalledWith(expect.objectContaining({ refresh: true }));
    write.resolve();
    expect(await save).toBe(true);
    scan.resolve({ ok: true, value: oldStatus });
    await rescan;
    expect(host.session.getSnapshot().settings?.settings).toEqual(local);
  } finally {
    write.resolve();
    scan.resolve({ ok: true, value: oldStatus });
    await Promise.all([save, rescan]);
  }
});

it('shows the reason sending is blocked when settings include an unavailable local runtime', async () => {
  const detected = { ...codex, available: false, installed: undefined, authStatus: 'unknown' as const, models: [],
    diagnostic: 'Local CLI discovery is unavailable. Rescan to check installation and sign-in.' };
  const host = await fixture({ settings: sandbox, runtimes: [detected] });
  render(createElement(OMChatPane, { ...host, sample: false, available: true, open: true, toggle() {} }));
  expect(await screen.findByText('Could not check local AI tools. Rescan to try again.')).toBeDefined();
  expect(screen.getByRole('button', { name: 'Set up AI' })).toBeDefined();
});

it('shows the scan error in the chat dock and clears it after retrying in the picker', async () => {
  const host = await fixture({ settings: local });
  let fail = true;
  host.api.settings = async ({ refresh }) => refresh && fail ? unavailable : { ok: true, value: host.catalogue() };
  render(createElement(OMChatPane, { ...host, sample: false, available: true, open: true, toggle() {} }));
  fireEvent.click(await screen.findByRole('button', { name: 'Choose agent' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Rescan PATH' }));
  const notice = 'Could not check local AI tools. Rescan to try again.';
  expect(await screen.findByText(notice)).toBeDefined();
  fail = false;
  const retry = screen.getByRole<HTMLButtonElement>('button', { name: 'Rescan PATH' });
  expect(retry.disabled).toBe(false);
  fireEvent.click(retry);
  await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
  expect(host.saved()).toEqual(local);
});

it('drops an unresolved CLI choice superseded by a newer runtime choice', async () => {
  const host = await fixture({ settings: local, runtimes: [codex, { ...offline, discoveryPending: true, models: [] }] });
  const discovery = Promise.withResolvers<Outcome<AssistantSettingsStatus>>();
  const write = vi.fn(host.api.setSettings!);
  host.api.setSettings = write;
  host.api.settings = () => discovery.promise;
  const first = host.session.selectRuntime({ provider: 'cli:opencode', model: 'unavailable' });
  const second = host.session.selectRuntime({ provider: 'cli:codex', model: 'local-model', effort: 'low' });
  host.catalogue().runtimes = [codex, { ...offline, available: true, authStatus: 'ok' }];
  discovery.resolve({ ok: true, value: host.catalogue() });
  expect(await Promise.all([first, second])).toEqual([false, true]);
  expect(write).toHaveBeenCalledTimes(1);
  expect(host.saved()).toEqual(local);
});

// Regression: switching to local took the first restricted CLI even when it was unavailable.
it('R19 prefers an available restricted CLI when switching out of API mode', async () => {
  const host = await fixture({ runtimes: [offline, codex, ...sampleRuntimes] });
  const { result } = host.renderRuntime();
  await act(async () => { result.current.changeMode('local'); });
  expect(host.saved()).toEqual(local);
});

it('R20 keeps the sandbox picker unselected when the available CLI has no advertised model', async () => {
  const host = await fixture({ settings: sandbox, runtimes: [{ ...codex, models: [] }] });
  const { result } = host.renderRuntime();
  await act(async () => {});
  expect(result.current.selection).toEqual({ agentId: 'om-runtime:unselected' });
  expect(host.saved()).toEqual(sandbox);
});

it('R21 presents the runtime effort options for an unavailable CLI without models', async () => {
  const host = await fixture({
    settings: { ...local, runtimeId: 'opencode', model: 'unavailable', effort: 'default' },
    runtimes: [{ ...offline, name: 'OpenCode', models: [] }],
  });
  const { result } = host.renderRuntime();
  expect(result.current.byokRuntime.reasoning).toEqual({ options: [{ id: 'default', label: 'Default' }], value: 'default' });
});

it('R22 keeps the current effort when API mode is selected again', async () => {
  const settings = { ...connected, effort: 'high' };
  const host = await fixture({ settings });
  const { result } = host.renderRuntime();
  await act(async () => { result.current.changeMode('api'); });
  expect(host.saved()).toEqual(settings);
});

// Regression 2026-12-17: Jini's picker echoed its normalized selection through onSelectionChange; OM saved the
// unchanged choice, the re-render made Jini echo again, and the send waited behind a save every second.
it('does not save a picker echo of the choice that is already saved', async () => {
  const host = await fixture();
  const save = vi.fn(host.api.setSettings);
  host.api.setSettings = save;
  const { result } = host.renderRuntime();
  await act(async () => { result.current.change({ agentId: 'om-runtime:sample-provider-a', model: 'sample-large' }); });
  await act(async () => { result.current.change({ agentId: 'om-runtime:sample-provider-a', model: 'sample-large', reasoning: 'low' }); });
  expect(save).not.toHaveBeenCalled();
  expect(host.saved()).toEqual(connected);
});

it('offers a rescan when settings load but the first local inventory check fails', async () => {
  const failed = { ...offline, installed: false, models: [], diagnostic: 'Local CLI discovery is unavailable. Rescan to check installation and sign-in.' };
  const host = await fixture({ settings: sandbox, runtimes: [failed] });
  render(createElement(OMChatPane, { ...host, sample: false, available: true, open: true, toggle() {} }));
  const notice = 'Could not check local AI tools. Rescan to try again.';
  expect(await screen.findByText(notice)).toBeDefined();
  host.catalogue().runtimes = [codex];
  fireEvent.click(await screen.findByRole('button', { name: 'Choose agent' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Rescan PATH' }));
  await waitFor(() => expect(screen.queryByText(notice)).toBeNull());
  await waitFor(() => expect(host.saved()).toEqual(local));
});

// The OpenCode CLI only gets a provider key the owner shared, and no control could share one.
it('shares a declared provider key with the CLI from the model menu, off by default', async () => {
  const keyed: Runtime = { ...codex, id: 'cli:opencode', name: 'OpenCode', runtimeId: 'opencode',
    providerKeys: [{ provider: 'fixture', env: 'FIXTURE_API_KEY', shared: false }] };
  const host = await fixture({ settings: { ...local, runtimeId: 'opencode' }, runtimes: [keyed] });
  const write = vi.fn<NonNullable<typeof host.api.setSettings>>(async ({ settings }) => host.commit(settings));
  host.api.setSettings = write;
  render(createElement(OMChatPane, { ...host, sample: false, available: true, open: true, toggle() {} }));
  fireEvent.click(await screen.findByRole('button', { name: /^Model/ }));
  const toggle = () => screen.getByRole<HTMLInputElement>('switch', { name: 'Share FIXTURE_API_KEY with this CLI', hidden: true });
  expect(toggle().checked).toBe(false);
  fireEvent.click(toggle());
  await waitFor(() => expect(host.saved().cliProviderKeys).toEqual({ opencode: ['fixture'] }));
  await waitFor(() => expect(toggle().checked).toBe(true));
  fireEvent.click(toggle());
  await waitFor(() => expect(host.saved().cliProviderKeys).toEqual({ opencode: [] }));
  await waitFor(() => expect(toggle().checked).toBe(false));
  expect(write).toHaveBeenCalledTimes(2);
});
