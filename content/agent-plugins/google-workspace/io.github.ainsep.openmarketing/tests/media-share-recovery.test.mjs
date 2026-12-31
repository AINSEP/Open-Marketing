import { createDeadlineSignal, readFetchResponseText } from '@jini-ai/platform/fetch-with-timeout';
import { expect, it, vi } from 'vitest';
import { createMediaShareProvider } from '../media-share.mjs';

const call = { accessToken: 'fixture-bearer', trace: { 'x-om-trace-id': 'trace' }, remoteRef: 'item' };
const chunk = 8 * 1024 * 1024;
const upload = { ...call, operationId: 'op', filename: 'photo.png', contentType: 'image/png', bytes: new Uint8Array(chunk + 1) };

function fixture({ replies }) {
  const fetch = vi.fn(async () => {
    const response = replies.shift();
    if (!response) throw new Error('Unexpected request');
    return response;
  });
  const provider = createMediaShareProvider({ fetch, createDeadlineSignal, async json({ response, signal, acceptedStatus }) {
    if (!response.ok && response.status !== acceptedStatus) throw new Error('Provider refused');
    const { text } = await readFetchResponseText({ response, maxResponseBytes: 65536, strictUtf8: true, result: 'details', signal });
    return JSON.parse(text);
  } });
  return { fetch, provider };
}

it('keeps provider diagnostics private for every HTTP error including expired credentials', async () => {
  const logs = ['log', 'warn', 'error', 'info', 'debug'].map(name => vi.spyOn(console, name).mockImplementation(() => {}));
  try {
    for (let status = 400; status <= 599; status++) {
      const { provider, fetch } = fixture({ replies: [new Response('fixture-bearer fixture-key', { status })] });
      await expect(provider.publish(call)).rejects.toThrow('Sharing request failed');
      expect(fetch).toHaveBeenCalledOnce();
    }
    for (const log of logs) expect(log).not.toHaveBeenCalled();
  } finally { for (const log of logs) log.mockRestore(); }
});

it('refuses missing credentials before making a request', async () => {
  const { provider, fetch } = fixture({ replies: [] });
  await expect(provider.publish({ ...call, accessToken: '' })).rejects.toThrow('Sharing access token required');
  expect(fetch).not.toHaveBeenCalled();
});

it('does not accept an oversized provider response', async () => {
  const { provider } = fixture({ replies: [new Response('fixture-key'.repeat(7000))] });
  await expect(provider.publish(call)).rejects.toThrow('Sharing request failed');
});

const location = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=fixture';
it('resumes after an interrupted chunk and removes only the public permission', async () => {
  const permission = { type: 'anyone', role: 'reader', allowFileDiscovery: false };
  const { provider, fetch } = fixture({ replies: [
    new Response(null, { headers: { location } }), new Response(null, { status: 503 }),
    new Response(null, { status: 308, headers: { range: 'bytes=0-' + (chunk - 1) } }), Response.json({ id: 'item' }),
    Response.json(permission), Response.json({ permissions: [{ type: 'user', id: 'owner' }, { ...permission, id: 'public' }] }),
    new Response(null, { status: 204 }), new Response(null, { status: 404 }),
  ] });
  expect(await provider.upload(upload)).toBe('item');
  expect(fetch.mock.calls[1][1].body.byteLength).toBe(chunk);
  expect(fetch.mock.calls[2][1].headers['content-range']).toBe('bytes */8388609');
  expect(fetch.mock.calls[3][1].body.byteLength).toBe(1);
  expect(await provider.publish(call)).toEqual({ url: 'https://drive.google.com/file/d/item/view' });
  expect(JSON.parse(fetch.mock.calls[4][1].body)).toEqual(permission);
  await provider.revoke(call);
  expect(fetch).toHaveBeenLastCalledWith('https://www.googleapis.com/drive/v3/files/item/permissions/public',
    expect.objectContaining({ method: 'DELETE', redirect: 'manual', headers: expect.objectContaining({ authorization: 'Bearer fixture-bearer' }) }));
  await provider.revoke(call);
  expect(fetch).toHaveBeenCalledTimes(8);
});

it('rejects impossible offsets, incomplete permission lists and discoverable links', async () => {
  const { provider } = fixture({ replies: [new Response(null, { headers: { location } }),
    new Response(null, { status: 308, headers: { range: 'bytes=0-99999999' } }),
    Response.json({ permissions: [], nextPageToken: 'more' }), Response.json({ type: 'anyone', role: 'reader', allowFileDiscovery: true })] });
  await expect(provider.upload(upload)).rejects.toThrow('upload offset');
  await expect(provider.revoke(call)).rejects.toThrow('permissions unavailable');
  await expect(provider.publish(call)).rejects.toThrow('unlisted viewer');
});
