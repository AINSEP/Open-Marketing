/** @vitest-environment jsdom */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AddonSummary, AssistantSettingsStatus } from '@open-marketing/contracts';
import { Shell } from '../src/app/shell/Shell.js';
import { DOCK_OPEN_KEY } from '../src/app/shell/dock-open.hooks.js';
import { browserRoutes } from '../src/composition/adapters/browser.js';
import { createChatSession } from '../src/features/chat-run/index.js';
import { createNavigationController } from '../src/features/navigate/index.js';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { stubStudioDialogs } from './support/studio.js';
import { testRuntime } from './support/runtime.js';
import { currentRoute } from '../src/shared/ui/route-location.js';
import { cliCard } from '../src/pages/ai-agents/runtime.rules.js';

type Runtime = NonNullable<AssistantSettingsStatus['runtimes']>[number];
const model = { id: 'fixture-model', label: 'Fixture model' };
const alternateModel = { id: 'fixture-alternate', label: 'Fixture alternate' };
const ready = { available: true, authStatus: 'ok', models: [model], reasoningOptions: [] } as const;
const runtimes: Runtime[] = [
  { ...ready, models: [model], reasoningOptions: [], id: 'cli:codex', provider: 'fixture-cli', runtimeId: 'codex', name: 'Codex CLI', mode: 'cli', installed: true },
  { id: 'cli:claude', runtimeId: 'claude', name: 'Claude Code', mode: 'cli', installed: true, available: false, authStatus: 'missing', models: [], reasoningOptions: [] },
  { id: 'cli:gemini', runtimeId: 'gemini', name: 'Gemini (Antigravity)', mode: 'cli', available: false, authStatus: 'unknown', models: [], reasoningOptions: [] },
  { id: 'cli:opencode', runtimeId: 'opencode', name: 'OpenCode', mode: 'cli', installed: false, available: false, authStatus: 'unknown', models: [], reasoningOptions: [] },
  { ...ready, models: [model, alternateModel], reasoningOptions: [], id: 'fixture-provider', name: 'Fixture provider', mode: 'model' },
  { ...ready, models: [model], reasoningOptions: [], id: 'cli:future', provider: 'future-plugin', runtimeId: 'future', name: 'Additional plugin CLI', mode: 'cli', installed: true, fullAccessOnly: true },
  { id: 'cli:pending', runtimeId: 'pending', name: 'Pending CLI', mode: 'cli', discoveryPending: true, available: false, authStatus: 'unknown', models: [], reasoningOptions: [] },
  { id: 'fixture-unknown', name: 'Unknown provider', mode: 'model', available: false, authStatus: 'unknown', models: [model], reasoningOptions: [] },
  { id: 'fixture-disconnected', name: 'Disconnected provider', mode: 'model', available: false, authStatus: 'missing', models: [model], reasoningOptions: [] },
];
const disposed: (() => void)[] = [];
afterEach(() => {
  cleanup();
  // An earlier case's open dock must not carry over to the next one.
  sessionStorage.removeItem(DOCK_OPEN_KEY);
  // Nor may the tab it left AI Agents on.
  sessionStorage.removeItem('om-page-tab:/ai-agents');
  for (const dispose of disposed.splice(0)) dispose();
  window.history.replaceState(null, '', '#workspaces');
});

const skill = { id: 'fixture-skill', kind: 'skill', name: 'Fixture skill', version: '1', revision: 'one', enabled: true, description: '' } satisfies AddonSummary;
const plugin = { ...skill, kind: 'agent-plugin', name: 'Fixture plugin', id: 'fixture-plugin' } satisfies AddonSummary;

function mount({ sample = false, failSave = false, failRescan = false, start, initialStatus, route = '#/ai-agents' }: {
  sample?: boolean; failSave?: boolean; failRescan?: boolean; start?: StudioApiPort['start'];
  initialStatus?: AssistantSettingsStatus; route?: string;
} = {}) {
  window.history.replaceState(null, '', route);
  const { runtime } = testRuntime();
  const sampleApi = createSampleStudioApi({ runtime });
  let status: AssistantSettingsStatus = initialStatus ?? { settings: { mode: 'model', model: model.id, provider: 'fixture-provider', connectionId: 'fixture', fullCliAccess: false }, ready: true, status: 'ready', runtimes };
  const failure = { ok: false, error: { code: 'unavailable', message: 'Fixture offline', retryable: true } } as const;
  const setSettings = vi.fn<NonNullable<StudioApiPort['setSettings']>>(async ({ settings }) => {
    if (failSave) return failure;
    status = { ...status, settings };
    return { ok: true, value: status };
  });
  const settings = vi.fn<NonNullable<StudioApiPort['settings']>>(async input =>
    input.refresh && failRescan ? failure : { ok: true, value: status });
  const sampleAddons = sampleApi.addons;
  if (!sampleAddons) throw new Error('Missing sample add-ons');
  let skillEnabled = true;
  const list = vi.fn<NonNullable<StudioApiPort['addons']>['list']>(async ({ query }) => ({
    ok: true, value: query.cursor ? { items: [{ ...skill, enabled: skillEnabled }], cursor: null } : { items: [plugin], cursor: 'next' },
  }));
  const addons: StudioApiPort['addons'] = { ...sampleAddons, list, async packageFiles() {
    return { ok: true, value: { files: [{ relativePath: 'skills/bundled-example/SKILL.md', sizeBytes: 0, content: '', omitted: null }], truncated: false } };
  } };
  const api: StudioApiPort = { ...sampleApi, addons, settings, setSettings, start: start ?? sampleApi.start, snapshot: async () => {
    const result = await sampleApi.snapshot({});
    return result.ok ? { ok: true, value: { ...result.value, mode: sample ? 'sample' : 'connected' } } : result;
  } };
  const navigation = createNavigationController({ browser: browserRoutes({ host: window }), timers: runtime.timers, timeoutMs: 5000 });
  const session = createChatSession({ api, runtime, navigate: ({ action }) => navigation.apply({ input: action }) });
  disposed.push(() => { session.dispose(); navigation.dispose(); });
  const props = { api, runtime, navigation, session, doc: document };
  const view = render(createElement(Shell, props));
  return { session, settings, setSettings, list, changeSkill() { skillEnabled = false; view.rerender(createElement(Shell, { ...props, addonRevision: 1 })); } };
}

it('opens the inventory deep link and exposes the advertised runtimes even after a failed rescan', async () => {
  mount({ failRescan: true });
  await screen.findByRole('heading', { name: 'AI Agents', level: 1 });
  // A shown API provider names itself on its chip and again on its key card.
  for (const runtime of runtimes.filter(item => item.installed !== false)) await screen.findAllByText(runtime.name, { exact: true });
  expect(screen.getByText('Sign in using this CLI on the agent host, then rescan.')).toBeDefined();
  expect(screen.getByText('Installation unknown')).toBeDefined();
  expect(screen.getByText('Requires Full CLI access')).toBeDefined();
  expect(screen.getByText('Scanning…')).toBeDefined();
  // A provider's connection state is on its chip; only the shown provider spells out an unknown one.
  fireEvent.click(screen.getByRole('tab', { name: 'API' }));
  expect(screen.getByRole('tab', { name: 'Disconnected provider' }).title).toBe('Disconnected provider — Disconnected');
  fireEvent.click(screen.getByRole('tab', { name: 'Unknown provider' }));
  expect(screen.getByText('Connection status unknown')).toBeDefined();
  fireEvent.click(screen.getByRole('tab', { name: 'CLI' }));
  fireEvent.click(screen.getByRole('button', { name: /show.*not installed/i }));
  expect(await screen.findByText('OpenCode', { exact: true })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: '↻ Rescan' }));
  expect(await screen.findByText('Could not check local AI tools. Rescan to try again.')).toBeDefined();
  expect(screen.getByText('Codex CLI', { exact: true })).toBeDefined();
});

/** A CLI is picked from its card; an API provider from its chip on the API tab. */
async function pickRuntime({ name }: { name: string }) {
  if (name === 'Codex CLI') return fireEvent.click(await screen.findByText(name, { exact: true }));
  fireEvent.click(screen.getByRole('tab', { name: 'API' }));
  return fireEvent.click(await screen.findByRole('tab', { name }));
}

it.each(['Codex CLI', 'Fixture provider'])('starts a fresh focused draft for %s and saves once', async name => {
  const { session, setSettings } = mount();
  await screen.findByRole('heading', { name: 'AI Agents', level: 1 });
  const runtime = runtimes.find(item => item.name === name);
  if (!runtime) throw new Error('Missing runtime fixture');
  await pickRuntime({ name });
  const start = screen.getByRole('button', { name: 'Start chat' });
  await act(async () => { start.click(); start.click(); });
  const chat = await screen.findByRole('complementary', { name: 'Assistant' });
  expect(currentRoute()).toBe('#/chat');
  expect(document.activeElement).toBe(within(chat).getByRole('textbox'));
  expect(session.getSnapshot().messages).toEqual([]);
  expect(session.getSnapshot().settings?.settings.model).toBe(model.id);
  expect(session.getSnapshot().settings?.settings.mode).toBe(runtime.mode);
  expect(within(chat).getByRole('button', { name: 'Choose agent' }).textContent).toContain(name);
  expect(setSettings).toHaveBeenCalledTimes(1);
  window.history.back();
  await screen.findByRole('heading', { name: 'AI Agents', level: 1 });
  window.history.forward();
  await waitFor(() => expect(document.activeElement).toBe(within(chat).getByRole('textbox')));
});

it('keeps a changed model tentative until starting a chat with it', async () => {
  const { session, setSettings } = mount();
  fireEvent.click(await screen.findByRole('tab', { name: 'API' }));
  const picker = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Model' });
  expect(picker.labels?.[0]?.getAttribute('data-jini-part')).toBe('kit.field-label');
  expect(picker.value).toBe(model.id);
  fireEvent.change(picker, { target: { value: alternateModel.id } });
  expect(picker.value).toBe(alternateModel.id);
  expect(setSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
  await waitFor(() => expect(session.getSnapshot().settings?.settings.model).toBe(alternateModel.id));
  expect(setSettings).toHaveBeenCalledOnce();
});

const astra = { id: 'gpt-6.3-astra', label: 'GPT-6.3-Astra' };
const sol = { id: 'gpt-6.2-sol', label: 'GPT-6.2-Sol' };
const claude = { id: 'claude-opus-fixture', label: 'Claude Opus Fixture' };
const efforts = [{ id: 'low', label: 'Low' }, { id: 'high', label: 'High' }];
const rememberCodex = { model: sol.id, effort: 'high' };
const rememberClaude = { model: claude.id, effort: 'low' };
const cliChoices = [
  { ...runtimes[0]!, models: [astra, sol], reasoningOptions: efforts, savedSelection: rememberCodex },
  { ...runtimes[1]!, provider: 'other-cli', available: true, authStatus: 'ok' as const, models: [claude], reasoningOptions: efforts, savedSelection: rememberClaude },
];
const codexStatus: AssistantSettingsStatus = {
  settings: { mode: 'cli', runtimeId: 'codex', provider: 'fixture-cli', connectionId: null, ...rememberCodex },
  ready: true, status: 'ready', runtimes: cliChoices,
};

async function pickChatCli({ name }: { name: RegExp }) {
  fireEvent.click(await screen.findByRole('button', { name: 'Choose agent' }, { timeout: 5000 }));
  fireEvent.click(await screen.findByRole('radio', { name }, { timeout: 5000 }));
}

it('restores the remembered CLI model and effort in Chat after switching and reloading', async () => {
  const { session } = mount({ initialStatus: codexStatus, route: '#/chat' });
  await waitFor(() => expect(session.getSnapshot().settings?.settings.runtimeId).toBe('codex'), { timeout: 5000 });
  await pickChatCli({ name: /Claude Code/ });
  await waitFor(() => expect(session.getSnapshot().settings?.settings.runtimeId).toBe('claude'));
  await pickChatCli({ name: /Codex CLI/ });
  await waitFor(() => expect(session.getSnapshot()).toMatchObject({
    settingsPending: false, settings: { settings: { runtimeId: 'codex', ...rememberCodex } },
  }));

  const saved = session.getSnapshot().settings!;
  cleanup();
  const reloaded = mount({ initialStatus: saved, route: '#/chat' });
  await waitFor(() => expect(reloaded.session.getSnapshot().settings?.settings).toMatchObject(rememberCodex), { timeout: 5000 });
  expect(await screen.findByRole('button', { name: /Model.*6\.2/ })).toBeDefined();
  expect(screen.getByRole('button', { name: /Reasoning.*High/ })).toBeDefined();
  await pickChatCli({ name: /Claude Code/ });
  await waitFor(() => expect(reloaded.session.getSnapshot().settings?.settings).toMatchObject({ runtimeId: 'claude', ...rememberClaude }));
});

it('uses the saved CLI model and effort in AI Agents after choosing another CLI', async () => {
  const initialStatus: AssistantSettingsStatus = {
    ...codexStatus,
    settings: { mode: 'cli', runtimeId: 'claude', provider: 'other-cli', connectionId: null, ...rememberClaude },
  };
  const { session, setSettings } = mount({ initialStatus });
  await waitFor(() => expect(session.getSnapshot().settings?.settings.runtimeId).toBe('claude'), { timeout: 5000 });
  fireEvent.click(await screen.findByTestId('jini-agent-select-claude', {}, { timeout: 5000 }));
  fireEvent.change(screen.getByTestId('jini-agent-reasoning-claude'), { target: { value: 'high' } });
  fireEvent.click(screen.getByTestId('jini-agent-select-codex'));
  const card = await screen.findByTestId('jini-agent-settings-codex');
  expect(within(card).getByText('GPT-6.2-Sol')).toBeDefined();
  expect(within(card).getByTestId('jini-agent-reasoning-codex')).toHaveProperty('value', 'high');
  fireEvent.click(screen.getByTestId('jini-agent-select-claude'));
  expect(screen.getByTestId('jini-agent-reasoning-claude')).toHaveProperty('value', 'high');
  expect(setSettings).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
  await waitFor(() => expect(session.getSnapshot().settings?.settings).toMatchObject({ runtimeId: 'claude', model: claude.id, effort: 'high' }));
});

/** A role query over the whole shell costs close to a second on a busy machine; select fixed elements directly. */
function element({ selector }: { selector: string }) {
  const found = document.querySelector<HTMLElement>(selector);
  if (!found) throw new Error(`Missing element ${selector}`);
  return found;
}

it('preserves the current draft when the settings write is rejected', async () => {
  const { session, setSettings } = mount({ failSave: true });
  fireEvent.click(element({ selector: 'a[aria-label="Chat"]' }));
  const draft = within(await waitFor(() => element({ selector: '#om-chat:not([hidden])' }))).getByRole('textbox');
  fireEvent.change(draft, { target: { value: 'Keep this draft' } });
  fireEvent.click(element({ selector: 'a[aria-label="AI Agents"]' }));
  fireEvent.click(await screen.findByText('Codex CLI', { exact: true }));
  const before = session.getSnapshot().transcriptVersion;
  fireEvent.click(element({ selector: '[data-agent-element="ai-agents-start-chat"]' }));
  expect(await screen.findByText('Assistant selection could not be saved.')).toBeDefined();
  expect(setSettings).toHaveBeenCalledTimes(1);
  expect(session.getSnapshot().transcriptVersion).toBe(before);
  expect(currentRoute().split('?')[0]).toBe('#/ai-agents');
  // Both runtime tabs stay mounted and each has its own retry; a person sees only the open tab's.
  fireEvent.click(within(element({ selector: '.ai-agents .om-tabpanel:not([hidden]) .ai-agents-actions' })).getByText('Try again'));
  await waitFor(() => expect(setSettings).toHaveBeenCalledTimes(2));
  fireEvent.click(element({ selector: 'a[aria-label="Chat"]' }));
  expect(draft).toHaveProperty('value', 'Keep this draft');
});

it('keeps sample selection local when opening chat', async () => {
  const { settings, setSettings } = mount({ sample: true });
  fireEvent.click(await screen.findByText('Sample provider B', { exact: true }));
  fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
  const chat = await screen.findByRole('complementary', { name: 'Assistant' });
  expect(within(chat).getByRole('button', { name: 'Choose agent' }).textContent).toContain('Sample');
  expect(settings).not.toHaveBeenCalled();
  expect(setSettings).not.toHaveBeenCalled();
});

it('keeps the existing chat during an active run', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<StudioApiPort['start']>>>();
  const start = vi.fn<StudioApiPort['start']>(() => pending.promise);
  const { session, setSettings } = mount({ start });
  await screen.findByRole('tab', { name: 'Fixture provider', hidden: true });
  let run: Promise<void> | undefined;
  act(() => { run = session.send({ text: 'Test run' }); });
  await waitFor(() => expect(start).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByText('Codex CLI', { exact: true }));
  expect(screen.getByRole('button', { name: 'Start chat' })).toHaveProperty('disabled', true);
  expect(setSettings).not.toHaveBeenCalled();
  expect(currentRoute().split('?')[0]).toBe('#/ai-agents');
  await act(async () => {
    await session.cancel();
    pending.resolve({ ok: false, error: { code: 'unavailable', message: 'Fixture stopped', retryable: true } });
    await run;
  });
});

it.each(['Codex CLI', 'Fixture provider'])('shares the installed catalog and dispatches enabled capabilities with %s', async name => {
  disposed.push(stubStudioDialogs());
  const start = vi.fn<StudioApiPort['start']>(async () => ({ ok: false, error: { code: 'unavailable', message: 'Fixture stop', retryable: false } }));
  const { changeSkill, list } = mount({ start });
  fireEvent.click(await screen.findByRole('tab', { name: 'Installed add-ons' }));
  const addon = await screen.findByRole('listitem', { name: 'Fixture plugin' });
  expect(screen.getAllByRole('listitem', { name: 'Fixture skill' })).toHaveLength(1);
  expect(screen.queryByText('bundled-example')).toBeNull();
  fireEvent.click(within(addon).getByRole('button', { name: 'Inspect package files — Fixture plugin' }));
  expect(await screen.findByText('bundled-example', { selector: 'li' })).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Close' }));
  fireEvent.click(screen.getByRole('tab', { name: 'CLI' }));
  await pickRuntime({ name });
  fireEvent.click(screen.getByRole('button', { name: 'Start chat' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Add context' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Fixture skill/ }));
  fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
  fireEvent.click(await screen.findByRole('menuitem', { name: /Fixture plugin/ }));
  fireEvent.click(await screen.findByRole('button', { name: 'Send selected skills' }));
  await waitFor(() => expect(start).toHaveBeenCalledWith(expect.objectContaining({
    message: expect.objectContaining({ text: expect.stringContaining('Use the skill “Fixture skill”.') }),
  })));
  expect(start.mock.calls[0]?.[0].message.text).toContain('Fixture plugin (fixture-plugin)');
  expect(list).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('link', { name: 'AI Agents' }));
  changeSkill();
  fireEvent.click(await screen.findByRole('tab', { name: 'Installed add-ons' }));
  const updated = await screen.findByRole('listitem', { name: 'Fixture skill' });
  await within(updated).findByText('Disabled');
  fireEvent.click(screen.getByRole('link', { name: 'Chat' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add context' }));
  expect(screen.queryByRole('menuitem', { name: /Fixture skill/ })).toBeNull();
}, 20000);

it('shows each CLI brand mark instead of its first letter', async () => {
  mount();
  await screen.findByRole('heading', { name: 'AI Agents', level: 1 });
  for (const id of ['codex', 'claude']) {
    const card = await screen.findByTestId(`jini-agent-select-${id}`);
    expect(card.querySelector('.jini-agent-card-icon .agent-icon:not(.agent-icon-fallback)')).not.toBeNull();
  }
});

it('says Installed once on a CLI card: the card line says it, the host badges do not repeat it', () => {
  const runtime = { ...runtimes[0]!, installed: true, authStatus: 'unknown' as const, discoveryPending: false };
  const card = cliCard({ runtime, t: key => key });
  expect(card.badges).not.toContain('Installed');
});
