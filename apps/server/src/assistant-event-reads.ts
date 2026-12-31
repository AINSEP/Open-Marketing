import { z } from 'zod';
import { sql } from 'kysely';
import type { KyselyKernel } from '@jini-ai/db/kernel';
import { chatToolPreviewSchema, chatToolStepSchema, type ChatToolStep, type Scope } from '@open-marketing/contracts';

// Only numeric display fields survive. Never replay free text, arbitrary keys or export bodies.
const metricRow = chatToolPreviewSchema.shape.rows.unwrap().element;
const download = chatToolPreviewSchema.shape.files.unwrap().element;
const published = z.object({ name: z.string(), libraryId: z.string(), reference: z.string(), path: z.string() });

function filePreview({ item }: { item: unknown }) {
 const file = published.safeParse(item).data;
 if (!file) return download.safeParse(item).data;
 if (file.reference !== 'LIB:' + file.libraryId || file.path !== '/api/media/' + file.libraryId + '/content') return;
 return download.safeParse({ name: file.name, url: file.path }).data;
}

function numericRow({ item }: { item: unknown }) {
 const record = z.record(z.string(), z.unknown()).safeParse(item).data;
 if (!record) return [];
 const entries = metricRow.keyType.options.filter(key => Object.hasOwn(record, key) && metricRow.valueType.safeParse(record[key]).success)
  .map(key => [key, record[key]]);
 return entries.length ? [metricRow.parse(Object.fromEntries(entries))] : [];
}

function displayPreview({ cells, links }: { cells: string | null; links: string | null }) {
 const data: unknown = cells && JSON.parse(cells);
 const refs: unknown = links && JSON.parse(links);
 const files = (Array.isArray(refs) ? refs : [refs]).slice(0, 5).map(item => filePreview({ item })).filter(file => file !== undefined);
 const rows = Array.isArray(data) ? data.slice(0, 10).flatMap(item => numericRow({ item })) : [];
 if (!rows.length && !files.length) return undefined;
 return { ...(rows.length && { columns: [...new Set(rows.flatMap(row => Object.keys(row)))], rows, truncated: true }),
  ...(files.length && { files }) };
}

export type UsageScope = Scope & { runId: string };
export type ChatTurnHistory = {
 run_id: string; status: 'running' | 'completed' | 'cancelled' | 'interrupted'; expires_at: number; mode: 'sandbox' | 'model' | 'cli' | null;
};

/** Scoped event consumers get bounded pages or the evidence needed for their own decisions. */
export interface AssistantEventReads {
 chatTurn(required: UsageScope): Promise<ChatTurnHistory | undefined>;
 page(required: { runId: string; after: number }): Promise<readonly { data: string }[]>;
 lastSequence(required: { runId: string }): Promise<number>;
 byIdentity(required: { runId: string; sequence: number; eventId: string }): Promise<string | undefined>;
 latestCliEvent(required: Scope & { conversationId: string; messageId: string; runtimeId: string | undefined; model: string }): Promise<string | undefined>;
 toolSteps(required: Scope & { conversationId: string; runIds: readonly string[] }): Promise<Map<string, ChatToolStep[]>>;
 approvalCardRefs(required: Scope & { runIds: readonly string[] }): Promise<readonly { runId: string; cardId: string }[]>;
 chartOperations(required: Scope & { conversationId: string }): Promise<readonly unknown[]>;
 usageEvidence(required: UsageScope): Promise<readonly Record<string, unknown>[]>;
}

// JINI gap: replay has no bounded page, indexed identity lookup, or scoped terminal evidence joins.
export function bindAssistantEventReads(required: { kernel: Pick<KyselyKernel<unknown>, 'query'> }): AssistantEventReads {
 const { kernel } = required;
 return {
  async chatTurn({ runId, ownerId, workspaceId }) {
   const [turn] = await kernel.query(sql<ChatTurnHistory>`SELECT run_id,status,expires_at,mode FROM om_chat_turns
    WHERE run_id=${runId} AND owner_id=${ownerId} AND workspace_id=${workspaceId}`);
   return turn;
  },
  page: input => kernel.query(sql<{ data: string }>`SELECT data FROM om_chat_turn_events
   WHERE run_id=${input.runId} AND cursor>${input.after} ORDER BY cursor LIMIT 128`),
  async lastSequence(input) {
   const [last] = await kernel.query(sql<{ cursor: number }>`SELECT cursor FROM jini_event_log_entries
    WHERE run_id=${input.runId} ORDER BY cursor DESC LIMIT 1`);
   return last?.cursor ?? 0;
  },
  async byIdentity(input) {
   const [previous] = await kernel.query(sql<{ data: string }>`SELECT data FROM jini_event_log_entries
    WHERE run_id=${input.runId} AND (cursor=${input.sequence} OR dedupe_key=${input.eventId}) LIMIT 1`);
   if (previous) return previous.data;
   // An expired engine row may have been trimmed after its exact event reached saved chat history.
   const [copied] = await kernel.query(sql<{ data: string }>`SELECT e.data FROM om_chat_turn_events e
    JOIN om_chat_turns h ON h.run_id=e.run_id
    WHERE e.run_id=${input.runId} AND h.status IN ('completed','cancelled') AND json_valid(e.data)
    AND (e.cursor=${input.sequence} OR json_extract(e.data,'$.eventId')=${input.eventId}) LIMIT 1`);
   return copied?.data;
  },
  async latestCliEvent(required) {
   const [row] = await kernel.query(sql<{ data: string }>`SELECT e.data
   FROM ai_chat_messages m JOIN om_chat_turns r ON r.run_id = m.run_id AND r.message_id = m.id
   JOIN om_chat_turn_events e ON e.run_id = r.run_id
   WHERE m.id = ${required.messageId} AND m.run_status = 'succeeded' AND r.conversation_id = ${required.conversationId}
     AND r.owner_id = ${required.ownerId} AND r.workspace_id = ${required.workspaceId} AND r.status = 'completed'
     AND r.runtime_id = ${required.runtimeId}
     AND r.model = ${required.model}
   ORDER BY e.cursor DESC LIMIT 1`);
   return row?.data;
  },
  async toolSteps({ ownerId, workspaceId, conversationId, runIds }) {
   const steps = new Map<string, ChatToolStep[]>();
   if (!runIds.length) return steps;
   // Read display metadata only. History never needs to send tool inputs or outputs again.
   const rows = await kernel.query(sql<{ runId: string; kind: string; operationId: string; name: string; status: string; cells: string | null; links: string | null }>`
    WITH recent AS (
     SELECT e.run_id AS runId, e.event, e.data, e.cursor,
      ROW_NUMBER() OVER (PARTITION BY e.run_id ORDER BY e.cursor DESC) AS rank
     FROM om_chat_turn_events e JOIN om_chat_turns r ON r.run_id = e.run_id
     WHERE r.owner_id = ${ownerId} AND r.workspace_id = ${workspaceId} AND r.conversation_id = ${conversationId}
      AND e.run_id IN (${sql.join(runIds)}) AND e.event IN ('tool_requested', 'tool_result') AND json_valid(e.data)
      AND json_extract(e.data, '$.payload.type') = e.event
    )
    SELECT runId, CASE event WHEN 'tool_requested' THEN 'request' ELSE 'result' END AS kind,
     COALESCE(json_extract(data, '$.payload.call.operationId'), json_extract(data, '$.payload.operationId')) AS operationId,
     json_extract(data, '$.payload.call.name') AS name, json_extract(data, '$.payload.result.status') AS status,
     CASE WHEN json_type(data,'$.payload.result.output.rows')='array'
      AND length(json_extract(data,'$.payload.result.output.rows')) <= 32768
      THEN json_extract(data,'$.payload.result.output.rows')
      WHEN json_type(data,'$.payload.result.output')='array' AND length(data)<=32768
      THEN json_extract(data,'$.payload.result.output') END AS cells,
     CASE WHEN json_type(data,'$.payload.result.output.files')='array'
      AND length(json_extract(data,'$.payload.result.output.files')) <= 8192 THEN json_extract(data,'$.payload.result.output.files')
      WHEN json_type(data,'$.payload.result.output.libraryId')='text' AND length(data)<=8192
      THEN json_extract(data,'$.payload.result.output') END AS links
    FROM recent WHERE rank <= 100 ORDER BY runId, cursor`);
   for (const { runId, kind, operationId, name, status, cells, links } of rows) {
    const preview = status === 'completed' ? displayPreview({ cells, links }) : undefined;
    const step = chatToolStepSchema.safeParse(kind === 'request' ? { kind, operationId, name } : { kind, operationId, status, ...(preview && { preview }) }).data;
    if (!step) continue;
    const entries = steps.get(runId) ?? [];
    entries.push(step);
    steps.set(runId, entries);
   }
   return steps;
  },
  async approvalCardRefs({ runIds, ownerId, workspaceId }) {
   if (!runIds.length) return [];
   return kernel.query(sql<{ runId: string; cardId: string }>`SELECT e.run_id AS runId, json_extract(e.data,'$.payload.card.cardId') AS cardId
    FROM om_chat_turn_events e JOIN om_chat_turns r ON r.run_id=e.run_id
    WHERE r.owner_id=${ownerId} AND r.workspace_id=${workspaceId} AND e.run_id IN (${sql.join(runIds)})
    AND e.event='tool_requested' AND json_extract(e.data,'$.payload.type')='confirmation'
    GROUP BY e.run_id, cardId ORDER BY r.expires_at DESC, MAX(e.cursor) DESC LIMIT 50`);
  },
  async chartOperations({ ownerId, workspaceId, conversationId }) {
   const rows = await kernel.query(sql<{ call: string; result: string }>`SELECT
    json_extract(request.data, '$.payload.call') AS call, json_extract(receipt.data, '$.payload.result') AS result
    FROM om_chat_turns r JOIN ai_chat_messages m ON m.id = r.message_id
    JOIN om_chat_turn_events request ON request.run_id = r.run_id
    JOIN om_chat_turn_events receipt ON receipt.run_id = r.run_id AND receipt.cursor > request.cursor
     AND json_extract(receipt.data, '$.payload.operationId') = json_extract(request.data, '$.payload.call.operationId')
    WHERE r.owner_id = ${ownerId} AND r.workspace_id = ${workspaceId} AND r.conversation_id = ${conversationId}
      AND request.event = 'tool_requested' AND receipt.event = 'tool_result'
      AND json_extract(request.data, '$.payload.call.name') IN ('assistant_render_ui', 'assistant_chart_surface')
      AND json_extract(receipt.data, '$.payload.result.status') = 'completed'
      AND json_extract(receipt.data, '$.payload.result.output.status') = 'rendered'
    ORDER BY m.position DESC, receipt.cursor DESC LIMIT 500`);
   return rows.reverse().map(row => ({ call: JSON.parse(row.call) as unknown, result: JSON.parse(row.result) as unknown }));
  },
  usageEvidence: required => kernel.query(sql<Record<string, unknown>>`SELECT r.run_id, r.mode, r.input_tokens, r.output_tokens,
 COALESCE(r.duration_ms,m.ended_at-COALESCE(m.started_at,m.created_at)) AS duration,
 (SELECT e.data FROM om_chat_turn_events e WHERE e.run_id=r.run_id AND e.event IN ('ended','cancelled','error') ORDER BY e.cursor DESC LIMIT 1) AS terminal
 FROM om_chat_turns r LEFT JOIN ai_chat_messages m ON m.id=r.message_id
 WHERE r.run_id=${required.runId} AND r.owner_id=${required.ownerId} AND r.workspace_id=${required.workspaceId}`),
 };
}
