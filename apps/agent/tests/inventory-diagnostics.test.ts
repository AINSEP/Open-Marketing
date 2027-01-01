import { expect, it } from 'vitest';
import { cliFixture } from './support/cli.js';

it('explains fallback inventory while a real discovery request is pending', async () => {
 const saved: object[] = [];
 const f = await cliFixture({ adapter: 'structural', observer: { observe(event) { saved.push(event); throw Error('offline'); } } });
 const pending = Promise.withResolvers<typeof f.detection[]>();
 f.native.detectAgents = () => pending.promise;
 try {
  expect(await f.cli.inventory({})).toMatchObject({ ok: true, value: { runtimes: [{ discoveryPending: true }] } });
  expect(saved).toContainEqual(expect.objectContaining({ operation: 'agent.cli.inventory', outcome: 'fallback', vendorMessage: 'discovery_pending' }));
 } finally { pending.resolve([f.detection]); await f.close(); }
});
