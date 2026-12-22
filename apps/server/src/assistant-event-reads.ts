import { sql } from 'kysely';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import type { Scope } from '@open-marketing/contracts';

export type UsageScope = Scope & { runId: string };

/** Scoped event consumers get bounded pages or the evidence needed for their own decisions. */
export interface AssistantEventReads {
 page(required: { runId: string; after: number }): Promise<readonly { data: string }[]>;
 lastSequence(required: { runId: string }): Promise<number>;
 byIdentity(required: { runId: string; sequence: number; eventId: string }): Promise<string | undefined>;
 latestCliEvent(required: Scope & { conversationId: string; messageId: string; runtimeId: string | undefined; model: string }): Promise<string | undefined>;
 approvalCardRefs(required: Scope & { runIds: readonly string[] }): Promise<readonly { runId: string; cardId: string }[]>;
 chartOperations(required: Scope & { conversationId: string }): Promise<readonly unknown[]>;
 usageEvidence(required: UsageScope): Promise<readonly Record<string, unknown>[]>;
}

// JINI gap: replay has no bounded page, indexed identity lookup, or scoped terminal evidence joins.
export function bindAssistantEventReads(required: { kernel: Pick<KyselyKernel<unknown>, 'query'> }): AssistantEventReads {
 const { kernel } = required;
 return {
  page: input => kernel.query(sql<{ data: string }>`SELECT data FROM jini_event_log_entries
   WHERE run_id=${input.runId} AND cursor>${input.after} ORDER BY cursor LIMIT 128`),
  async lastSequence(input) {
   const [last] = await kernel.query(sql<{ cursor: number }>`SELECT cursor FROM jini_event_log_entries
    WHERE run_id=${input.runId} ORDER BY cursor DESC LIMIT 1`);
   return last?.cursor ?? 0;
  },
  async byIdentity(input) {
   const [previous] = await kernel.query(sql<{ data: string }>`SELECT data FROM jini_event_log_entries
    WHERE run_id=${input.runId} AND (cursor=${input.sequence} OR dedupe_key=${input.eventId}) LIMIT 1`);
   return previous?.data;
  },
  async latestCliEvent(required) {
   const [row] = await kernel.query(sql<{ data: string }>`SELECT e.data
   FROM ai_chat_messages m JOIN om_assistant_runs r ON r.run_id = m.run_id AND r.message_id = m.id
   JOIN jini_event_log_entries e ON e.run_id = r.run_id
   WHERE m.id = ${required.messageId} AND m.run_status = 'succeeded' AND r.conversation_id = ${required.conversationId}
     AND r.owner_id = ${required.ownerId} AND r.workspace_id = ${required.workspaceId} AND r.status = 'completed'
     AND json_extract(r.settings_json, '$.settings.runtimeId') = ${required.runtimeId}
     AND json_extract(r.settings_json, '$.settings.model') = ${required.model}
   ORDER BY e.cursor DESC LIMIT 1`);
   return row?.data;
  },
  async approvalCardRefs({ runIds, ownerId, workspaceId }) {
   if (!runIds.length) return [];
   return kernel.query(sql<{ runId: string; cardId: string }>`SELECT e.run_id AS runId, json_extract(e.data,'$.payload.card.cardId') AS cardId
    FROM jini_event_log_entries e JOIN om_assistant_runs r ON r.run_id=e.run_id
    WHERE r.owner_id=${ownerId} AND r.workspace_id=${workspaceId} AND e.run_id IN (${sql.join(runIds)})
    AND e.event='tool_requested' AND json_extract(e.data,'$.payload.type')='confirmation'
    GROUP BY e.run_id, cardId ORDER BY r.expires_at DESC, MAX(e.cursor) DESC LIMIT 50`);
  },
  async chartOperations({ ownerId, workspaceId, conversationId }) {
   const rows = await kernel.query(sql<{ call: string; result: string }>`SELECT
    json_extract(request.data, '$.payload.call') AS call, json_extract(receipt.data, '$.payload.result') AS result
    FROM om_assistant_runs r JOIN ai_chat_messages m ON m.id = r.message_id
    JOIN jini_event_log_entries request ON request.run_id = r.run_id
    JOIN jini_event_log_entries receipt ON receipt.run_id = r.run_id AND receipt.cursor > request.cursor
     AND json_extract(receipt.data, '$.payload.operationId') = json_extract(request.data, '$.payload.call.operationId')
    WHERE r.owner_id = ${ownerId} AND r.workspace_id = ${workspaceId} AND r.conversation_id = ${conversationId}
      AND request.event = 'tool_requested' AND receipt.event = 'tool_result'
      AND json_extract(request.data, '$.payload.call.name') IN ('assistant_render_ui', 'assistant_chart_surface')
      AND json_extract(receipt.data, '$.payload.result.status') = 'completed'
      AND json_extract(receipt.data, '$.payload.result.output.status') = 'rendered'
    ORDER BY m.position DESC, receipt.cursor DESC LIMIT 500`);
   return rows.reverse().map(row => ({ call: JSON.parse(row.call) as unknown, result: JSON.parse(row.result) as unknown }));
  },
  usageEvidence: required => kernel.query(sql<Record<string, unknown>>`SELECT r.run_id, json_extract(r.settings_json,'$.settings.mode') AS mode,
 COUNT(CASE WHEN u.kind='intent' THEN 1 END) AS intents, COUNT(CASE WHEN u.kind='completion' THEN 1 END) AS receipts,
 COUNT(json_extract(u.evidence_json,'$.costUsdMicros')) AS priced, SUM(u.input_tokens) AS input_tokens, SUM(u.output_tokens) AS output_tokens,
 CAST(SUM(CAST(json_extract(u.evidence_json,'$.costUsdMicros') AS INTEGER)) AS TEXT) AS cost,
 m.position AS transcript_position, m.ended_at-COALESCE(m.started_at,m.created_at) AS duration,
 (SELECT e.data FROM jini_event_log_entries e WHERE e.run_id=r.run_id AND e.event IN ('ended','cancelled','error') ORDER BY e.cursor DESC LIMIT 1) AS terminal
 FROM om_assistant_runs r LEFT JOIN ai_chat_messages m ON m.id=r.message_id
 LEFT JOIN om_model_usage u ON u.run_id=r.run_id AND u.owner_id=r.owner_id AND u.workspace_id=r.workspace_id
 WHERE r.owner_id=${required.ownerId} AND r.workspace_id=${required.workspaceId}
 AND r.conversation_id=(SELECT conversation_id FROM om_assistant_runs WHERE run_id=${required.runId} AND owner_id=${required.ownerId} AND workspace_id=${required.workspaceId})
 AND (m.position <= (SELECT position FROM ai_chat_messages WHERE run_id=${required.runId} AND role='assistant')
   OR (m.id IS NULL AND r.run_id=${required.runId}))
 GROUP BY r.run_id,m.position ORDER BY m.position`),
 };
}
