import type { AgentEvent } from '@jini-ai/chat';
import type { AssistantUsage } from '@open-marketing/contracts';

/** Fixture values only; callers must opt into sample presentation explicitly. */
export const sampleReplyUsage = { kind: 'usage', durationMs: 8000 } as const;

/** Jini owns the visible time summary; token counts also ride as an extra event.
 * @complexity O(1). Pure DTO conversion; counts the AI did not report remain absent, never zero-filled.
 */
export function usageEvents(required: { usage: AssistantUsage; sample?: boolean }): AgentEvent[] {
  const { usage } = required;
  const events: AgentEvent[] = [{ kind: 'usage', durationMs: usage.durationMs, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens }];
  if (required.sample) return [...events, { kind: 'ext', name: 'om.sample-usage', data: {} }];
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) return events;
  return [...events, { kind: 'ext', name: 'om.usage-tokens', data: { count: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) } }];
}
