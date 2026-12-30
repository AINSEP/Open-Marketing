import { expect, it, vi } from 'vitest';
import { chromeReady } from '../e2e/journeys.mjs';

it('aborts the in-flight Chrome readiness probe when the wait expires', async () => {
  const aborted = vi.fn();
  const api = vi.fn(({ signal }) => {
    if (!signal) return Promise.resolve({ status: 'completed' });
    return new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => { aborted(); reject(signal.reason); }, { once: true });
    });
  });
  await expect(chromeReady({ ctx: { api } }, { timeoutMs: 10 })).rejects.toThrow('Installed Chrome did not become ready');
  expect(api).toHaveBeenCalledOnce();
  expect(aborted).toHaveBeenCalledOnce();
});
