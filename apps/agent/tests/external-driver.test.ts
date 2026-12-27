import { expect, it, vi } from 'vitest';
import { META_TOOLS } from '@jini-ai/mcp';
import { createExternalDriverTurn } from '../src/composition/external-driver.js';

it('serves scoped discovery through the model tool gateway', async () => {
 const descriptor = { id: 'saved_sheet_read', description: 'Read a saved spreadsheet', inputSchema: { type: 'object' } };
 const search = [{ id: descriptor.id, description: descriptor.description }];
 const executeTool = vi.fn(async ({ call }: { call: { name: string } }) => ({
  content: JSON.stringify(call.name === META_TOOLS.search ? search : descriptor),
 }));
 const run = createExternalDriverTurn({ driver: {
  async run({ bridge, runId }) {
   const token = await bridge?.credential?.({ runId });
   const request = async ({ path }: { path: string }) => fetch(bridge!.daemonUrl + path, {
    headers: { authorization: 'Bearer ' + token },
   });
   const startup = await request({ path: '/api/tools/' + META_TOOLS.search });
   expect(startup.status).toBe(200);
   expect(await startup.json()).toMatchObject({ id: META_TOOLS.search });
   const found = await request({ path: '/api/tools/search?q=spreadsheet+read&limit=3' });
   expect(found.status).toBe(200);
   expect(await found.json()).toEqual(search);
   const described = await request({ path: '/api/tools/' + descriptor.id });
   expect(described.status).toBe(200);
   expect(await described.json()).toEqual(descriptor);
   return 'completed';
  },
 } });
 await run({ runId: 'run', prompt: 'Read the spreadsheet', signal: new AbortController().signal,
  tools: [{ name: META_TOOLS.search, description: 'Find tools', inputSchema: { type: 'object' }, effects: ['read'] }],
  onText: vi.fn(), executeTool });
 expect(executeTool.mock.calls).toEqual([
  [expect.objectContaining({ call: expect.objectContaining({ name: META_TOOLS.search, input: { query: 'spreadsheet read', limit: 3 } }) })],
  [expect.objectContaining({ call: expect.objectContaining({ name: META_TOOLS.describe, input: { id: descriptor.id } }) })],
 ]);
});
