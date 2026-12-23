/** Written-only check of the limits handed to the Node listener; nothing is bound. */
import { expect, it } from 'vitest';
import { uploadRequestMaxMs } from '@open-marketing/contracts';
import { createNodeHttpListener, type HttpEffects } from '../src/inbound/http.js';

it('gives a slow upload longer than the listener default to arrive', async () => {
  let limits: { requestTimeout?: number } | undefined;
  const effects: HttpEffects = {
    createNodeListener: required => {
      limits = required.limits;
      return { start: async () => undefined, stop: async () => undefined, origin: () => 'http://127.0.0.1:1' };
    },
    schedule: () => () => undefined,
  };
  const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, effects, ids: { next: () => 'id' }, observer: { observe() {} } });
  await listener.start({ handle: async () => ({ status: 200, body: null }) });
  expect(limits?.requestTimeout).toBe(uploadRequestMaxMs);
});
