import { META_TOOLS } from '@jini-ai/mcp';
import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { rows } from '../evidence.mjs';

/** The agent reports the target, not the delegated envelope. A successful scripted
 * response plus the exact target input and completed dispatcher receipt proves the envelope. */
export async function witnessedGateways({ ctx }) {
  const targets = ctx.scenario.expect.calls.filter(({ input, result, receipt }) =>
    input !== undefined && result?.output !== undefined && receipt?.status === 'completed');
  if (!targets.length) return [];
  const config = JSON.parse(await readFile(ctx.files.config, 'utf8'));
  if (config.replay) return [];
  const captured = new Set(rows({ file: ctx.files.capture }).map(({ turn }) => turn));
  const witnessed = new Set();
  for (const [index, { calls }] of ctx.scenario.modelTurns.entries()) {
    if (!captured.has(index + 1)) continue;
    for (const { name, input } of calls ?? []) if (witnessedTarget({ name, input, targets })) witnessed.add(name);
  }
  return [...witnessed];
}

function witnessedTarget({ name, input, targets }) {
  return (name === META_TOOLS.execute || name === META_TOOLS.executeReadonly) && targets.some(({ name: target, input: expected }) =>
    target === input?.toolId && isDeepStrictEqual(expected, input?.input));
}
