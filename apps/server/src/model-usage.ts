/** Server-owned request evidence. No agent-supplied number can establish a charge. */
// JINI gap: The model broker emits request ledger rows; it has no OM conversation-prefix read model or pricing provenance fields.
import { z } from 'zod';
import { sql } from 'kysely';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import type { AssistantUsage, ModelProvider, RunGrantMetadata } from '@open-marketing/contracts';
import { decimalToMicros, reportedUsageSchema } from '@open-marketing/contracts';
import type { CampaignSqlPort } from '@open-marketing/campaigns';
import type { RequestUsage } from './model-protocols.js';

type Pricing = ModelProvider['models'][number]['pricing'];
/** Convert only consumed categories; missing rates stay unknown rather than becoming free. */
function pricedTokens(required: { tokens: number; rate?: string }): bigint | undefined {
 if (required.tokens === 0) return 0n;
 if (required.rate === undefined) return undefined;
 const rate = decimalToMicros({ value: required.rate, rounding: 'reject' });
 return rate.ok ? BigInt(rate.value) * BigInt(required.tokens) : undefined;
}
/** Declared decimal rates and normalized inclusive totals; half-even rounding once per request.
 * @example requestEstimate({ pricing: model.pricing, usage });
 * @complexity O(1) exact integer arithmetic; no I/O or protocol assumptions.
 */
export function requestEstimate(required: { pricing?: Pricing; usage: RequestUsage }): string | undefined {
 const { usage, pricing } = required;
 if (!pricing || usage.unpriced || usage.input === undefined || usage.output === undefined) return undefined;
 const uncached = usage.input - usage.cachedRead - usage.cacheWrite['5m'] - usage.cacheWrite['1h'];
 if (uncached < 0) return undefined;
 const costs = [pricedTokens({ tokens: uncached, rate: pricing.inputUsdPerMTok }),
  pricedTokens({ tokens: usage.output, rate: pricing.outputUsdPerMTok }),
  pricedTokens({ tokens: usage.cachedRead, rate: pricing.cachedInputUsdPerMTok }),
  pricedTokens({ tokens: usage.cacheWrite['5m'], rate: pricing.cacheWriteUsdPerMTok?.['5m'] }),
  pricedTokens({ tokens: usage.cacheWrite['1h'], rate: pricing.cacheWriteUsdPerMTok?.['1h'] })];
 if (costs.some(cost => cost === undefined)) return undefined;
 const weighted = (costs as bigint[]).reduce((sum, cost) => sum + cost, 0n);
 const cost = decimalToMicros({ value: `${weighted}e-12`, rounding: 'half_even' });
 return cost.ok ? cost.value : undefined;
}
/** Append intent before egress and at most one completion after EOF. No updates/deletes/retries.
 * An absent completion proves an unknown outcome after interruption or process loss. O(1) write.
 */
export async function appendUsage(required: { db: CampaignSqlPort; grant: RunGrantMetadata; requestId: string; kind: 'intent' | 'completion'; provider: string; model: string; now: number; pricing?: Pricing; usage?: RequestUsage }): Promise<void> {
 const cost = required.usage?.stopped ? requestEstimate({ pricing: required.pricing, usage: required.usage }) : undefined;
 const { source, observedOn, ...rates } = required.pricing ?? {};
 const written = await required.db.query({ text: 'INSERT INTO om_model_usage(request_id,kind,run_id,owner_id,workspace_id,recorded_at,input_tokens,output_tokens,cost_usd,evidence_json) SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10 WHERE $2=\'completion\' OR (SELECT COUNT(*) FROM om_model_usage WHERE run_id=$3 AND owner_id=$4 AND workspace_id=$5 AND kind=\'intent\')<25',
  values: [required.requestId, required.kind, required.grant.runId, required.grant.scope.ownerId, required.grant.scope.workspaceId, required.now,
   required.usage?.input ?? null, required.usage?.output ?? null, null,
   JSON.stringify({ provider: required.provider, model: required.model, source, observedOn, rates: required.pricing && rates, usage: required.usage, costUsdMicros: cost })] });
 if (written.rowCount !== 1) throw new Error('Model request limit reached');
}
/** Read scoped turn usage and the conversation prefix when its transcript still exists. */
export async function readUsage(required: { kernel: Pick<KyselyKernel<unknown>, 'query'>; runId: string; ownerId: string; workspaceId: string }): Promise<AssistantUsage> {
 const rows = await required.kernel.query(sql<Record<string, unknown>>`SELECT r.run_id, json_extract(r.settings_json,'$.settings.mode') AS mode,
 COUNT(CASE WHEN u.kind='intent' THEN 1 END) AS intents, COUNT(CASE WHEN u.kind='completion' THEN 1 END) AS receipts,
 COUNT(json_extract(u.evidence_json,'$.costUsdMicros')) AS priced, SUM(u.input_tokens) AS input_tokens, SUM(u.output_tokens) AS output_tokens,
 CAST(SUM(CAST(json_extract(u.evidence_json,'$.costUsdMicros') AS INTEGER)) AS TEXT) AS cost,
 m.position AS transcript_position, m.ended_at-COALESCE(m.started_at,m.created_at) AS duration,
 (SELECT e.event_json FROM om_assistant_events e WHERE e.run_id=r.run_id AND json_extract(e.event_json,'$.kind') IN ('ended','cancelled','error') ORDER BY e.sequence DESC LIMIT 1) AS terminal
 FROM om_assistant_runs r LEFT JOIN ai_chat_messages m ON m.id=r.message_id
 LEFT JOIN om_model_usage u ON u.run_id=r.run_id AND u.owner_id=r.owner_id AND u.workspace_id=r.workspace_id
 WHERE r.owner_id=${required.ownerId} AND r.workspace_id=${required.workspaceId}
 AND r.conversation_id=(SELECT conversation_id FROM om_assistant_runs WHERE run_id=${required.runId} AND owner_id=${required.ownerId} AND workspace_id=${required.workspaceId})
 AND (m.position <= (SELECT position FROM ai_chat_messages WHERE run_id=${required.runId} AND role='assistant')
   OR (m.id IS NULL AND r.run_id=${required.runId}))
 GROUP BY r.run_id,m.position ORDER BY m.position`);
 const turns = rows.filter(row => row.mode !== 'sandbox').map(usageTurn);
 const current = turns.find(turn => turn.runId === required.runId);
 const hasTranscript = rows[0]?.transcript_position != null;
 const known = turns.flatMap(turn => turn.costUsdMicros === undefined ? [] : [BigInt(turn.costUsdMicros)]);
 return { kind: 'usage', costBasis: current?.costBasis ?? 'unavailable', complete: hasTranscript && turns.length > 0 && turns.every(turn => turn.costUsdMicros !== undefined),
  ...current?.usage, costUsdMicros: current?.costUsdMicros,
  totalCostUsdMicros: hasTranscript && known.length ? String(known.reduce((sum, cost) => sum + cost, 0n)) : undefined };
}
/** Malformed/absent reports never become zero dollars or server charge evidence. */
function cliUsage(required: { terminal: unknown }): z.infer<typeof reportedUsageSchema> {
 try {
  if (typeof required.terminal !== 'string' || required.terminal.length > 65536) return {};
  const envelope = z.object({ payload: z.object({ usage: reportedUsageSchema.optional() }) }).safeParse(JSON.parse(required.terminal));
  return envelope.success ? envelope.data.payload.usage ?? {} : {};
 } catch { return {}; }
}
function usageTurn(row: Record<string, unknown>) {
 const reported = row.mode === 'cli' ? cliUsage({ terminal: row.terminal }) : undefined;
 const priced = Number(row.intents) > 0 && row.intents === row.receipts && row.receipts === row.priced;
 const cost = reported ? reported.costUsdMicros : priced ? String(row.cost) : undefined;
 const basis = row.mode === 'cli' ? 'reported' : 'estimated';
 return { runId: row.run_id, costUsdMicros: cost, costBasis: (cost === undefined ? 'unavailable' : basis) as AssistantUsage['costBasis'],
  usage: { durationMs: row.duration == null ? undefined : Math.max(0, Number(row.duration)),
   inputTokens: reported ? reported.inputTokens : optionalCount({ value: row.input_tokens }),
   outputTokens: reported ? reported.outputTokens : optionalCount({ value: row.output_tokens }) } };
}
function optionalCount(required: { value: unknown }): number | undefined { return required.value == null ? undefined : Number(required.value); }
