import { createServer } from 'node:http';
import { expect, it } from 'vitest';
import { createAgentHttpListener } from '../src/inbound/http.js';

it('delivers a maximum length prompt even when JSON needs six bytes for each escaped character', async () => {
 const token = 'control';
 const prompt = 'start' + '\u0000'.repeat(65_531);
 const listener = createAgentHttpListener({ createServer, token });
 try {
  await listener.start({ async handle({ body }) {
   return { status: 200, body: { matches: (body as { prompt: string }).prompt === prompt } };
  } });
  const response = await fetch(new URL('/internal/v1/runs', listener.origin({})!), {
   method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
   body: JSON.stringify({ prompt }),
  });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ matches: true });
 } finally { await listener.stop({}); }
});
