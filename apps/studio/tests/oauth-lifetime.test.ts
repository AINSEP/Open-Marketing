/** @vitest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { usePluginOAuth } from '../src/shared/api/plugin-oauth.hooks.js';
import { sampleCredentialCards } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';

it.each(['expiry', 'completion'])('ends the outstanding sign-in lifetime on %s', async reason => {
  const host = testRuntime();
  const sample = createSampleStudioApi(host);
  const pluginId = 'sample-oauth-service';
  const credentialCards = sampleCredentialCards.filter(card => card.pluginId === pluginId && card.saveKind === 'oauth');
  const read = Promise.withResolvers<unknown>();
  const oauthStatus = vi.fn().mockResolvedValueOnce({ ok: true, value: { configured: false, credentialCards } })
    .mockReturnValueOnce(read.promise);
  const tool = vi.fn().mockResolvedValue({ ok: true, value: { status: 'completed', output: {
    transactionId: 'fixture-auth', authorizationUrl: 'https://accounts.example.test/authorize', expiresAt: 2000,
  } } });
  const api = { ...sample, tool, addons: { ...sample.addons!, oauthStatus } };
  const hook = renderHook(() => usePluginOAuth({ api, runtime: host.runtime, pluginId }));
  await act(async () => {});
  await act(async () => hook.result.current.signIn());
  expect(hook.result.current.challenge).toBeTruthy();
  act(() => hook.result.current.refresh());
  const signal = hook.result.current.signal;
  expect(signal).toBe(oauthStatus.mock.calls[1]![0].signal);
  if (reason === 'expiry') {
    act(() => host.advance({ ms: 1000 }));
    expect.soft(oauthStatus.mock.calls[1]![0].signal.aborted).toBe(true);
    expect.soft(hook.result.current.busy).toBe(false);
  }
  await act(async () => { read.resolve({ ok: true, value: { status: 'complete', connection: { status: 'saved' } } }); });
  expect(hook.result.current.connected).toBe(reason === 'completion');
  expect(signal?.aborted).toBe(true);
  expect(host.pending()).toBe(0);
  hook.unmount();
  window.sessionStorage.removeItem('om-oauth-handoff:' + pluginId);
});
