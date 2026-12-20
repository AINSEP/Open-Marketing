import { expect, it } from 'vitest';
import { readUsage } from '../src/model-usage.js';

it('projects reported and estimated costs from scoped event evidence without treating a missing report as free', async () => {
 const scope = { ownerId: 'owner', workspaceId: 'workspace', runId: 'current' };
 const received: typeof scope[] = [];
 const result = await readUsage({ ...scope, eventReads: {
  async usageEvidence(input) {
   received.push(input);
   return [
    { run_id: 'older', mode: 'model', intents: 1, receipts: 1, priced: 1, cost: '15', transcript_position: 1 },
    { run_id: 'earlier-cli', mode: 'cli', terminal: '{"payload":{"usage":{"costUsdMicros":"25"}}}', transcript_position: 2 },
    { run_id: 'current', mode: 'cli', terminal: '{"payload":{"usage":{"inputTokens":12,"outputTokens":3}}}', transcript_position: 3, duration: 120 },
   ];
  },
 } });

 expect(received).toEqual([scope]);
 expect(result).toEqual({ kind: 'usage', costBasis: 'unavailable', complete: false, durationMs: 120,
  inputTokens: 12, outputTokens: 3, costUsdMicros: undefined, totalCostUsdMicros: '40' });
});
