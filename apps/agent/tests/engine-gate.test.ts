import { setTimeout as wait } from 'node:timers/promises';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';
import { startModelGate } from '../src/runtime/engine-gate.js';
import { startModelService } from './support/model-service.js';

it('closes the model request on cancel even after memory was collected while the reply streamed', async () => {
 setFlagsFromString('--expose-gc');
 const collect = runInNewContext('gc') as () => void;
 const service = await startModelService({ protocol: 'anthropic', token: 'token', script: [{ hold: true, text: 'Never finished' }] });
 const run = new AbortController(); const failed = vi.fn();
 const gate = await startModelGate({ target: service.brokerBaseUrl + '/fixture-service/v1', fetch, signal: run.signal, failed });
 try {
  const reply = await fetch(gate.baseUrl + '/messages', { method: 'POST', headers: { 'x-api-key': 'token' }, body: JSON.stringify({ tools: [{ name: 'tool' }] }) });
  const reader = reply.body!.getReader();
  await reader.read();
  collect(); await wait(20); collect();
  run.abort();
  await vi.waitFor(() => expect(service.dropped()).toBe(1), { timeout: 2000 });
  await expect(reader.read()).rejects.toThrow();
  expect(failed).not.toHaveBeenCalled();
 } finally { await gate.close(); await service.close(); }
});
