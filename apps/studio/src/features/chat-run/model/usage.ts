import type { AgentEvent } from '@jini-ai/chat';
import type { AssistantUsage } from '@open-marketing/contracts';

/** Fixture values only; callers must opt into sample presentation explicitly. */
export const sampleReplyUsage = { kind: 'usage', durationMs: 8000, costUsdMicros: '70000', complete: true, costBasis: 'estimated' } as const;

/** Jini owns the visible cost/time summary. Preserve estimate and partial usage evidence in the events.
 * Jini AgentEvent.costUsd takes display dollars; all stored costs remain integer micros.
 * @complexity O(1). Pure DTO conversion; unknown prices remain absent, never zero-filled.
 */
export function usageEvents(required: { usage: AssistantUsage; sample?: boolean }): AgentEvent[] {
  const { usage } = required;
  const events: AgentEvent[] = [{ kind: 'usage', durationMs: usage.durationMs, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens,
    ...(usage.costBasis !== 'unavailable' && usage.costUsdMicros !== undefined ? { costUsd: Number(usage.costUsdMicros) / 1e6 } : {}) }];
  if (usage.costBasis === 'unavailable' && !required.sample) {
    if (usage.inputTokens === undefined && usage.outputTokens === undefined) return events;
    events.push({ kind: 'ext', name: 'om.usage-tokens', data: { count: (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) } });
    return events;
  }
  events.push({ kind: 'ext', name: required.sample ? 'om.sample-usage' : 'om.usage-evidence', data: { costBasis: usage.costBasis, complete: usage.complete, totalCostUsdMicros: usage.totalCostUsdMicros } });
  return events;
}
