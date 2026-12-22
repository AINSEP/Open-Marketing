import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { saveEvidence } from '../e2e/evidence.mjs';

it('keeps tool call inputs, bounded, in evidence.json', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'om-evidence-'));
  try {
    const call = { name: 'assistant_show_page', operationId: 'op', input: { page: 'reports', note: 'x'.repeat(2000) } };
    await saveEvidence({ directory, observations: [], contacts: [], faults: [], checkpoints: [], refusals: [],
      runs: [{ id: 'r', status: 'done', calls: [call], cards: [], events: [] }] });
    const saved = JSON.parse(await readFile(join(directory, 'evidence.json'), 'utf8')).runs[0].calls[0].input;
    expect(saved).toContain('"page":"reports"');
    expect(saved).toHaveLength(1200);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
