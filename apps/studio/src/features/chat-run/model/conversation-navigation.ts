import { conversationNavigationSchema } from '@open-marketing/contracts';
import type { StudioPayload } from '../../../shared/api/index.js';

export interface ConversationNavigation { handled: Set<string>; target?: string }

/** Retain the latest matching completion from the attached run. O(tools), bounded to 100 entries. */
export function retainConversationNavigation({ payload, tools, navigation }: { payload: Extract<StudioPayload, { type: 'tool_result' }>;
  tools: readonly { operationId: string; name: string; status: string }[]; navigation?: ConversationNavigation }): void {
  if (!navigation) return;
  const { result, operationId } = payload;
  if (result.status !== 'completed' || navigation.handled.has(operationId)) return;
  const tool = tools.find(entry => entry.operationId === operationId);
  if (!tool || !['running', 'pending', 'completed'].includes(tool.status)) return;
  if (!['om_conversations_open', 'om_conversations_create'].includes(tool.name)) return;
  navigation.handled.add(operationId);
  const output = result.output as { navigation?: unknown } | null;
  const parsed = conversationNavigationSchema.safeParse(output?.navigation);
  if (parsed.success) navigation.target = parsed.data.conversationId;
}
