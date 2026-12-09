import assert from 'node:assert/strict';
import { copyFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { matches, query } from '../evidence.mjs';
import { provesExecuteTool } from './execute-evidence.mjs';

export async function copyToolCatalog({ ctx }) {
  await copyFile(join(ctx.state, 'tool-catalog.json'), join(ctx.destination, 'tool-catalog.json'));
}

export function rememberToolEvidence({ ctx, expected }) {
  ctx.coveredTools = expected.filter(behaviorAssertion).map(({ name }) => name);
}

function behaviorAssertion({ name, result, receipt }) {
  return typeof name === 'string' && !name.includes('{{') && (result?.output !== undefined || result?.error?.code !== undefined || receipt?.status !== undefined);
}

/** Verify the actual dispatcher receipt for Studio actions outside assistant runs. */
export function rememberOperationEvidence({ ctx, expected }) {
  for (const { name, input, state } of expected) {
    const rows = query({ db: ctx.files.db, sql: `SELECT payload FROM server_tool_operations
      WHERE status=? AND json_extract(payload,'$.call.name')=? AND json_extract(payload,'$.context.runId') IS NULL`,
      params: [state.status, name] });
    const call = input === undefined ? { name } : { name, input };
    assert(rows.some(({ payload }) => matches({ value: JSON.parse(payload), expected: { call, state } })),
      'Missing Studio operation evidence for ' + name);
    ctx.coveredTools.push(name);
  }
}

export async function captureStudioActions({ ctx, scope, label }) {
  ctx.studioActions ??= new Map();
  for (const action of await scope.locator('[data-action]:visible').all()) {
    const name = await action.getAttribute('data-action');
    if (!name) continue;
    const tool = name === 'navigate' ? 'page.navigate' : name;
    const key = label + ' → ' + name;
    ctx.studioActions.set(key, { surface: 'Studio', action: key, tools: [tool] });
  }
}

export async function writeToolEvidence({ ctx, result }) {
  if (!result.pass || ctx.live) return;
  assert(ctx.destination, 'Missing tool coverage artifact directory');
  if (await provesExecuteTool({ ctx })) ctx.coveredTools.push('execute_tool');
  if (ctx.coveredTools?.length) await writeFile(join(ctx.destination, 'covered-tools.json'),
    JSON.stringify([...new Set(ctx.coveredTools)]), { mode: 0o600 });
  if (ctx.studioActions?.size) await writeFile(join(ctx.destination, 'studio-actions.json'),
    JSON.stringify([...ctx.studioActions.values()]), { mode: 0o600 });
}
