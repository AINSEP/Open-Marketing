import type { ObserverPort } from '@open-marketing/contracts';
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

it('settles start and closes the server when stop is called before it binds', async () => {
 const listener = createAgentHttpListener({ createServer, token: 'control' });
 const start = listener.start({ async handle() { return { status: 200, body: {} }; } });
 try {
  const stop = listener.stop({});
  await expect(stop).resolves.toEqual({ ok: true, value: undefined });
  await expect(start).resolves.toEqual({ ok: true, value: undefined });
  expect(listener.origin({})).toBeNull();
  await expect(listener.start({ async handle() { return { status: 200, body: {} }; } })).resolves.toMatchObject({ ok: true });
 } finally { await listener.stop({}); }
});

it('records a masked handler failure even when the observer throws after writing', async () => {
 const saved: unknown[] = [];
 const observer: ObserverPort = { observe(event) { saved.push(event); throw Error('offline'); } };
 const listener = createAgentHttpListener({ createServer, token: 'fixture-key', observer });
 try {
  await listener.start({ async handle() { throw new TypeError('private-message fixture-key'); } });
  const response = await fetch(new URL('/internal/v1/health', listener.origin({})!), { headers: { authorization: 'Bearer fixture-key' } });
  expect(response.status).toBe(503);
  expect(await response.json()).toMatchObject({ error: { message: 'Agent control unavailable' } });
  expect(saved).toMatchObject([{ operation: 'agent.http.request', outcome: 'unavailable', vendorMessage: 'TypeError' }]);
  expect(JSON.stringify(saved)).not.toMatch(/private-message|fixture-key/);
 } finally { await listener.stop({}); }
});
