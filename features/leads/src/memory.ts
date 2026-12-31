import type { CallContext, Outcome, Page } from "@open-marketing/contracts";
import type { LeadsRepoPort } from "./ports.js";
import { appendSchema, changeTagSchema, undoTagSchema, checkAppend, checkCapture, checkRename, cohortSchema, failure, getSchema, historySchema, listSchema, parseInput, purgeSchema, renameSchema, repoCaptureSchema } from "./schemas.js";
import type { Lead, LeadCohortCounts, LeadCohortInput, LeadStageEvent } from "./schemas.js";
import { planTagChange, planTagUndo, type TagEvent } from "./tag-rules.js";
import { matchesCampaign, matchesInbox } from "./lead-filters.js";

/** Instance-owned reference adapter; synchronous mutation is atomic before the promise yields.
 * Reads/capture/purge scan O(n) stored rows; inbox sorting O(n log n), responses <=100.
 * Outputs are detached. No runtime registry or service lifecycle.
 * @example const repo = createMemoryLeadsRepo({}); */
export function createMemoryLeadsRepo(_required: Record<string, never>): LeadsRepoPort {
  const leads = new Map<string, Lead>();
  const events = new Map<string, LeadStageEvent>();
  const tagChanges = new Map<string, TagEvent[]>();
  const memberships = new Map<string, Map<string, TagEvent>>();
  function target({ context, leadId, tag }: { context: CallContext; leadId: string; tag: string }) {
    const id = key({ context, id: leadId });
    const all = memberships.get(id);
    return { leadId, enabled: leads.get(id)?.erased === false, current: all?.get(tag),
      tagCount: all ? [...all.values()].filter(event => event.present).length : 0 };
  }
  function appendTags({ context, changeId, tag, plan }: { context: CallContext; changeId: string; tag: string; plan: Outcome<TagEvent[]> }) {
    if (!plan.ok) return plan;
    if (plan.value.length) tagChanges.set(key({ context, id: changeId }), plan.value);
    for (const event of plan.value) {
      const id = key({ context, id: event.leadId });
      const all = memberships.get(id) ?? new Map<string, TagEvent>();
      all.set(tag, event); memberships.set(id, all);
    }
    return { ok: true as const, value: { changeId, tag, changed: plan.value.length } };
  }
  function withTags({ context, lead }: { context: CallContext; lead: Lead }): Lead {
    const all = memberships.get(key({ context, id: lead.leadId }));
    if (!all || lead.erased) return lead;
    const tags = [...all.values()].filter(event => event.present).map(event => event.tag).sort();
    return tags.length ? { ...lead, tags } : lead;
  }
  function eraseLeads({ context, matches }: { context: CallContext; matches: (lead: Lead) => boolean }) {
    let count = 0;
    for (const [id, lead] of leads) {
      if (!sameScope({ context, value: lead }) || !matches(lead)) continue;
      const { manual: _manual, ...erased } = lead;
      const { adId: _adId, ...attribution } = lead.attribution;
      leads.set(id, { ...erased, attribution, subjectId: null, erased: true });
      count += 1;
    }
    return count;
  }
  return {
    async capture(input, options) {
      const parsed = parseInput({ schema: repoCaptureSchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, lead, event } = parsed.value;
      const existing = [...leads.values()].find(item => sameScope({ context, value: item }) && item.source.kind === lead.source.kind && item.source.ref === lead.source.ref) ?? null;
      const checked = checkCapture({ input: parsed.value, existing });
      if (!checked.ok) return checked;
      if (existing) return { ok: true, value: structuredClone(withTags({ context, lead: existing })) };
      if (leads.has(key({ context, id: lead.leadId })) || events.has(key({ context, id: event.eventId }))) return failure({ code: "conflict" });
      leads.set(key({ context, id: lead.leadId }), lead);
      events.set(key({ context, id: event.eventId }), event);
      return { ok: true, value: structuredClone(lead) };
    },
    async appendStage(input, options) {
      const parsed = parseInput({ schema: appendSchema, input }, options);
      if (!parsed.ok) return parsed;
      const value = parsed.value;
      const current = leads.get(key({ context: value.context, id: value.leadId })) ?? null;
      const previous = events.get(key({ context: value.context, id: value.event.eventId })) ?? null;
      const checked = checkAppend({ input: value, current, previous });
      if (!checked.ok) return checked;
      if (!previous) {
        leads.set(key({ context: value.context, id: value.leadId }), checked.value);
        events.set(key({ context: value.context, id: value.event.eventId }), value.event);
      }
      return { ok: true, value: structuredClone(withTags({ context: value.context, lead: checked.value })) };
    },
    async get(input, options) {
      const parsed = parseInput({ schema: getSchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, leadId } = parsed.value;
      const lead = leads.get(key({ context, id: leadId }));
      return { ok: true, value: lead ? structuredClone(withTags({ context, lead })) : null };
    },
    async list(input, options) {
      const parsed = parseInput({ schema: listSchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, query } = parsed.value;
      const rows = [...leads.values()].filter(lead => sameScope({ context, value: lead }))
        .map(lead => withTags({ context, lead })).filter(lead => !lead.erased && matchesInbox({ lead, query }) && matchesCampaign({ lead, campaign: query.campaign, adId: query.adId }));
      rows.sort((left, right) => left.leadId < right.leadId ? -1 : 1);
      return { ok: true, value: page({ rows, limit: query.page.limit, cursors: rows.map(lead => lead.leadId) }) };
    },
    async changeTag(input, options) {
      const parsed = parseInput({ schema: changeTagSchema, input }, options);
      if (!parsed.ok) return parsed;
      const value = parsed.value;
      if (tagChanges.has(key({ context: value.context, id: value.changeId }))) return failure({ code: "conflict" });
      const plan = planTagChange({ ...value, targets: value.leadIds.map(leadId => target({ ...value, leadId })) });
      return appendTags({ ...value, plan });
    },
    async undoTag(input, options) {
      const parsed = parseInput({ schema: undoTagSchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, changeId, undoes } = parsed.value;
      const original = tagChanges.get(key({ context, id: undoes })) ?? [];
      if (!original.length) return failure({ code: "unavailable" });
      if (tagChanges.has(key({ context, id: changeId }))) return failure({ code: "conflict" });
      const tag = original[0].tag;
      const targets = original.map(({ leadId }) => target({ context, leadId, tag }));
      return appendTags({ context, changeId, tag, plan: planTagUndo({ original, targets, changeId }) });
    },
    async history(input, options) {
      const parsed = parseInput({ schema: historySchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, leadId, page: query } = parsed.value;
      const rows = [...events.values()].filter(event => sameScope({ context, value: event }) && event.leadId === leadId && event.revision > Number(query.cursor ?? 0));
      rows.sort((left, right) => left.revision - right.revision);
      return { ok: true, value: page({ rows, limit: query.limit, cursors: rows.map(event => String(event.revision)) }) };
    },
    async rename(input, options) {
      const parsed = parseInput({ schema: renameSchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, leadId, name } = parsed.value;
      const checked = checkRename({ current: leads.get(key({ context, id: leadId })) ?? null, name });
      if (!checked.ok) return checked;
      leads.set(key({ context, id: leadId }), checked.value);
      return { ok: true, value: structuredClone(withTags({ context, lead: checked.value })) };
    },
    async purgeLead(input, options) {
      const parsed = parseInput({ schema: getSchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, leadId } = parsed.value;
      return eraseLeads({ context, matches: lead => lead.leadId === leadId }) ? { ok: true, value: undefined } : failure({ code: "unavailable" });
    },
    async purgeSubject(input, options) {
      const parsed = parseInput({ schema: purgeSchema, input }, options);
      if (!parsed.ok) return parsed;
      const { context, subjectId } = parsed.value;
      eraseLeads({ context, matches: lead => lead.subjectId === subjectId });
      return { ok: true, value: undefined };
    },
    async readCohort(input, options) {
      const parsed = parseInput({ schema: cohortSchema, input }, options);
      if (!parsed.ok) return parsed;
      return cohortCounts({ input: parsed.value, leads: [...leads.values()].filter(lead => sameScope({ context: parsed.value.context, value: lead })) });
    },
  };
}
/** Reference aggregation matching the SQL adapter: half-open creation time, spam and hand-entered leads excluded. O(n log n). */
function cohortCounts(required: { input: LeadCohortInput; leads: readonly Lead[] }): Outcome<LeadCohortCounts> {
  const { createdAt, pluginId, accountId } = required.input;
  const counts = new Map<string, number>();
  let unattributed = 0;
  for (const lead of required.leads) {
    if (lead.stage === "spam" || lead.source.kind === "manual" || lead.createdAt < createdAt.start || lead.createdAt >= createdAt.end) continue;
    const campaign = lead.attribution.campaign;
    if (campaign === null) unattributed += 1;
    else if (required.input.adId && required.input.adId !== lead.attribution.adId) continue;
    else if (campaign.pluginId === pluginId && campaign.accountId === accountId) counts.set(campaign.vendorCampaignId, (counts.get(campaign.vendorCampaignId) ?? 0) + 1);
  }
  if (counts.size > 5000) return failure({ code: "limit_exceeded" });
  const rows = [...counts].sort(([left], [right]) => left < right ? -1 : 1).map(([vendorCampaignId, count]) => ({ vendorCampaignId, count }));
  return { ok: true, value: { counts: rows, unattributed } };
}
/** Tuple encoding avoids ambiguous scope/ID concatenation. */
function key(required: { context: CallContext; id: string }): string { return JSON.stringify([required.context.scope.ownerId, required.context.scope.workspaceId, required.id]); }
function sameScope(required: { context: CallContext; value: { scope: CallContext["scope"] } }): boolean { return required.context.scope.ownerId === required.value.scope.ownerId && required.context.scope.workspaceId === required.value.scope.workspaceId; }
/** Copy a bounded page; only emit a cursor when another row exists. */
function page<T>(required: { rows: T[]; limit: number; cursors: string[] }): Page<T> { return { items: structuredClone(required.rows.slice(0, required.limit)), cursor: required.rows.length > required.limit ? required.cursors[required.limit - 1] : null }; }
