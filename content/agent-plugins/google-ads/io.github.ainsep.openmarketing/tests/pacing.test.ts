import { test } from 'vitest';
import assert from 'node:assert/strict';
import { pluginConfigurationSchema } from '@open-marketing/contracts';
import type { PluginCapabilityDependencies } from '@open-marketing/contracts';
import type { VendorRequest } from '../src/types.ts';
import { fixtureBinding, fixtureContext, fixtureTime } from '../src/fixture.ts';
import { createCallTransport, createGoogleRestTransport, mutateBatch } from '../src/transport.ts';
import { success } from '../src/schema.ts';

function fixture(required: { status: number; body: unknown }) {
  const deferred: number[] = [];
  const calls: string[] = [];
  const dependencies: PluginCapabilityDependencies = {
    configuration: pluginConfigurationSchema.parse({ scope: fixtureBinding.scope, connectionId: fixtureBinding.connectionId, accountId: fixtureBinding.customerId, pluginDigest: fixtureBinding.pluginDigest, settings: {} }),
    clock: { now: () => fixtureTime }, pace: { defer: input => { deferred.push(input.untilMs); } }, observer: { observe() {} },
    wait: async () => success({ value: undefined }), credentials: { access: async () => success({ value: { accessToken: 'synthetic-secret' } }) },
    fetch: async url => { calls.push(String(url)); return Response.json(required.body, { status: required.status }); },
  };
  const created = createCallTransport({ dependencies });
  if (!created.ok) throw new Error('Invalid test transport');
  return { dependencies, transport: created.value.transport, deferred, calls };
}
function request(required: { method?: VendorRequest['method'] } = {}): VendorRequest {
  return { method: required.method ?? 'search', body: required.method === 'mutate' ? { mutateOperations: [{}] } : {}, context: fixtureContext, operationId: 'quota-fixture' };
}
function exhausted(required: { delay?: unknown; kind?: 'quota' | 'retry' } = {}) {
  const details = required.kind === 'quota'
    ? [{ '@type': 'type.googleapis.com/google.ads.googleads.v26.errors.GoogleAdsFailure', errors: [{ details: { quotaErrorDetails: { retryDelay: required.delay } } }] }]
    : [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: required.delay }];
  return { error: { status: 'RESOURCE_EXHAUSTED', details } };
}
for (const status of [429, 403, 200]) {
  for (const kind of ['quota', 'retry'] as const) {
    test(`maps RESOURCE_EXHAUSTED at ${status} with ${kind} delay and sends once`, async () => {
      const f = fixture({ status, body: exhausted({ kind, delay: '12s' }) });
      const result = await f.transport.request(request());
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error.code, 'limit_exceeded');
      assert.deepEqual(f.deferred, [fixtureTime + 12000]);
      assert.equal(f.calls.length, 1);
    });
  }
}
for (const body of [{}, { error: { message: 'quota', details: [] } }, exhausted(), exhausted({ kind: 'quota' })]) {
  test('429 without a valid delay defaults to 60 seconds', async () => {
    const f = fixture({ status: 429, body });
    const result = await f.transport.request(request());
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'limit_exceeded');
    assert.deepEqual(f.deferred, [fixtureTime + 60000]);
  });
}
for (const delay of [null, 12, '', '-12s', '12', '1e4s', 'Infinitys', '1.1234567890s', {}, '0x12s']) {
  test(`ignores malformed delay ${JSON.stringify(delay)}`, async () => {
    const f = fixture({ status: 400, body: exhausted({ delay }) });
    const result = await f.transport.request(request());
    assert.equal(result.ok, false);
    assert.deepEqual(f.deferred, [fixtureTime + 60000]);
  });
}
for (const [delay, milliseconds] of [['0s', 0], ['0.000000001s', 1], ['1.5s', 1500], ['86400s', 86400000], ['999999999999s', 86400000]] as const) {
  test(`honors/caps duration ${delay}`, async () => {
    const f = fixture({ status: 429, body: exhausted({ kind: 'quota', delay }) });
    await f.transport.request(request());
    assert.deepEqual(f.deferred, [fixtureTime + milliseconds]);
  });
}
test('distinguishes retryable Ads quota from an oversized response in one query', async () => {
  const quota = fixture({ status: 429, body: exhausted({ delay: '12s' }) });
  const oversized = fixture({ status: 200, body: { data: 'x'.repeat(1048576) } });
  for (const row of [{ fixture: quota, retryable: true }, { fixture: oversized, retryable: false }]) {
    const result = await row.fixture.transport.request(request());
    assert.ok(!result.ok);
    assert.deepEqual({ code: result.error.code, retryable: result.error.retryable }, { code: 'limit_exceeded', retryable: row.retryable });
    assert.equal(row.fixture.calls.length, 1);
  }
  assert.deepEqual(quota.deferred, [fixtureTime + 12000]);
  assert.deepEqual(oversized.deferred, []);
});
test('uses the latest valid delay; malformed evidence cannot erase it', async () => {
  const body = { error: { status: 'RESOURCE_EXHAUSTED', details: [
    ...exhausted({ kind: 'quota', delay: '120s' }).error.details,
    ...exhausted({ delay: 'invalid' }).error.details,
    ...exhausted({ delay: '12s' }).error.details,
  ] } };
  const f = fixture({ status: 429, body });
  await f.transport.request(request());
  assert.deepEqual(f.deferred, [fixtureTime + 120000]);
});
test('mutate is not retried and provider secrets never escape', async () => {
  const f = fixture({ status: 429, body: { error: { ...exhausted({ delay: '12s' }).error, message: 'synthetic-secret' } } });
  const result = await f.transport.request(request({ method: 'mutate' }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'limit_exceeded');
  assert.equal(f.calls.length, 1);
  assert.ok(f.calls[0].endsWith('googleAds:mutate'));
  assert.deepEqual(f.deferred, [fixtureTime + 12000]);
  assert.ok(!JSON.stringify(result).includes('synthetic-secret'));
});
for (const method of ['ingest', 'request_status'] as const) {
  test(`Data Manager ${method} quota errors remain unavailable without Ads pacing`, async () => {
    const f = fixture({ status: 429, body: exhausted({ delay: '12s' }) });
    const input = { ...request({ method }), body: method === 'request_status' ? { requestId: 'receipt' } : {}, cloudProjectId: 'project' };
    const result = await f.transport.request(input);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'unavailable');
    assert.deepEqual(f.deferred, []);
    assert.equal(f.calls.length, 1);
  });
}
test('ordinary errors and successful reads keep their existing mapping', async () => {
  for (const status of [200, 403, 500]) {
    const f = fixture({ status, body: { error: { status: 'PERMISSION_DENIED' } } });
    const result = await f.transport.request(request());
    assert.equal(result.ok, status === 200);
    if (!result.ok) assert.equal(result.error.code, 'unavailable');
    assert.deepEqual(f.deferred, []);
  }
});
test('optional pace port remains compatible with existing transport adapters', async () => {
  const transport = createGoogleRestTransport({ binding: fixtureBinding,
    credentials: { access: async () => success({ value: { accessToken: 'fixture' } }) },
    http: { post: async () => success({ value: { status: 429, body: {} } }) } });
  const result = await transport.request(request());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'limit_exceeded');
});

test('RESOURCE_EXHAUSTED survives malformed optional details', async () => {
  const f = fixture({ status: 403, body: { error: { status: 'RESOURCE_EXHAUSTED', details: 'malformed' } } });
  const result = await f.transport.request(request());
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.error.code, 'limit_exceeded');
  assert.deepEqual(f.deferred, [fixtureTime + 60000]);
});
for (const body of ['', 'not-json']) {
  test(`HTTP 429 still defers with undecodable body ${JSON.stringify(body)}`, async () => {
    const f = fixture({ status: 429, body: {} });
    const created = createCallTransport({ dependencies: { ...f.dependencies, fetch: async () => new Response(body, { status: 429 }) } });
    assert.ok(created.ok);
    const result = await created.value.transport.request(request());
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, 'limit_exceeded');
    assert.deepEqual(f.deferred, [fixtureTime + 60000]);
  });
}

test('stops at the shared developer-token quota and resumes on the next day', async () => {
  const f = fixture({ status: 200, body: {} });
  const midnight = Date.parse('2026-12-19T00:00:00Z');
  let now = midnight - 1000;
  let used = 0;
  let window = 0;
  let token = 'a'.repeat(22);
  const keys: string[] = [];
  const dependencies: PluginCapabilityDependencies = {
    ...f.dependencies,
    clock: { now: () => now },
    configuration: { ...f.dependencies.configuration, settings: { dailyOperationsLimit: 2 } },
    credentials: { access: async () => success({ value: { accessToken: 'fixture', secrets: { developerToken: token } } }) },
    pace: { defer() {}, reserveQuota({ key, units, limit, untilMs }) {
      keys.push(key);
      if (window !== untilMs) { window = untilMs; used = 0; }
      if (used + units > limit) return false;
      used += units;
      return true;
    } },
  };
  const first = createCallTransport({ dependencies });
  const second = createCallTransport({ dependencies: {
    ...dependencies, configuration: { ...dependencies.configuration, accountId: '2222222222' },
  } });
  assert.ok(first.ok && second.ok);
  assert.ok((await first.value.transport.request({ ...request({ method: 'mutate' }), body: {
    mutateOperations: [{ campaignOperation: {} }, { adGroupOperation: {} }], partialFailure: false,
  } })).ok);
  assert.deepEqual(await second.value.transport.request(request()), {
    ok: false, error: { code: 'limit_exceeded', retryable: true, retryAfterSeconds: 1,
      message: 'daily Google Ads limit reached, resumes at 2026-12-19T00:00:00.000Z' },
  });
  assert.equal(f.calls.length, 1);
  assert.equal(keys[0], keys[1]);
  assert.ok(!keys[0].includes(token));
  now = midnight;
  assert.ok((await second.value.transport.request(request())).ok);
  token = 'b'.repeat(22);
  assert.ok((await first.value.transport.request(request())).ok);
  assert.notEqual(keys[2], keys[3]);
});

test('sends a valid mutate batch once and rejects oversized batches before fetch', async () => {
  const f = fixture({ status: 200, body: {} });
  const operations = [{ campaignOperation: {} }, { adGroupOperation: {} }];
  const bodies: unknown[] = [];
  const created = createCallTransport({ dependencies: { ...f.dependencies, fetch: async (_url, init) => {
    bodies.push(JSON.parse(String(init?.body)));
    throw new Error('Lost response');
  } } });
  assert.ok(created.ok);
  const input = { transport: created.value.transport, context: fixtureContext, operationId: 'batch-fixture' };
  const result = await mutateBatch({ ...input, operations });
  assert.ok(!result.ok);
  assert.equal(result.error.retryable, false);
  const oversized = await mutateBatch({ ...input, operations: Array.from({ length: 10001 }, () => operations[0]) });
  assert.ok(!oversized.ok);
  assert.equal(oversized.error.code, 'limit_exceeded');
  assert.deepEqual(bodies, [{ mutateOperations: operations, partialFailure: false }]);
});

test('charges a queued request against the day it reaches fetch', async () => {
  const f = fixture({ status: 200, body: {} });
  const midnight = Date.parse('2026-12-19T00:00:00Z');
  let now = midnight - 1000;
  const deadlines: number[] = [];
  const created = createCallTransport({ dependencies: {
    ...f.dependencies,
    clock: { now: () => now },
    credentials: { access: async () => success({ value: { accessToken: 'fixture', secrets: { developerToken: 'a'.repeat(22) } } }) },
    pace: {
      defer() {},
      reserveQuota({ untilMs }) { deadlines.push(untilMs); return true; },
      async fetch({ url, init, admit, classify }) {
        now = midnight;
        assert.ok(admit?.({}).ok);
        return classify({ response: await f.dependencies.fetch(url, init) });
      },
    },
  } });
  assert.ok(created.ok);
  assert.ok((await created.value.transport.request(request())).ok);
  assert.deepEqual(deadlines, [Date.parse('2026-12-20T00:00:00Z')]);
  assert.equal(f.calls.length, 1);
});
