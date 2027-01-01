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

it('chunks the upload, confirms an expiring public viewer and tolerates a previously revoked link', async () => {
  const url = 'https://www.dropbox.com/s/example';
  const expires = '2030-01-01T00:00:00Z';
  const { provider, fetch } = fixture({ replies: [
    Response.json({ session_id: 'session' }), new Response(null), Response.json({ id: 'id:item' }),
    Response.json({ url, expires, link_permissions: { effective_audience: { '.tag': 'public' }, link_access_level: { '.tag': 'viewer' } } }),
    Response.json({ error: { '.tag': 'shared_link_not_found' } }, { status: 409 }),
  ] });
  const remoteRef = await provider.upload(upload);
  expect(remoteRef).toBe('id:item');
  expect(fetch.mock.calls[1][1].body.byteLength).toBe(chunk);
  const finish = fetch.mock.calls[2][1];
  expect(finish.body.byteLength).toBe(1);
  expect(JSON.parse(finish.headers['Dropbox-API-Arg'])).toMatchObject({ cursor: { offset: chunk }, commit: { path: '/op-photo.png' } });
  const expiresAt = Date.parse(expires);
  expect(await provider.publish({ ...call, remoteRef, expiresAt })).toEqual({ url, expiresAt });
  expect(JSON.parse(fetch.mock.calls[3][1].body)).toEqual({ path: remoteRef, settings: { audience: 'public', access: 'viewer', expires } });
  await provider.revoke({ ...call, remoteRef, url });
  expect(fetch).toHaveBeenLastCalledWith('https://api.dropboxapi.com/2/sharing/revoke_shared_link',
    expect.objectContaining({ redirect: 'error', body: JSON.stringify({ url }), headers: expect.objectContaining({ authorization: 'Bearer fixture-bearer' }) }));
});

it('rejects incomplete lists, long session IDs and unconfirmed revocations', async () => {
  const { provider } = fixture({ replies: [Response.json({ links: [], has_more: true }),
    Response.json({ session_id: 'x'.repeat(257) }), Response.json({ links: [{ url: 'https://www.dropbox.com/file' }] }), new Response(null, { status: 403 })] });
  await expect(provider.revoke(call)).rejects.toThrow('list unavailable');
  await expect(provider.upload(upload)).rejects.toThrow('upload session');
  await expect(provider.revoke(call)).rejects.toThrow('confirm revocation');
});
