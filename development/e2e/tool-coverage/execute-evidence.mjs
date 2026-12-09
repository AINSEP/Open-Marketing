import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { rows } from '../evidence.mjs';

/** The agent reports the target, not the execute_tool envelope. A successful scripted
 * response plus the exact target input and completed dispatcher receipt proves the envelope. */
export async function provesExecuteTool({ ctx }) {
  const targets = ctx.scenario.expect.calls.filter(({ input, result, receipt }) =>
    input !== undefined && result?.output !== undefined && receipt?.status === 'completed');
  if (!targets.length) return false;
  const config = JSON.parse(await readFile(ctx.files.config, 'utf8'));
  if (config.replay) return false;
  const captured = new Set(rows({ file: ctx.files.capture }).map(({ turn }) => turn));
  for (const [index, { calls }] of ctx.scenario.modelTurns.entries()) {
    if (captured.has(index + 1) && calls?.some(({ name, input }) => witnessedTarget({ name, input, targets }))) return true;
  }
  return false;
}

function witnessedTarget({ name, input, targets }) {
  return name === 'execute_tool' && targets.some(({ name: target, input: expected }) =>
    target === input?.name && isDeepStrictEqual(expected, input?.input));
}
