import { afterEach, expect, it, vi } from 'vitest';
import { createMediaShareProvider } from '../media-share.mjs';

const chunk = 8 * 1024 * 1024;
const input = { accessToken: 'expired-fixture', trace: { 'x-trace': 'trace' }, remoteRef: 'id:file' };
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

const url = 'https://www.dropbox.com/s/example';
const session = () => Response.json({ session_id: 'session' });
const large = { ...upload, bytes: new Uint8Array(chunk + 1) };

it('appends a full chunk and commits only the tail at the correct cursor without overwriting', async () => {
  const { provider, fetch, dispose } = setup({ replies: [session(), new Response(), Response.json({ id: 'id:file' })] });
  expect(await provider.upload(large)).toBe('id:file');
  const calls = fetch.mock.calls;
  expect(calls.map(([address]) => address.split('/').pop())).toEqual(['start', 'append_v2', 'finish']);
  expect(calls.map(([, init]) => init.body.length)).toEqual([0, chunk, 1]);
  const finish = calls[2][1];
  expect(finish).toMatchObject({ method: 'POST', redirect: 'error', headers: { authorization: 'Bearer expired-fixture', 'x-trace': 'trace' } });
  expect(finish.headers['Dropbox-API-Arg']).not.toContain('é');
  expect(JSON.parse(finish.headers['Dropbox-API-Arg'])).toEqual({ cursor: { session_id: 'session', offset: chunk },
    commit: { path: '/op_1-café_.png', mode: 'add', autorename: false, mute: true, strict_conflict: true } });
  expect(dispose).toHaveBeenCalledTimes(3);
});

it('stops before committing refused chunks, oversized sessions or malformed identifiers', async () => {
  await expect(setup({ replies: [session(), new Response(null, { status: 413 })] }).provider.upload(large)).rejects.toThrow('chunk refused');
  await expect(setup({ replies: [Response.json({ session_id: 'x'.repeat(257) })] }).provider.upload(upload)).rejects.toThrow('session');
  await expect(setup({ replies: [session(), Response.json({ id: 'bad' })] }).provider.upload(upload)).rejects.toThrow('identifier');
});

it('confirms viewer access and returns the actual expiration', async () => {
  const link_permissions = { effective_audience: { '.tag': 'public' }, link_access_level: { '.tag': 'viewer' } };
  const link = { url, link_permissions, expires: '2030-01-01T00:00:00Z' };
  const { provider, fetch } = setup({ replies: [Response.json(link), Response.json({ ...link, url: 'https://other.invalid' }),
    Response.json({ ...link, link_permissions: { ...link_permissions, require_password: true } })] });
  const expiresAt = Date.parse(link.expires);
  expect(await provider.publish({ ...input, expiresAt })).toEqual({ url, expiresAt });
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ path: input.remoteRef,
    settings: { audience: 'public', access: 'viewer', expires: link.expires } });
  await expect(provider.publish(input)).rejects.toThrow('Invalid Dropbox link');
  await expect(provider.publish(input)).rejects.toThrow('public viewer');
});

it('revokes only direct links and accepts only the already absent conflict', async () => {
  const conflict = ({ tag }) => Response.json({ error: { '.tag': tag } }, { status: 409 });
  const { provider, fetch } = setup({ replies: [Response.json({ links: [{ url }] }), new Response(),
    conflict({ tag: 'shared_link_not_found' }), conflict({ tag: 'denied' }), new Response(null, { status: 403 })] });
  await provider.revoke(input);
  expect(JSON.parse(fetch.mock.calls[0][1].body)).toEqual({ path: input.remoteRef, direct_only: true });
  expect(JSON.parse(fetch.mock.calls[1][1].body)).toEqual({ url });
  await expect(provider.revoke({ ...input, url })).resolves.toBeUndefined();
  await expect(provider.revoke({ ...input, url })).rejects.toThrow('revocation');
  await expect(provider.revoke({ ...input, url })).rejects.toThrow('revocation');
});

it.each([{ links: Array(101).fill({ url }) }, { links: [], has_more: true }])('refuses partial share lists', async page => {
  const { provider, fetch } = setup({ replies: [Response.json(page)] });
  await expect(provider.revoke(input)).rejects.toThrow('list unavailable');
  expect(fetch).toHaveBeenCalledOnce();
});

it('refuses malformed link data before attempting revocation', async () => {
  const { provider, fetch } = setup();
  await expect(provider.revoke({ ...input, url: 'fixture-key' })).rejects.toThrow(/^Invalid Dropbox link$/);
  expect(fetch).not.toHaveBeenCalled();
});
