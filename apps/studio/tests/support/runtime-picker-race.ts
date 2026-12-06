import assert from 'node:assert/strict';
import type { AssistantSettingsStatus } from '@open-marketing/contracts';
import { createChatSession } from '../../src/features/chat-run/model/session.js';
import { createSampleStudioApi } from '../../src/shared/api/index.js';
import { testRuntime } from './runtime.js';

export async function queuedModelChoice(): Promise<void> {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const provider = 'cli:fixture';
  const status: AssistantSettingsStatus = { ready: true, status: 'ready',
    settings: { mode: 'cli', runtimeId: 'fixture', provider: 'anthropic', model: 'opus', connectionId: null, effort: 'default' },
    runtimes: [{ id: provider, runtimeId: 'fixture', provider: 'anthropic', mode: 'cli', name: 'Test CLI',
      available: true, authStatus: 'ok', models: [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }],
      reasoningOptions: [{ id: 'default', label: 'Default' }] }],
  };
  const gate = Promise.withResolvers<void>();
  const writes: string[] = [];
  api.settings = async () => ({ ok: true, value: status });
  api.setSettings = async ({ settings }) => {
    if (writes.push(settings.model) === 1) await gate.promise;
    return { ok: true, value: { ...status, settings } };
  };
  const session = createChatSession({ api, runtime, async navigate() { throw new Error('No navigation in the picker regression'); } });
  try {
    await session.refresh();
    const runtimeClick = session.selectRuntime({ provider, model: 'opus' });
    const modelClick = session.selectRuntime({ provider, model: 'sonnet' });
    gate.resolve();
    await Promise.all([runtimeClick, modelClick]);
    assert.deepEqual(writes, ['opus', 'sonnet']);
    assert.equal(session.getSnapshot().settings?.settings.model, 'sonnet');
  } finally {
    gate.resolve();
    session.dispose();
  }
}

if (import.meta.main) await queuedModelChoice();
