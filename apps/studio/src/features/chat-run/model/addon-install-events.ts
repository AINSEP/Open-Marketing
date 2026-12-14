import type { AgentEvent } from '@jini-ai/chat';
import { addonSummarySchema, idSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import type { StudioPayload } from '../../../shared/api/index.js';

export const addonInstallSlot = 'om.addon-install';
const installTool = 'addons_install';
export const addonInstallActivitySchema = z.strictObject({
  id: idSchema,
  status: z.enum(['requested', 'installed', 'unconfirmed']),
  name: addonSummarySchema.shape.name.optional(),
});
export type InstallActivity = z.infer<typeof addonInstallActivitySchema>;

export function projectAddonInstall({ payload, tools }: {
  payload: StudioPayload; tools: readonly { operationId: string; name: string }[];
}): AgentEvent | undefined {
  if (payload.type === 'tool_requested' && payload.call.name === installTool) {
    return installSlot({ id: payload.call.operationId, status: 'requested' });
  }
  if (payload.type !== 'tool_result' && payload.type !== 'confirmation_resolved') return undefined;
  const id = payload.operationId;
  if (!tools.some(tool => tool.operationId === id && tool.name === installTool)) return undefined;
  return payload.type === 'tool_result' ? installResult({ id, result: payload.result })
    : payload.status === 'cancelled' ? installSlot({ id, status: 'unconfirmed' }) : undefined;
}

function installResult({ id, result }: { id: string; result: Extract<StudioPayload, { type: 'tool_result' }>['result'] }): AgentEvent | undefined {
  if (result.status === 'pending') return undefined;
  const installed = addonSummarySchema.safeParse(result.status === 'completed' ? result.output : undefined);
  return installed.success ? installSlot({ id, status: 'installed', name: installed.data.name })
    : installSlot({ id, status: 'unconfirmed' });
}

function installSlot(data: InstallActivity): AgentEvent {
  return { kind: 'ext', name: addonInstallSlot, data };
}
