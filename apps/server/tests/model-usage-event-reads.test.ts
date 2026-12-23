import { expect, it } from 'vitest';
import { readUsage } from '../src/model-usage.js';

it('reads the current run\'s token counts from scoped event evidence and drops money saved by older versions', async () => {
 const scope = { ownerId: 'owner', workspaceId: 'workspace', runId: 'current' };
 const received: typeof scope[] = [];
 const result = await readUsage({ ...scope, eventReads: {
  async usageEvidence(input) {
   received.push(input);
   return [{ run_id: 'current', mode: 'cli', terminal: '{"payload":{"usage":{"inputTokens":12,"outputTokens":3,"costUsdMicros":"25"}}}', duration: 120 }];
  },
 } });

 expect(received).toEqual([scope]);
 expect(result).toEqual({ kind: 'usage', durationMs: 120, inputTokens: 12, outputTokens: 3 });
});

it('leaves counts the model never reported absent', async () => {
 const result = await readUsage({ ownerId: 'owner', workspaceId: 'workspace', runId: 'current', eventReads: {
  async usageEvidence() { return [{ run_id: 'current', mode: 'model', input_tokens: null, output_tokens: null, duration: null }]; },
 } });

 expect(result).toEqual({ kind: 'usage' });
});
