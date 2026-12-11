import { expect, it, vi } from 'vitest';
import { ownerTool } from '../e2e/journeys.mjs';

const { time } = vi.hoisted(() => ({ time: { elapsed: 0 } }));
vi.mock('node:timers/promises', () => ({
  setTimeout: async () => { time.elapsed += 1_000; },
}));

it('waits for a pending owner seed receipt beyond the default observer deadline', async () => {
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => time.elapsed);
  const values = {};
  const api = vi.fn(async ({ path }) => {
    if (path === '/api/tools/call' || time.elapsed < 16_000) return { status: 'pending' };
    return { status: 'completed', output: { accountId: 'fixture-account' } };
  });
  try {
    await ownerTool({ ctx: { api, values },
      step: { name: 'om_account_bind', operationId: 'fixture-bind', input: {}, save: 'binding' } });
    expect(api.mock.calls.at(-1)).toEqual([{ path: '/api/tools/operations/fixture-bind' }]);
    expect(values).toEqual({ binding: { accountId: 'fixture-account' } });
  } finally {
    clock.mockRestore();
  }
});
