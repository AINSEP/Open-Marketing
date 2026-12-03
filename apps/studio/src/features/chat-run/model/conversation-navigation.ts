import { conversationNavigationSchema } from '@open-marketing/contracts';
import type { StudioPayload } from '../../../shared/api/index.js';

/** Read only a fresh completion for a matching operation requested in this run. */
export function navigationTarget({ payload, tools, handled }: { payload: Extract<StudioPayload, { type: 'tool_result' }>;
  tools: readonly { operationId: string; name: string; status: string }[]; handled: Set<string> }) {
  const { result, operationId } = payload;
  if (result.status !== 'completed' || handled.has(operationId)) return;
  const tool = tools.find(entry => entry.operationId === operationId);
  if (!tool || !['running', 'pending', 'completed'].includes(tool.status)) return;
  if (!['om_conversations_open', 'om_conversations_create'].includes(tool.name)) return;
  handled.add(operationId);
  const output = result.output as { navigation?: unknown } | null;
  return conversationNavigationSchema.safeParse(output?.navigation).data?.conversationId;
}
