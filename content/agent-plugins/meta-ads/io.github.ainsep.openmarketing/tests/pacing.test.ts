import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { pluginConfigurationSchema } from '@open-marketing/contracts';
import type { CallContext, CampaignDeploymentRequired, PluginCapabilityDependencies } from '@open-marketing/contracts';
import { bindDispatch, graphResponse } from '../src/instagram-fetch.js';
import { uploadAdImage } from '../src/ad-image.js';

const now = 1790000000000;
const context: CallContext = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'service', serviceId: 'campaigns' }, correlationId: 'correlation', traceId: 'trace' };
function fixture(required: { response?: () => Response } = {}) {
  const deferred: number[] = [];
  const calls: string[] = [];
  const dependencies: PluginCapabilityDependencies = {
    configuration: pluginConfigurationSchema.parse({ scope: context.scope, connectionId: 'connection', accountId: '123', pluginDigest: 'a'.repeat(64), settings: {} }),
    clock: { now: () => now }, pace: { defer: input => { deferred.push(input.untilMs); } },
    observer: { observe() {} }, wait: async () => ({ ok: true, value: undefined }),
    credentials: { access: async () => ({ ok: true, value: { accessToken: 'synthetic-secret' } }) },
    fetch: async url => { calls.push(String(url)); return required.response?.() ?? Response.json({}); },
  };
  return { dependencies, deferred, calls };
}
function headers(required: { usage: number; kind: string }): HeadersInit {
  if (required.kind === 'X-Business-Use-Case-Usage') return { [required.kind]: JSON.stringify({ '123': [{ call_count: required.usage }] }) };
  const key = required.kind === 'X-Ad-Account-Usage' ? 'acc_id_util_pct' : 'total_cputime';
  return { [required.kind]: JSON.stringify({ [key]: required.usage }) };
}
it.each(['X-Business-Use-Case-Usage', 'X-Ad-Account-Usage', 'X-App-Usage'])('applies boundary percentages from %s on success and failure', async kind => {
  for (const status of [200, 400, 503]) {
    for (const [usage, delay] of [[49, 0], [50, 0], [74, 0], [75, 300000], [100, 300000]]) {
      const f = fixture();
      await graphResponse({ response: Response.json({}, { status, headers: headers({ usage, kind }) }), token: 'synthetic-secret', pacing: f.dependencies });
      expect(f.deferred).toEqual(delay ? [now + delay] : []);
    }
  }
});
it('uses the highest percentage and latest regain/reset across all headers and use cases', async () => {
  const f = fixture();
  await graphResponse({ token: 'fixture', pacing: f.dependencies, response: Response.json({}, { headers: {
    'X-Business-Use-Case-Usage': JSON.stringify({ a: [{ call_count: 20, estimated_time_to_regain_access: 11 }], b: [{ total_time: 80, estimated_time_to_regain_access: 2 }] }),
    'X-Ad-Account-Usage': JSON.stringify({ acc_id_util_pct: 10, reset_time_duration: 700 }),
    'X-App-Usage': JSON.stringify({ total_cputime: 100 }),
  } }) });
  expect(f.deferred).toEqual([now + 700000]);
});
it.each([
  { name: 'X-Business-Use-Case-Usage', value: { a: [{ call_count: 75, estimated_time_to_regain_access: 6 }] }, delay: 360000 },
  { name: 'X-Ad-Account-Usage', value: { acc_id_util_pct: 75, reset_time_duration: 360 }, delay: 360000 },
])('converts header units: $name', async row => {
  const f = fixture();
  await graphResponse({ response: Response.json({}, { headers: { [row.name]: JSON.stringify(row.value) } }), token: 'fixture', pacing: f.dependencies });
  expect(f.deferred).toEqual([now + row.delay]);
});
it.each([undefined, '{', 'null', '[]', '{"call_count":"100"}', '{"call_count":-1}', '{"call_count":1e999}', ' '.repeat(8193)])('ignores absent/malformed/oversized headers without clearing prior pressure: %s', async value => {
  const f = fixture();
  await graphResponse({ response: Response.json({}, { headers: headers({ kind: 'X-App-Usage', usage: 75 }) }), token: 'fixture', pacing: f.dependencies });
  await graphResponse({ response: Response.json({}, { headers: value === undefined ? {} : { 'X-App-Usage': value } }), token: 'fixture', pacing: f.dependencies });
  expect(f.deferred).toEqual([now + 300000]);
});
it('bounds headers by UTF-8 bytes and ignores each malformed header independently', async () => {
  const f = fixture();
  const oversized = JSON.stringify({ call_count: 100, padding: 'é'.repeat(4090) });
  expect(Buffer.byteLength(oversized)).toBeGreaterThan(8192);
  await graphResponse({ token: 'fixture', pacing: f.dependencies, response: Response.json({}, { headers: {
    'X-App-Usage': oversized, 'X-Ad-Account-Usage': '{',
    'X-Business-Use-Case-Usage': JSON.stringify({ a: [{ total_time: 50 }] }),
  } }) });
  expect(f.deferred).toEqual([]);
});
it.each([4, 17, 32, 613, ...Array.from({ length: 15 }, (_, i) => 80000 + i)])('maps throttle code %i and defaults to 15 minutes', async code => {
  for (const status of [400, 500]) {
    const f = fixture();
    const result = await graphResponse({ response: Response.json({ error: { code, message: 'synthetic-secret' } }, { status }), token: 'synthetic-secret', pacing: f.dependencies });
    expect(result).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    if (result.ok) throw new Error('Expected throttle failure');
    if (status === 400) expect(JSON.parse(result.error.message)).toEqual({ vendorError: { httpStatus: 400, code, message: '[redacted]' } });
    else expect(result.error.message).toBe('Meta asked OM to wait before another request');
    expect(JSON.stringify(result)).not.toContain('synthetic-secret');
    expect(f.deferred).toEqual([now + 900000]);
  }
});
it('honors regain on a throttle even below the usage threshold', async () => {
  const f = fixture();
  await graphResponse({ token: 'fixture', pacing: f.dependencies, response: Response.json({ error: { code: 4 } }, { status: 400,
    headers: { 'X-Business-Use-Case-Usage': JSON.stringify({ a: [{ call_count: 49, estimated_time_to_regain_access: 2 }] }) } }) });
  expect(f.deferred).toEqual([now + 120000]);
});
it.each([3, 18, 79999, 80015])('keeps ordinary Graph error %i sanitized without quota backoff', async code => {
  const f = fixture();
  const result = await graphResponse({ token: 'synthetic-secret', pacing: f.dependencies, response: Response.json({ error: { code, message: 'synthetic-secret' } }, { status: 400 }) });
  expect(result).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  expect(JSON.stringify(result)).not.toContain('synthetic-secret');
  expect(f.deferred).toEqual([]);
});
it.each([{ retryAfter: '90', body: null }, { retryAfter: new Date(now + 90000).toUTCString(), body: 'not-json' }])(
  'classifies bare HTTP 429 with Retry-After $retryAfter', async ({ retryAfter, body }) => {
    const f = fixture();
    const response = new Response(body, { status: 429, headers: { 'Retry-After': retryAfter } });
    const result = await graphResponse({ response, token: 'fixture', pacing: f.dependencies });
    expect(result).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    expect(f.deferred).toEqual([]); // The host handles both header forms.
  },
);
it('binds host pacing to the real dispatch and never retries a create', async () => {
  const f = fixture({ response: () => Response.json({ error: { code: 613 } }, { status: 400 }) });
  const dispatch = bindDispatch({ dependencies: f.dependencies, accountId: '123' });
  const result = await dispatch({ context, connectionId: 'connection', operationId: 'create', timeoutMs: 15000,
    effect: { operationId: 'create', connectionId: 'connection', accountId: '123', effects: ['write', 'ad_spend'], argumentsDigest: 'a'.repeat(64), moneyExposure: null, requiredLimit: null },
    request: { method: 'POST', endpoint: 'https://graph.facebook.com/v26.0/act_123/campaigns', parameters: { status: 'PAUSED' } } });
  expect(result).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
  expect(f.calls).toHaveLength(1);
  expect(f.deferred).toEqual([now + 900000]);
});
it.each([200, 400])('the multipart upload also defers at status %i and sends only once', async status => {
  const f = fixture({ response: () => Response.json(status === 200 ? { images: { 'image.png': { hash: 'uploaded-hash' } } } : { error: { code: 4 } },
    { status, headers: headers({ kind: 'X-Ad-Account-Usage', usage: 75 }) }) });
  const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
  const job: CampaignDeploymentRequired = { context, operationId: 'launch', connectionId: 'connection', accountId: '123', plan: {}, dependencies: f.dependencies,
    saved: { references: {}, record: null }, checkpoint: async () => ({ ok: true, value: undefined }),
    assets: { readImage: async () => ({ ok: true, value: { bytes, mediaType: 'image/png' } }) } };
  const result = await uploadAdImage({ job, assetId: 'asset', digest: createHash('sha256').update(bytes).digest('hex') });
  expect(result).toMatchObject(status === 200 ? { ok: true, value: 'uploaded-hash' } : { ok: false, error: { code: 'limit_exceeded' } });
  expect(f.calls).toHaveLength(1);
  expect(f.deferred).toContain(now + 300000);
  if (status === 400) expect(f.deferred).toContain(now + 900000);
});
it.each([{ status: 401, code: 1, expected: 'unauthenticated' }, { status: 400, code: 190, expected: 'unauthenticated' },
  { status: 403, code: 1, expected: 'forbidden' }, { status: 400, code: 200, expected: 'forbidden' }, { status: 400, code: 100, expected: 'invalid_input' }])(
  'names a refused read (HTTP $status, code $code) as $expected and leaves writes unchanged', async ({ status, code, expected }) => {
    const reply = () => Response.json({ error: { code, message: 'refused' } }, { status });
    expect(await graphResponse({ response: reply(), token: 'synthetic-secret' }, { read: true })).toMatchObject({ ok: false, error: { code: expected } });
    expect(await graphResponse({ response: reply(), token: 'synthetic-secret' })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
  });
