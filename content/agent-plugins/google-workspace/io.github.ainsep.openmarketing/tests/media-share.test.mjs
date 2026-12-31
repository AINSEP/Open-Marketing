import { afterEach, expect, it, vi } from 'vitest';
import { createMediaShareProvider, oauth } from '../media-share.mjs';

const chunk = 8 * 1024 * 1024;
const input = { accessToken: 'expired-fixture', trace: { 'x-trace': 'trace' }, remoteRef: 'file' };
const upload = { ...input,
  operationId: 'op/1', filename: 'café?.png', contentType: 'image/png', bytes: new Uint8Array(3) };

function setup({ replies = [] } = {}) {
  const dispose = vi.fn();
  const fetch = vi.fn(async () => {
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (!reply) throw new Error('Unexpected request');
    return reply;
  });
  const provider = createMediaShareProvider({ fetch,
    createDeadlineSignal: () => ({ signal: new AbortController().signal, dispose }),
    async json({ response, acceptedStatus }) {
      if (!response.ok && response.status !== acceptedStatus) throw new Error('Request refused');
      return response.json();
    },
  });
  return { provider, fetch, dispose };
}

afterEach(() => vi.restoreAllMocks());

it('refuses a missing token before opening a request', async () => {
  const { provider, fetch } = setup();
  await expect(provider.publish({ ...input, accessToken: '' })).rejects.toThrow(/token/i);
  await expect(provider.upload({ ...upload, accessToken: undefined })).rejects.toThrow(/token/i);
  await expect(provider.revoke({ ...input, accessToken: '   ' })).rejects.toThrow(/token/i);
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps transport and malformed response details out of errors and logs', async () => {
  const logs = ['log', 'info', 'warn', 'error', 'debug'].map(method => vi.spyOn(console, method).mockImplementation(() => {}));
  const privateText = input.accessToken + ' fixture-key';
  for (const reply of [new Error(privateText), new Response(privateText)]) {
    const { provider, dispose } = setup({ replies: [reply] });
    await expect(provider.publish(input)).rejects.toThrow(/^Sharing request failed$/);
    expect(dispose).toHaveBeenCalledOnce();
  }
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

it('rejects every HTTP error including expired authorization without echoing the response', async () => {
  const logs = ['log', 'info', 'warn', 'error', 'debug'].map(method => vi.spyOn(console, method).mockImplementation(() => {}));
  for (let status = 300; status <= 599; status++) {
    const { provider, dispose } = setup({ replies: [new Response(status === 304 ? null : 'expired-fixture fixture-key', { status })] });
    await expect(provider.publish(input)).rejects.toThrow(/^Sharing request failed$/);
    expect(dispose).toHaveBeenCalledOnce();
  }
  for (const log of logs) expect(log).not.toHaveBeenCalled();
});

const location = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=fixture';
const session = () => new Response(null, { headers: { location } });
const partial = ({ range }) => new Response(null, { status: 308, headers: { range } });

it('maps the published OAuth endpoints and base scopes', () => {
  const connection = { authorizationEndpoint: 'authorize', tokenEndpoint: 'token', authorizationParams: { public: { prompt: 'consent' } } };
  expect(oauth({ registryJson: ({ path }) => path.endsWith('products.json') ? { baseScopes: ['file'] } : { connections: [connection] } }))
    .toMatchObject({ provider: { defaultScopes: ['file'], authorizationEndpoint: 'authorize', tokenEndpoint: 'token', usesPkce: true },
      extraAuthorizationParams: { prompt: 'consent' } });
});

it('keeps chunks bounded and resumes from the acknowledged offset after an interrupted PUT', async () => {
  const { provider, fetch, dispose } = setup({ replies: [session(), new Response(null, { status: 503 }),
    partial({ range: 'bytes=0-8388607' }), Response.json({ id: 'file' })] });
  expect(await provider.upload({ ...upload, bytes: new Uint8Array(chunk + 1) })).toBe('file');
  const [start, first, probe, last] = fetch.mock.calls;
  expect(start[1]).toMatchObject({ method: 'POST', redirect: 'manual', headers: { authorization: 'Bearer expired-fixture',
    'x-trace': 'trace', 'x-upload-content-length': String(chunk + 1) }, body: JSON.stringify({ name: upload.filename }) });
  expect(first[0]).toBe(location);
  expect(first[1].body.byteLength).toBe(chunk);
  expect(probe[1].headers['content-range']).toBe('bytes */8388609');
  expect(last[1].headers['content-range']).toBe('bytes 8388608-8388608/8388609');
  expect(last[1].body.byteLength).toBe(1);
  expect(dispose).toHaveBeenCalledTimes(4);
});

it('limits retries without progress and refuses impossible acknowledgements', async () => {
  const { provider, fetch } = setup({ replies: [session(), ...Array.from({ length: 5 }, () => partial({ range: '' }))] });
  await expect(provider.upload(upload)).rejects.toThrow('did not finish');
  expect(fetch).toHaveBeenCalledTimes(6);
  await expect(setup({ replies: [session(), partial({ range: 'bytes=0-3' })] }).provider.upload(upload)).rejects.toThrow('offset');
  await expect(setup({ replies: [session(), new Response(null, { status: 413 })] }).provider.upload(upload)).rejects.toThrow('upload refused');
  await expect(setup({ replies: [session(), Response.json({ id: 'x'.repeat(193) })] }).provider.upload(upload)).rejects.toThrow('identifier');
});

it('does not send file bytes to a different origin', async () => {
  const { provider, fetch } = setup({ replies: [new Response(null, { headers: { location: 'https://other.invalid/' } })] });
  await expect(provider.upload(upload)).rejects.toThrow('session');
  expect(fetch).toHaveBeenCalledOnce();
});

it('publishes only confirmed unlisted reader links', async () => {
  const permission = { type: 'anyone', role: 'reader', allowFileDiscovery: false };
  const { provider, fetch } = setup({ replies: [Response.json(permission), Response.json({ ...permission, allowFileDiscovery: true })] });
  expect(await provider.publish(input)).toEqual({ url: 'https://drive.google.com/file/d/file/view' });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual(permission);
  await expect(provider.publish(input)).rejects.toThrow('unlisted viewer');
});

it('preserves individual permissions and tolerates absent files and permissions', async () => {
  const page = () => Response.json({ permissions: [{ type: 'user', id: 'owner' }, { type: 'anyone', id: 'public' }] });
  const missing = () => new Response(null, { status: 404 });
  const { provider, fetch } = setup({ replies: [page(), missing(), missing(), page(), new Response(null, { status: 403 })] });
  await provider.revoke(input);
  expect(fetch.mock.calls[1]).toEqual(['https://www.googleapis.com/drive/v3/files/file/permissions/public', expect.objectContaining({ method: 'DELETE' })]);
  await expect(provider.revoke(input)).resolves.toBeUndefined();
  await expect(provider.revoke(input)).rejects.toThrow('revocation');
});

it.each([{ permissions: Array(101).fill({}) }, { permissions: [], nextPageToken: 'more' }])('rejects incomplete lists', async page => {
  await expect(setup({ replies: [Response.json(page)] }).provider.revoke(input)).rejects.toThrow('permissions unavailable');
});

it('reconciles a lost chunk response without replaying an already committed file', async () => {
  const { provider, fetch } = setup({ replies: [session(), new Error('fixture-key'), Response.json({ id: 'committed' })] });
  expect(await provider.upload(upload)).toBe('committed');
  expect(fetch).toHaveBeenCalledTimes(3);
  expect(fetch.mock.calls[2][1].headers['content-range']).toBe('bytes */3');
  expect(fetch.mock.calls[2][1].body).toBeUndefined();
});

it('does not probe a failed upload after cancellation', async () => {
  const controller = new AbortController();
  const { provider, fetch } = setup({ replies: [session()] });
  fetch.mockImplementationOnce(async () => session()).mockImplementationOnce(async () => {
    controller.abort();
    throw new Error('fixture-key');
  });
  await expect(provider.upload({ ...upload, signal: controller.signal })).rejects.toThrow(/^Drive upload interrupted$/);
  expect(fetch).toHaveBeenCalledTimes(2);
});
