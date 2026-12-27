import { expect, it } from 'vitest';
import { z } from 'zod';
import { createHttpStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';

/** A server whose tool route fails once. It never recorded that call, so its receipt is refused. */
function failingOnce() {
  const host = testRuntime(), posts: string[] = [];
  const api = createHttpStudioApi({ runtime: host.runtime, baseUrl: 'http://fixture.test', observer: { observe() {} },
    fetch: async (url, init) => {
      if (new URL(String(url)).pathname !== '/api/tools/call')
        return Response.json({ ok: false, error: { code: 'forbidden', message: 'No such operation', retryable: false } }, { status: 403 });
      const call = JSON.parse(String(init?.body)) as { name: string };
      posts.push(call.name);
      if (posts.length === 1) return Response.json({ ok: false, error: { code: 'unavailable', message: 'HTTP request unavailable', retryable: false } }, { status: 503 });
      return Response.json({ ok: true, value: { status: 'completed', output: {} } });
    } });
  return { ...host, api, posts };
}

it.each(['om_allowance_get', 'om_paid_sending_allowance_get', 'om_jobs_list', 'om_campaign_setup_check'] as const)(
  'does not report a failed %s as an unconfirmed action, and sends it again when asked', async name => {
    const server = failingOnce(), operations = createStudioToolOperations();
    const read = () => operations.run({ api: server.api, runtime: server.runtime, name, input: {}, schema: z.object({}) });
    const failed = await read();
    expect(failed).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(operations.getSnapshot().unconfirmedId).toBeNull();
    expect(await read()).toEqual({ ok: true, value: {} });
    expect(server.posts).toEqual([name, name]);
  });

it.each(['om_alerts_list', 'om_brand_get', 'om_jobs_get', 'om_leads_list', 'om_safety_status'] as const)(
  'does not say a failed %s may have written something', async name => {
    const server = failingOnce();
    const result = await server.api.tool!({ call: { name, input: {}, operationId: 'read-1' } });
    expect(result).toMatchObject({ ok: false, error: { code: 'unavailable' } });
    expect(result.ok ? '' : result.error.message).not.toContain('outcome unknown');
  });

it('still keeps a failed write as unconfirmed', async () => {
  const server = failingOnce(), operations = createStudioToolOperations();
  const result = await operations.run({ api: server.api, runtime: server.runtime, name: 'om_allowance_set', input: {}, schema: z.object({}) });
  expect(result.ok).toBe(false);
  expect(operations.getSnapshot().unconfirmedId).not.toBeNull();
});
