/** Server-owned request evidence. No agent-supplied number can establish a charge. */
// JINI gap: The model broker emits request ledger rows; it has no OM per-run read model over them.
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { sql } from 'kysely';
import { z } from 'zod';
import type { AssistantUsage, RunGrantMetadata, Scope } from '@open-marketing/contracts';
import { reportedUsageSchema } from '@open-marketing/contracts';
import type { CampaignSqlPort } from '@open-marketing/campaigns';
import type { RequestUsage } from './model-protocols.js';

import type { AssistantEventReads, UsageScope } from './assistant-event-reads.js';

/** Append intent before egress and at most one completion after EOF. No updates/deletes/retries.
 * An absent completion proves an unknown outcome after interruption or process loss. O(1) write.
 */
export async function appendUsage(required: { db: CampaignSqlPort; grant: RunGrantMetadata; requestId: string; kind: 'intent' | 'completion'; provider: string; model: string; now: number; usage?: RequestUsage }): Promise<void> {
 const written = await required.db.query({ text: 'INSERT INTO om_model_usage(request_id,kind,run_id,owner_id,workspace_id,recorded_at,input_tokens,output_tokens,evidence_json) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9 WHERE $2=\'completion\' OR (SELECT COUNT(*) FROM om_model_usage WHERE run_id=$3 AND owner_id=$4 AND workspace_id=$5 AND kind=\'intent\')<=100',
  values: [required.requestId, required.kind, required.grant.runId, required.grant.scope.ownerId, required.grant.scope.workspaceId, required.now,
   required.usage?.input ?? null, required.usage?.output ?? null,
   JSON.stringify({ provider: required.provider, model: required.model, usage: required.usage })] });
 if (written.rowCount !== 1) throw new Error('Model request limit reached');
}
/** Read one turn's token counts and duration; a count the AI never reported stays absent. */
export async function readUsage(required: UsageScope & { eventReads: Pick<AssistantEventReads, 'usageEvidence'> }): Promise<AssistantUsage> {
 const { runId, ownerId, workspaceId } = required;
 const [row] = await required.eventReads.usageEvidence({ runId, ownerId, workspaceId });
 if (!row || row.mode === 'sandbox') return { kind: 'usage' };
 return { kind: 'usage', durationMs: row.duration == null ? undefined : Math.max(0, Number(row.duration)),
  ...(row.mode === 'cli' ? cliUsage({ terminal: row.terminal }) : modelUsage({ row })) };
}
/** Malformed or absent reports contribute no counts. */
function cliUsage(required: { terminal: unknown }): z.infer<typeof reportedUsageSchema> {
 try {
  if (typeof required.terminal !== 'string' || required.terminal.length > 65536) return {};
  const envelope = z.object({ payload: z.object({ usage: reportedUsageSchema.optional() }) }).safeParse(JSON.parse(required.terminal));
  return envelope.success ? envelope.data.payload.usage ?? {} : {};
 } catch { /* Missing usage metadata must not invalidate a terminal response. */ return {}; }
}
function modelUsage(required: { row: Record<string, unknown> }): z.infer<typeof reportedUsageSchema> {
 const { row } = required;
 return { inputTokens: optionalCount({ value: row.input_tokens }), outputTokens: optionalCount({ value: row.output_tokens }) };
}
function optionalCount(required: { value: unknown }): number | undefined { return required.value == null ? undefined : Number(required.value); }

/** Use only persisted, run-keyed totals. Never add live events to this projection. */
export async function conversationUsage({ kernel, scope, conversationId }: {
 kernel: Pick<KyselyKernel<unknown>, 'query'>; scope: Scope; conversationId: string;
}) {
 const [row] = await kernel.query(sql<{ runs: number; input_tokens: number | null; output_tokens: number | null; duration_ms: number | null }>`
  SELECT runs,input_tokens,output_tokens,duration_ms FROM om_chat_usage_totals
  WHERE owner_id=${scope.ownerId} AND workspace_id=${scope.workspaceId} AND conversation_id=${conversationId}`);
 if (!row) return { runs: 0 };
 return { runs: row.runs, inputTokens: row.input_tokens ?? undefined, outputTokens: row.output_tokens ?? undefined,
  durationMs: row.duration_ms ?? undefined };
}
