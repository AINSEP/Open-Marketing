import assert from 'node:assert/strict';
import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export async function copyToolCatalog({ ctx }) {
  await copyFile(join(ctx.state, 'tool-catalog.json'), join(ctx.destination, 'tool-catalog.json'));
}

export function rememberToolEvidence({ ctx, expected }) {
  ctx.coveredTools = expected.filter(behaviorAssertion).map(({ name }) => name);
}

function behaviorAssertion({ name, result, receipt }) {
  return typeof name === 'string' && !name.includes('{{') && (result?.output !== undefined || result?.error?.code !== undefined || receipt?.status !== undefined);
}

export async function writeToolEvidence({ ctx, result }) {
  if (!result.pass || !ctx.coveredTools?.length || ctx.live) return;
  assert(ctx.destination, 'Missing tool coverage artifact directory');
  await writeFile(join(ctx.destination, 'covered-tools.json'), JSON.stringify([...new Set(ctx.coveredTools)]), { mode: 0o600 });
}
