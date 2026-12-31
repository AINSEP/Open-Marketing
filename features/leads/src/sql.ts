import { z } from "zod";
import type { CallContext, CallOptions, Outcome, SqlSession, UnitOfWork } from "@open-marketing/contracts";
import type { LeadsRepoPort } from "./ports.js";
import { appendSchema, changeTagSchema, undoTagSchema, leadTagsSchema, checkAppend, checkCapture, checkRename, cohortSchema, failure, getSchema, historySchema, leadCohortCountsSchema, leadSchema, leadStageEventSchema, listSchema, parseInput, purgeSchema, renameSchema, repoCaptureSchema } from "./schemas.js";
import type { Lead, LeadCohortCounts, LeadStageEvent } from "./schemas.js";

import { changeTag, undoTag } from "./sql-tags.js";

const leadColumns = "lead_id,subject_id,source_kind,source_ref,occurred_at,created_at,attribution,stage,revision,last_event_id,erased,manual_profile";
const eventColumns = "event_id,lead_id,revision,payload";
const storedJsonSchema = z.string().max(8192);

/** Transactional adapter; a borrowed SqlSession joins the caller's acceptance/erasure transaction.
 * Driver faults are redacted after rollback. Indexed writes and reads return <=101 rows per page.
 * The injected database owns lifecycle telemetry; no new observer plumbing.
 * @example createSqlLeadsRepo({ unitOfWork: session }) */
export function createSqlLeadsRepo(required: { unitOfWork: UnitOfWork }): LeadsRepoPort {
  /** Snapshot before yielding; cancellation inside the transaction returns a failed Outcome.
   * O(b + q) bounded parse plus query work; root failures roll back both tables. */
  async function run<I extends { context: CallContext }, T>(input: { schema: z.ZodType<I>; value: I; work: (required: { session: SqlSession; input: I }) => Promise<Outcome<T>> }, options?: CallOptions): Promise<Outcome<T>> {
    const parsed = parseInput({ schema: input.schema, input: input.value }, options);
    if (!parsed.ok) return parsed;
    try {
      return await required.unitOfWork.transaction({ work: async ({ session }) => {
        if (options?.signal?.aborted) return failure({ code: "cancelled" });
        const result = await input.work({ session, input: parsed.value });
        return options?.signal?.aborted ? failure({ code: "cancelled" }) : result;
      } });
    } catch (error) {
      return failure({ code: isConstraint({ error }) ? "conflict" : "unavailable" });
    }
  }
  return {
    capture: (input, options) => run({ schema: repoCaptureSchema, value: input, work: capture }, options),
    appendStage: (input, options) => run({ schema: appendSchema, value: input, work: appendStage }, options),
    get: (input, options) => run({ schema: getSchema, value: input, work: async ({ session, input: value }) => ({ ok: true, value: await loadLead({ session, context: value.context, where: "lead_id=$3", values: [value.leadId] }) }) }, options),
    list: (input, options) => run({ schema: listSchema, value: input, work: listLeads }, options),
    changeTag: (input, options) => run({ schema: changeTagSchema, value: input, work: changeTag }, options),
    undoTag: (input, options) => run({ schema: undoTagSchema, value: input, work: undoTag }, options),
    history: (input, options) => run({ schema: historySchema, value: input, work: async ({ session, input: value }) => {
      const result = await session.query({ text: `SELECT ${eventColumns} FROM lead_stage_event WHERE owner_id=$1 AND workspace_id=$2 AND lead_id=$3 AND revision>$4 ORDER BY revision LIMIT $5`, values: [...scope(value), value.leadId, Number(value.page.cursor ?? 0), value.page.limit + 1] });
      const rows = result.rows.map(row => decodeEvent({ context: value.context, row }));
      return { ok: true, value: { items: rows.slice(0, value.page.limit), cursor: rows.length > value.page.limit ? String(rows[value.page.limit - 1].revision) : null } };
    } }, options),
    rename: (input, options) => run({ schema: renameSchema, value: input, work: renameLead }, options),
    purgeLead: (input, options) => run({ schema: getSchema, value: input, work: async ({ session, input: value }) => {
      const erased = await eraseLeads({ session, context: value.context, column: "lead_id", value: value.leadId });
      return erased ? { ok: true, value: undefined } : failure({ code: "unavailable" });
    } }, options),
    purgeSubject: (input, options) => run({ schema: purgeSchema, value: input, work: async ({ session, input: value }) => {
      await eraseLeads({ session, context: value.context, column: "subject_id", value: value.subjectId });
      return { ok: true, value: undefined };
    } }, options),
    readCohort: (input, options) => run({ schema: cohortSchema, value: input, work: readCohort }, options),
  };
}

const membership = "t.owner_id=lead.owner_id AND t.workspace_id=lead.workspace_id AND t.lead_id=lead.lead_id AND t.present=1 AND lead.erased=0";
const tagsColumn = `(SELECT json_group_array(tag) FROM
  (SELECT t.tag FROM lead_tag_membership t WHERE ${membership} ORDER BY t.tag)) AS tags`;
const campaignFilter = `lead.erased=0 AND lead.stage<>'spam' AND json_extract(attribution,'$.campaign.pluginId')=$8
  AND json_extract(attribution,'$.campaign.accountId')=$9 AND json_extract(attribution,'$.campaign.vendorCampaignId')=$10`;

async function listLeads({ session, input }: { session: SqlSession; input: z.infer<typeof listSchema> }) {
  const { context, query } = input;
  const { stage, page, tag, leadId, campaign, createdAt, source, subjectId } = query;
  const result = await session.query({ text: `SELECT ${leadColumns},${tagsColumn} FROM lead
    WHERE owner_id=$1 AND workspace_id=$2 AND erased=0 AND lead_id>$3 AND ($4 IS NULL OR stage=$4)
    AND ($5 IS NULL OR EXISTS(SELECT 1 FROM lead_tag_membership t WHERE ${membership} AND t.tag=$5))
    AND ($6 IS NULL OR lead_id=$6) AND ($7 IS NULL OR json_extract(manual_profile,'$.source')=$7)
    AND ($8 IS NULL OR (${campaignFilter})) AND ($11 IS NULL OR (created_at >= $11 AND created_at < $12))
    AND ($14 IS NULL OR subject_id=$14) AND ($15 IS NULL OR instr(lower(coalesce(json_extract(manual_profile,'$.name'),'') || ' ' || coalesce(json_extract(manual_profile,'$.source'),'')), lower($15))>0)
    AND ($16 IS NULL OR json_extract(attribution,'$.adId')=$16)
    ORDER BY lead_id LIMIT $13`,
    values: [...scope(input), page.cursor ?? "", stage ?? null, tag ?? null, leadId ?? null, source ?? null,
      campaign?.pluginId ?? null, campaign?.accountId ?? null, campaign?.vendorCampaignId ?? null, createdAt?.start ?? null, createdAt?.end ?? null, page.limit + 1, subjectId ?? null, query.query ?? null, query.adId ?? null] });
  const rows = result.rows.map(row => decodeLead({ context, row }));
  return { ok: true as const, value: { items: rows.slice(0, page.limit), cursor: rows.length > page.limit ? rows[page.limit - 1].leadId : null } };
}

// A hand-entered lead is the owner's own note, not evidence an enquiry arrived, so it is in no verified count.
const cohortWindow = "owner_id=$1 AND workspace_id=$2 AND created_at>=$3 AND created_at<$4 AND stage<>'spam' AND source_kind<>'manual'";
/** Two aggregate reads in one transaction snapshot; only <=5,001 group rows cross the boundary.
 * Overflow fails without truncation; malformed counts throw into run's redacted unavailable path.
 * No created_at index: the scan stays inside SQL. */
async function readCohort(required: { session: SqlSession; input: z.infer<typeof cohortSchema> }): Promise<Outcome<LeadCohortCounts>> {
  const { session, input } = required;
  const values = [...scope(input), input.createdAt.start, input.createdAt.end];
  const grouped = await session.query({ text: `SELECT json_extract(attribution,'$.campaign.vendorCampaignId') AS campaign, COUNT(*) AS count FROM lead WHERE ${cohortWindow} AND json_extract(attribution,'$.campaign.pluginId')=$5 AND json_extract(attribution,'$.campaign.accountId')=$6
    AND ($7 IS NULL OR json_extract(attribution,'$.adId')=$7) GROUP BY campaign ORDER BY campaign LIMIT 5001`, values: [...values, input.pluginId, input.accountId, input.adId ?? null] });
  if (grouped.rows.length > 5000) return failure({ code: "limit_exceeded" });
  const unattributed = await session.query({ text: `SELECT COUNT(*) AS count FROM lead WHERE ${cohortWindow} AND json_extract(attribution,'$.campaign') IS NULL`, values });
  return { ok: true, value: leadCohortCountsSchema.parse({ counts: grouped.rows.map(row => ({ vendorCampaignId: row.campaign, count: Number(row.count) })), unattributed: Number(unattributed.rows[0]?.count) }) };
}

/** Scoped source receipt lookup precedes insertion; original attribution wins on replay.
 * O(1) indexed reads/writes; both projection and initial event share one transaction. */
async function capture(required: { session: SqlSession; input: z.infer<typeof repoCaptureSchema> }): Promise<Outcome<Lead>> {
  const { session, input } = required;
  const existing = await loadLead({ session, context: input.context, where: "source_kind=$3 AND source_ref=$4", values: [input.lead.source.kind, input.lead.source.ref] });
  const checked = checkCapture({ input, existing });
  if (!checked.ok || existing) return checked;
  const lead = checked.value;
  await session.query({ text: `INSERT INTO lead(owner_id,workspace_id,${leadColumns}) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`, values: [...scope(input), lead.leadId, lead.subjectId, lead.source.kind, lead.source.ref, lead.occurredAt, lead.createdAt, JSON.stringify(lead.attribution), lead.stage, lead.revision, lead.lastEventId, 0, lead.manual ? JSON.stringify(lead.manual) : null] });
  await insertEvent({ session, context: input.context, event: input.event });
  return checked;
}
/** CAS projection update plus immutable event insert; stale writes cannot append evidence.
 * O(1) indexed reads/writes; a failed insert rolls the projection back. */
async function appendStage(required: { session: SqlSession; input: z.infer<typeof appendSchema> }): Promise<Outcome<Lead>> {
  const { session, input } = required;
  const current = await loadLead({ session, context: input.context, where: "lead_id=$3", values: [input.leadId] });
  const found = await session.query({ text: `SELECT ${eventColumns} FROM lead_stage_event WHERE owner_id=$1 AND workspace_id=$2 AND event_id=$3`, values: [...scope(input), input.event.eventId] });
  const previous = found.rows.length ? decodeEvent({ context: input.context, row: found.rows[0] }) : null;
  const checked = checkAppend({ input, current, previous });
  if (!checked.ok || previous) return checked;
  const lead = checked.value;
  const updated = await session.query({ text: "UPDATE lead SET stage=$4,revision=$5,last_event_id=$6 WHERE owner_id=$1 AND workspace_id=$2 AND lead_id=$3 AND revision=$7 AND erased=0", values: [...scope(input), input.leadId, lead.stage, lead.revision, lead.lastEventId, input.expectedRevision] });
  if (updated.rowCount !== 1) return failure({ code: "conflict" });
  await insertEvent({ session, context: input.context, event: input.event });
  return checked;
}
/** The one irreversible lead write. The column is a private constant; returns the rows matched. */
async function eraseLeads(required: { session: SqlSession; context: CallContext; column: "lead_id" | "subject_id"; value: string }): Promise<number> {
  const result = await required.session.query({ text: `UPDATE lead SET subject_id=NULL,erased=1,manual_profile=NULL,attribution=json_remove(attribution,'$.adId') WHERE owner_id=$1 AND workspace_id=$2 AND ${required.column}=$3`, values: [...scope(required), required.value] });
  return result.rowCount ?? 0;
}
async function renameLead(required: { session: SqlSession; input: z.infer<typeof renameSchema> }): Promise<Outcome<Lead>> {
  const { session, input } = required;
  const current = await loadLead({ session, context: input.context, where: "lead_id=$3", values: [input.leadId] });
  const checked = checkRename({ current, name: input.name });
  if (!checked.ok) return checked;
  await session.query({ text: "UPDATE lead SET manual_profile=$4 WHERE owner_id=$1 AND workspace_id=$2 AND lead_id=$3", values: [...scope(input), input.leadId, JSON.stringify(checked.value.manual)] });
  return checked;
}
/** SQL identifiers/predicates are private constants; all caller data is parameterized. */
async function loadLead(required: { session: SqlSession; context: CallContext; where: string; values: unknown[] }): Promise<Lead | null> {
  const result = await required.session.query({ text: `SELECT ${leadColumns},${tagsColumn} FROM lead WHERE owner_id=$1 AND workspace_id=$2 AND ${required.where} LIMIT 1`, values: [...scope(required), ...required.values] });
  return result.rows.length ? decodeLead({ context: required.context, row: result.rows[0] }) : null;
}
/** Parse stored scalars and attribution before exposing a projection; faults are caught by run. */
function decodeLead(required: { context: CallContext; row: Record<string, unknown> }): Lead {
  const row = required.row;
  const erased = z.union([z.literal(0), z.literal(1)]).parse(row.erased);
  const tags = JSON.parse(storedJsonSchema.parse(row.tags));
  return leadSchema.parse({ ...(Array.isArray(tags) && tags.length === 0 ? {} : { tags: leadTagsSchema.parse(tags) }), scope: required.context.scope, leadId: row.lead_id, subjectId: row.subject_id, source: { kind: row.source_kind, ref: row.source_ref }, occurredAt: row.occurred_at, createdAt: row.created_at, attribution: JSON.parse(storedJsonSchema.parse(row.attribution)), stage: row.stage, revision: row.revision, lastEventId: row.last_event_id, erased: erased === 1, ...(row.manual_profile === null ? {} : { manual: JSON.parse(storedJsonSchema.parse(row.manual_profile)) }) });
}
/** Validate event JSON and its indexed identity together; drift fails the storage boundary. */
function decodeEvent(required: { context: CallContext; row: Record<string, unknown> }): LeadStageEvent {
  const event = leadStageEventSchema.parse(JSON.parse(storedJsonSchema.parse(required.row.payload)));
  z.literal(required.row.event_id as string).parse(event.eventId);
  z.literal(required.row.lead_id as string).parse(event.leadId);
  z.literal(required.row.revision as number).parse(event.revision);
  scopeSchemaForRead.parse({ stored: event.scope, expected: required.context.scope });
  return event;
}
const scopeSchemaForRead = z.strictObject({ stored: leadSchema.shape.scope, expected: leadSchema.shape.scope }).refine(value => value.stored.ownerId === value.expected.ownerId && value.stored.workspaceId === value.expected.workspaceId);
/** Append ID-only evidence. Unique scope/event and scope/lead/revision enforce ledger identity. */
async function insertEvent(required: { session: SqlSession; context: CallContext; event: LeadStageEvent }): Promise<void> {
  const event = required.event;
  await required.session.query({ text: "INSERT INTO lead_stage_event(owner_id,workspace_id,event_id,lead_id,revision,payload) VALUES($1,$2,$3,$4,$5,$6)", values: [...scope(required), event.eventId, event.leadId, event.revision, JSON.stringify(event)] });
}
function scope(required: { context: CallContext }): unknown[] { return [required.context.scope.ownerId, required.context.scope.workspaceId]; }
/** Only definitive constraint faults become conflicts; cleanup uncertainty stays unavailable. */
function isConstraint({ error }: { error: unknown }): boolean {
  for (const code of ["transaction_failed", "query_failed"]) {
    if (error instanceof Error && "code" in error && error.code === code) error = error.cause;
  }
  return typeof error === "object" && error !== null && "code" in error && (String(error.code).startsWith("SQLITE_CONSTRAINT") || error.code === "23505");
}

/** Scoped, indexed import dedupe across the canonical contact root and retained lineage. */
export async function hasLeadForSubjects(input: { session: SqlSession; context: CallContext; subjectIds: readonly string[] }) {
  if (!input.subjectIds.length) return false;
  const result = await input.session.query({ text: "SELECT 1 FROM lead WHERE owner_id=$1 AND workspace_id=$2 AND erased=0 AND subject_id IN (SELECT value FROM json_each($3)) LIMIT 1",
    values: [...scope(input), JSON.stringify(input.subjectIds)] });
  return result.rows.length === 1;
}
