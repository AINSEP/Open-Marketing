import { addonSummarySchema, boundedJsonSchema, parseBoundary } from '@open-marketing/contracts';
import type { Outcome, ToolResult } from '@open-marketing/contracts';
import type { StudioApiPort } from '../../src/shared/api/index.js';

let operation = 0;
export async function addonCall(required: { api: StudioApiPort; name: string; input: unknown }): Promise<Outcome<unknown>> {
  const result = await required.api.tool!({ call: { name: required.name, input: boundedJsonSchema.parse(required.input), operationId: 'fixture-operation-' + ++operation } });
  if (!result.ok) return result;
  if (result.value.status !== 'completed') throw new Error('Fixture tool did not complete');
  return { ok: true, value: result.value.output };
}
export async function installFixture(required: { api: StudioApiPort; input: unknown }) {
  const installed = await addonCall({ ...required, name: 'addons_install' });
  return installed.ok ? parseBoundary({ schema: addonSummarySchema, input: installed.value }) : installed;
}
export function completedTool(required: { output: unknown }): Outcome<ToolResult> {
  return { ok: true, value: { status: 'completed', output: boundedJsonSchema.parse(required.output) } };
}
