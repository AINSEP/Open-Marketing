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
  expect(fetch).not.toHaveBeenCalled();
});

