import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { META_TOOLS, scriptedCall } from '@jini-ai/mcp';
import { expect, it } from 'vitest';
import { witnessedGateways } from '../e2e/tool-coverage/execute-evidence.mjs';
import { newestAttempts, toolCoverage } from '../e2e/tool-coverage/gate.mjs';

const snapshot = {
  catalog: [{ name: 'covered', available: true }, { name: 'old', available: true },
    { name: 'new', available: true }, { name: 'hidden', available: false }],
  tested: new Set(['covered']),
  capabilities: [{ surface: 'Studio', action: 'Invisible draft', tools: ['hidden'] },
    { surface: 'Playbook', action: 'Read things', tools: ['missing', 'covered'] }],
};

it('rejects a new executable tool without passing behavior evidence', () => {
  const result = toolCoverage({ ...snapshot, allowlist: { old: 'TODO-1' }, base: { old: 'TODO-1' } });
  expect(result.failures).toEqual(['Uncovered tool: new']);
  expect(result.gaps.map(({ action }) => action)).toEqual(['Invisible draft']);
});

it('rejects new, undocumented and stale exceptions', () => {
  const result = toolCoverage({ ...snapshot,
    allowlist: { old: 'TODO-1', new: '', covered: 'TODO-3', hidden: 'TODO-4' }, base: { old: 'TODO-1' } });
  expect(result.failures).toEqual(['Exception needs a todo: new', 'Allowlist grew: new',
    'Allowlist grew: covered', 'Remove stale exception: covered', 'Allowlist grew: hidden', 'Remove stale exception: hidden']);
});


it('credits each gateway only when a captured call has exact target and completion evidence', async () => {
  const root = await mkdtemp(join(tmpdir(), 'om-gateway-evidence-'));
  const files = { config: join(root, 'config.json'), capture: join(root, 'capture.jsonl') };
  const read = { ...scriptedCall('read', {}), name: META_TOOLS.executeReadonly };
  const write = scriptedCall('write', { amount: 2 });
  const completed = ({ name }) => ({ name, input: name === 'write' ? { amount: 2 } : {},
    result: { output: {} }, receipt: { status: 'completed' } });
  const scenario = { expect: { calls: [completed({ name: 'read' }), completed({ name: 'write' })] },
    modelTurns: [{ calls: [read] }, { calls: [write] }] };
  try {
    await writeFile(files.config, '{}');
    await writeFile(files.capture, '{"turn":1}\n');
    expect(await witnessedGateways({ ctx: { scenario, files } })).toEqual([META_TOOLS.executeReadonly]);
    await writeFile(files.capture, '{"turn":1}\n{"turn":2}\n');
    expect(await witnessedGateways({ ctx: { scenario, files } })).toEqual([META_TOOLS.executeReadonly, META_TOOLS.execute]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('reads only the newest attempt of a slice that was run again', () => {
  expect(newestAttempts({ names: ['e2e-web-1-attempt-1', 'e2e-web-2-attempt-9', 'e2e-web-2-attempt-10', 'e2e-web-2-attempt-1'] }))
    .toEqual(['e2e-web-1-attempt-1', 'e2e-web-2-attempt-10']);
});
