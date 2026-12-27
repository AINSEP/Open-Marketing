import { createHash } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import type { PluginCapabilityDependencies } from '@open-marketing/contracts';
import { createCapabilities } from '../src/index.js';
import { createTools } from '../src/instagram.js';
import { clock, context, observer, pluginDigest } from './fixtures.js';

const connection = { connectionId: 'connection', accountId: 'page-123' };
const bytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0, 13, 10, 255]);
const text = '  Exact caption\nSecond line ☀️\r\n  ';
const input = { text, image: { assetId: 'photo', sha256: createHash('sha256').update(bytes).digest('hex') } };
const call = { context, connection, input };

function publisher({ pageId = '123', receipt = { post_id: '123_456' } as unknown } = {}) {
  const fetch = vi.fn<typeof globalThis.fetch>(async (_url, options) => options?.method === 'GET'
    ? Response.json({ id: pageId, access_token: 'page-token' }) : Response.json(receipt));
  const access = vi.fn(async () => ({ ok: true as const, value: { accessToken: 'user-token' } }));
  const dependencies: PluginCapabilityDependencies = {
    fetch, credentials: { access }, clock, observer, wait: async () => ({ ok: true, value: undefined }),
    configuration: { ...connection, scope: context.scope, pluginDigest, settings: {} },
    publicationImage: { bytes, contentType: 'image/png' },
  };
  const publish = createCapabilities(dependencies)['organic.publish-image.v1'];
  return { access, dependencies, fetch, publish };
}

it('posts the exact approved bytes and caption directly to the selected Page', async () => {
  const { publish, fetch, access } = publisher();
  const scheduled = { serviceId: 'scheduler', scope: context.scope, correlationId: context.correlationId, traceId: context.traceId };
  expect(await publish({ ...call, context: scheduled })).toEqual({ ok: true, value: { status: 'published', postId: '123_456' } });
  expect(access).toHaveBeenCalledExactlyOnceWith(connection, { signal: expect.any(AbortSignal) });
  expect(fetch.mock.calls.map(([url, options]) => [url, options?.method, options?.headers, options?.redirect])).toEqual([
    ['https://graph.facebook.com/v25.0/123?fields=id,access_token', 'GET', { Authorization: 'Bearer user-token' }, 'error'],
    ['https://graph.facebook.com/v25.0/123/photos', 'POST', { Authorization: 'Bearer page-token' }, 'error'],
  ]);
  const body = fetch.mock.calls[1][1]?.body as Blob;
  const form = await new Response(body).formData();
  const fields: string[] = [];
  form.forEach((_value, name) => fields.push(name));
  expect(fields).toEqual(['picture', 'caption', 'published']);
  expect(form.get('caption')).toBe(text);
  expect(form.get('published')).toBe('true');
  const picture = form.get('picture') as File;
  expect(picture.type).toBe('image/png');
  expect(new Uint8Array(await picture.arrayBuffer())).toEqual(bytes);
});

it('stops before any lookup if the binding or approved bytes do not match', async () => {
  const { publish, fetch, access, dependencies } = publisher();
  expect(await publish({ ...call, connection: { ...connection, accountId: 'page-999' } })).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(await publish({ ...call, input: { ...input, image: { ...input.image, sha256: '0'.repeat(64) } } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
  const noApproval = createCapabilities({ ...dependencies, publicationImage: undefined })['organic.publish-image.v1'];
  expect(await noApproval(call)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(access).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it('refuses a token for another Page and never repeats a write with an unconfirmed receipt', async () => {
  const wrongPage = publisher({ pageId: '321' });
  expect(await wrongPage.publish(call)).toMatchObject({ ok: false, error: { code: 'forbidden' } });
  expect(wrongPage.fetch).toHaveBeenCalledTimes(1);
  const missingPostId = publisher({ receipt: { id: '456' } });
  expect(await missingPostId.publish(call)).toEqual({ ok: true, value: { status: 'unknown' } });
  expect(missingPostId.fetch).toHaveBeenCalledTimes(2);
});

it('discovers a Page under the identifier used by the account binding', async () => {
  const { dependencies, fetch } = publisher();
  fetch.mockResolvedValueOnce(Response.json({ data: [{ id: '123', name: 'Fixture Page', access_token: 'never-return' }] }));
  const tools = createTools({ ...dependencies, configuration: { ...dependencies.configuration, accountId: null } });
  const discovered = await tools.invoke({ context, name: 'accounts_discover', input: { accountId: 'page-123' },
    operationId: 'discover-page', connection: { ...connection, accountId: null }, moneyExposure: null, requiredLimit: null });
  expect(discovered).toEqual({ ok: true, value: { accounts: [{ accountId: 'page-123', label: 'Fixture Page' }], hasMore: false } });
  expect(fetch).toHaveBeenCalledExactlyOnceWith(
    'https://graph.facebook.com/v26.0/me/accounts?fields=id%2Cname&limit=100', expect.objectContaining({ method: 'GET' }));
});
