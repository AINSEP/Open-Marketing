/** @vitest-environment jsdom */
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { assistantSettingsSchema } from '@open-marketing/contracts';
import type { AssistantSettings, AssistantSettingsStatus } from '@open-marketing/contracts';
import { runtimeSettings } from '../src/features/chat-run/model/runtime-selection.js';
import { useOMChatPane } from '../src/widgets/om-chat/OMChatPane.hooks.js';
import { pickerSelection, runtimeChoice, sampleRuntimes } from '../src/widgets/om-chat/runtime.rules.js';
import { queuedModelChoice } from './support/runtime-picker-race.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

const left = sampleRuntimes[0];
const right = sampleRuntimes[1];
const cli = { id: 'cli:codex', mode: 'cli', runtimeId: 'codex', provider: 'openai', name: 'Codex',
  available: true, authStatus: 'ok', models: [{ id: 'offline-model', label: 'Offline model', reasoning: [{ id: 'high', label: 'High' }] }],
  reasoningOptions: [{ id: 'default', label: 'Default' }] } satisfies NonNullable<AssistantSettingsStatus['runtimes']>[number];
const offline = { ...cli, available: false, models: [] };
const initial = { mode: 'model', provider: left.id, model: 'sample-large', connectionId: 'provider-a-owner', effort: 'low' } satisfies AssistantSettings;
const savedSmall = { mode: 'model', provider: left.id, model: 'sample-small', connectionId: 'provider-a-owner', effort: 'high' } satisfies AssistantSettings;
const savedLargeMedium = { ...initial, effort: 'medium' } satisfies AssistantSettings;
const savedLargeHigh = { ...initial, effort: 'high' } satisfies AssistantSettings;
const savedBalanced = { mode: 'model', provider: right.id, model: 'sample-balanced', connectionId: null } satisfies AssistantSettings;
const error = { ok: false, error: { code: 'unavailable', message: 'Settings service unavailable', retryable: true } } as const;

function catalogue(overrides: Partial<AssistantSettingsStatus> = {}): AssistantSettingsStatus {
  return { settings: initial, runtimes: [left, right, cli], ready: true, status: 'ready', ...overrides };
}

it('keeps the owner connection when an advertised model and effort change on the same provider', () => {
  expect(runtimeSettings({ status: catalogue(), provider: left.id, model: 'sample-small', effort: 'high' })).toEqual(savedSmall);
});

it('drops the former provider connection and omits unspecified effort on a provider switch', () => {
  expect(runtimeSettings({ status: catalogue(), provider: right.id, model: 'sample-balanced' })).toEqual(savedBalanced);
});

it('returns the advertised CLI identity, provider and model with no API connection', () => {
  const result = runtimeSettings({ status: catalogue(), provider: cli.id, model: 'offline-model', effort: 'high' });
  expect(result).toEqual({ mode: 'cli', runtimeId: 'codex', provider: 'openai', model: 'offline-model', connectionId: null, effort: 'high' });
});

it('keeps the unavailable CLI fallback and accepts its runtime-level effort', () => {
  expect(runtimeSettings({ status: catalogue({ runtimes: [offline] }), provider: cli.id, model: 'unavailable', effort: 'default' })).toEqual({
    mode: 'cli', runtimeId: 'codex', provider: 'openai', model: 'unavailable', connectionId: null, effort: 'default',
  });
});

it('rejects a missing catalogue and never selects an unrelated runtime', () => {
  expect(runtimeSettings({ status: catalogue({ runtimes: undefined }), provider: left.id, model: 'sample-small' })).toBeNull();
  expect(runtimeSettings({ status: catalogue(), provider: 'other-provider', model: 'sample-small' })).toBeNull();
});

it('rejects an unadvertised model even when a different runtime offers it', () => {
  expect(runtimeSettings({ status: catalogue(), provider: right.id, model: 'sample-small' })).toBeNull();
});

it('rejects the unavailable placeholder for an available CLI', () => {
  expect(runtimeSettings({ status: catalogue(), provider: cli.id, model: 'unavailable' })).toBeNull();
});

it('rejects a provider-wide effort that the selected model does not advertise', () => {
  expect(runtimeSettings({ status: catalogue(), provider: cli.id, model: 'offline-model', effort: 'default' })).toBeNull();
});

it('round-trips seeded reordered catalogues by exact provider, model, and effort identifiers', () => {
  let seed = 1201;
  for (let trial = 0; trial < 32; trial++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const models = seed % 2 ? left.models : [...left.models].reverse();
    const runtimes = seed % 3 ? [{ ...left, models }, right] : [right, { ...left, models }];
    const model = left.models[(seed >>> 3) % left.models.length];
    const reasoning = model.reasoning ?? left.reasoningOptions;
    const effort = reasoning[(seed >>> 17) % reasoning.length].id;
    const result = assistantSettingsSchema.parse(runtimeSettings({ status: catalogue({ runtimes }), provider: left.id, model: model.id, effort }));
    const selection = pickerSelection({ settings: catalogue({ settings: result }), runtimes });
    expect(runtimeChoice({ selection, runtimes })).toEqual({ provider: left.id, model: model.id, effort });
    expect(result).toEqual({ mode: 'model', provider: left.id, model: model.id, connectionId: initial.connectionId, effort });
  }
});

function settingsPort({ accepted }: { accepted: AssistantSettings[] }) {
  let stored: AssistantSettings = initial;
  const attempts: AssistantSettings[] = [];
  const host = testStudio();
  function attach({ target }: { target: ReturnType<typeof testStudio> }) {
    const api = target.props.api;
    api.settings = async () => ({ ok: true, value: catalogue({ settings: stored }) });
    api.setSettings = async ({ settings }) => {
      const next = accepted[attempts.push(settings) - 1];
      if (!next) return error;
      expect(settings).toEqual(next);
      stored = settings;
      return { ok: true, value: catalogue({ settings: stored }) };
    };
  }
  attach({ target: host });
  return { host, attempts, attach, stored: () => stored };
}

it('restores the exact saved provider, model and effort after a new session reads the persistent port', async () => {
  const f = settingsPort({ accepted: [savedSmall] });
  const reopened = testStudio();
  try {
    await f.host.props.session.refresh();
    const opened = renderHook(() => useOMChatPane({ ...f.host.props, sample: false, available: true, open: true, toggle() {} }));
    await act(async () => { await opened.result.current.pane.onSelectionChange!({ agentId: 'om-runtime:sample-provider-a', model: 'sample-small', reasoning: 'high' }); });
    expect(f.stored()).toEqual(savedSmall);
    opened.unmount();
    f.attach({ target: reopened });
    await reopened.props.session.refresh();
    const remounted = renderHook(() => useOMChatPane({ ...reopened.props, sample: false, available: true, open: true, toggle() {} }));
    expect(remounted.result.current.pane.selection).toEqual({
      agentId: 'om-runtime:sample-provider-a', model: 'sample-small', reasoning: 'high',
    });
  } finally { f.host.dispose(); reopened.dispose(); }
});

it('rolls back the visible setting on failure and persists a deliberate retry', async () => {
  const f = settingsPort({ accepted: [savedSmall] });
  const session = f.host.props.session;
  try {
    const save = f.host.props.api.setSettings!;
    f.host.props.api.setSettings = async ({ settings }) => {
      expect(settings).toEqual(savedSmall);
      f.host.props.api.setSettings = save;
      return error;
    };
    await session.refresh();
    const select = { provider: left.id, model: 'sample-small', effort: 'high' };
    await session.selectRuntime(select);
    expect({ settings: session.getSnapshot().settings?.settings, notice: session.getSnapshot().notice, stored: f.stored() })
      .toEqual({ settings: initial, notice: 'Assistant selection could not be saved.', stored: initial });
    await session.selectRuntime(select);
    expect({ settings: session.getSnapshot().settings?.settings, notice: session.getSnapshot().notice, stored: f.stored() })
      .toEqual({ settings: savedSmall, notice: 'Assistant selection saved.', stored: savedSmall });
  } finally { f.host.dispose(); }
});

it('queues an effort edit behind the in-flight model save and persists it against that model', async () => {
  const f = settingsPort({ accepted: [savedLargeMedium, savedLargeHigh] });
  const session = f.host.props.session;
  const first = Promise.withResolvers<void>();
  try {
    const save = f.host.props.api.setSettings!;
    f.host.props.api.setSettings = async input => {
      f.host.props.api.setSettings = save;
      await first.promise;
      return save(input);
    };
    await session.refresh();
    const modelSave = session.selectRuntime({ provider: left.id, model: 'sample-large', effort: 'medium' });
    const effortSave = session.selectRuntime({ effort: 'high' });
    expect({ visible: session.getSnapshot().settings?.settings, stored: f.stored(), attempts: f.attempts })
      .toEqual({ visible: savedLargeMedium, stored: initial, attempts: [] });
    first.resolve();
    await Promise.all([modelSave, effortSave]);
    expect(f.attempts).toEqual([savedLargeMedium, savedLargeHigh]);
    expect({ settings: session.getSnapshot().settings?.settings, stored: f.stored() })
      .toEqual({ settings: savedLargeHigh, stored: savedLargeHigh });
  } finally { first.resolve(); f.host.dispose(); }
});

it('keeps the model clicked while the preceding runtime choice is still saving', queuedModelChoice);

it('returns to the chosen API provider and model after a CLI switch and reload', async () => {
  let stored: AssistantSettings = initial;
  let lastApi = initial as AssistantSettings;
  const alternate = { ...right, models: [...right.models, { id: 'alternate', label: 'Alternate' }] };
  function openSession() {
    const host = testStudio();
    const status = () => catalogue({ settings: stored, runtimes: [left, alternate, cli].map(runtime =>
      runtime.id === lastApi.provider ? { ...runtime, savedSelection: { model: lastApi.model } } : runtime) });
    host.props.api.settings = async () => ({ ok: true, value: status() });
    host.props.api.setSettings = async ({ settings }) => {
      stored = settings;
      if (settings.mode === 'model') lastApi = settings;
      return { ok: true, value: status() };
    };
    return host;
  }
  const first = openSession();
  const pick = { provider: right.id, model: 'alternate' };
  try {
    const { session } = first.props;
    await session.refresh();
    expect(await session.selectRuntime(pick)).toBe(true);
    expect(stored).toMatchObject(pick);
    expect(await session.selectRuntime({ provider: cli.id, model: cli.models[0].id })).toBe(true);
  } finally { first.dispose(); }
  const reopened = openSession();
  try {
    await reopened.props.session.refresh();
    expect(reopened.props.session.getSnapshot().settings?.settings.mode).toBe('cli');
    const hook = renderHook(() => useOMChatPane({ ...reopened.props, sample: false, available: true, open: true, toggle() {} }));
    await act(async () => hook.result.current.pane.onExecutionModeChange!('api'));
    expect(reopened.props.session.getSnapshot().settings?.settings).toMatchObject({ mode: 'model', ...pick });
    hook.unmount();
  } finally { reopened.dispose(); }
});
