import { z } from "zod";
import type { CallContext, Outcome, SqlSession } from "@open-marketing/contracts";
import { changeTagSchema, failure, getSchema, leadTagSchema, undoTagSchema } from "./schemas.js";
import { planTagChange, planTagUndo, type TagEvent } from "./tag-rules.js";
import type { TagReceipt } from "./ports.js";

const sqlEvent = z.object({ lead_id: getSchema.shape.leadId, tag: leadTagSchema, present: z.union([z.literal(0), z.literal(1)]),
  revision: z.int().positive(), change_id: changeTagSchema.shape.changeId, undoes: undoTagSchema.shape.undoes.nullable() });

function decodeEvent({ row }: { row: unknown }): TagEvent {
  const event = sqlEvent.parse(row);
  return { leadId: event.lead_id, tag: event.tag, present: event.present === 1, revision: event.revision,
    changeId: event.change_id, undoes: event.undoes };
}
function scope({ context }: { context: CallContext }) { return [context.scope.ownerId, context.scope.workspaceId]; }

type SqlTagCall<I> = { session: SqlSession; input: I };
const scopeWhere = "owner_id=$1 AND workspace_id=$2";

/** The enclosing UnitOfWork owns the transaction. The unique event revision is the CAS. */
export async function changeTag({ session, input }: SqlTagCall<z.infer<typeof changeTagSchema>>): Promise<Outcome<TagReceipt>> {
  const previous = await findChange({ session, context: input.context, changeId: input.changeId });
  if (previous.length) return failure({ code: "conflict" });
  const targets = await findTargets({ session, context: input.context, tag: input.tag, leadIds: input.leadIds });
  const plan = planTagChange({ ...input, targets });
  if (!plan.ok) return plan;
  return append({ session, context: input.context, tag: input.tag, changeId: input.changeId, events: plan.value });
}
export async function undoTag({ session, input }: SqlTagCall<z.infer<typeof undoTagSchema>>): Promise<Outcome<TagReceipt>> {
  const previous = await findChange({ session, context: input.context, changeId: input.changeId });
  if (previous.length) return failure({ code: "conflict" });
  const original = await findChange({ session, context: input.context, changeId: input.undoes });
  if (!original.length) return failure({ code: "unavailable" });
  const tag = original[0].tag;
  const targets = await findTargets({ session, context: input.context, tag, leadIds: original.map(event => event.leadId) });
  const plan = planTagUndo({ original, targets, changeId: input.changeId });
  if (!plan.ok) return plan;
  return append({ session, context: input.context, tag, changeId: input.changeId, events: plan.value });
}
async function findChange(input: { session: SqlSession; context: CallContext; changeId: string }) {
  const result = await input.session.query({ text: `SELECT * FROM lead_tag_event WHERE ${scopeWhere} AND change_id=$3 LIMIT 101`,
    values: [...scope(input), input.changeId] });
  return z.array(sqlEvent).max(100).parse(result.rows).map(row => decodeEvent({ row }));
}
async function findTargets(input: { session: SqlSession; context: CallContext; tag: string; leadIds: string[] }) {
  const rows = await input.session.query({ text: `SELECT l.lead_id,l.erased,t.tag,t.revision,t.present,t.change_id,t.undoes,
    (SELECT COUNT(*) FROM lead_tag_membership c WHERE c.owner_id=l.owner_id AND c.workspace_id=l.workspace_id
    AND c.lead_id=l.lead_id AND c.present=1) AS tag_count
    FROM lead l LEFT JOIN lead_tag_membership t ON t.owner_id=l.owner_id AND t.workspace_id=l.workspace_id AND t.lead_id=l.lead_id AND t.tag=$3
    WHERE l.owner_id=$1 AND l.workspace_id=$2 AND l.lead_id IN (SELECT value FROM json_each($4))`,
    values: [...scope(input), input.tag, JSON.stringify(input.leadIds)] });
  const byId = new Map(rows.rows.map(row => [row.lead_id, row]));
  return input.leadIds.map(leadId => target({ leadId, row: byId.get(leadId) }));
}
function target({ leadId, row }: { leadId: string; row?: Record<string, unknown> }) {
  return { leadId, enabled: row?.erased === 0, current: row?.tag ? decodeEvent({ row }) : undefined, tagCount: Number(row?.tag_count ?? 0) };
}
async function append(input: { session: SqlSession; context: CallContext; tag: string; changeId: string; events: TagEvent[] }): Promise<Outcome<TagReceipt>> {
  for (const event of input.events) {
    await input.session.query({ text: "INSERT INTO lead_tag_event(owner_id,workspace_id,lead_id,tag,revision,present,change_id,undoes) VALUES($1,$2,$3,$4,$5,$6,$7,$8)",
      values: [...scope(input), event.leadId, event.tag, event.revision, Number(event.present), event.changeId, event.undoes] });
  }
  return { ok: true, value: { tag: input.tag, changeId: input.changeId, changed: input.events.length } };
}
