import { idSchema, epochSchema } from "@open-marketing/contracts";
import type { CallContext, CallOptions, Outcome, TimeWindow } from "@open-marketing/contracts";
import type { CanonicalSubjectPort } from "./ports.js";
import { z } from "zod";
import { visitChannelSchema, type VisitChannel, type VisitSummary, type WebEvent } from "./types.js";

export const visitScanLimit = 50_000;
export const canonicalBatchSize = 500;
const rowSchema = z.strictObject({
  subjectId: idSchema.nullable(), anonymousId: idSchema.nullable(),
  occurredAt: epochSchema, channel: z.string().nullable(),
});
type SummaryEvent = z.infer<typeof rowSchema>;

const mediumChannels = new Map<string, VisitChannel>([
  ["paid", "Paid"], ["cpc", "Paid search"], ["ppc", "Paid search"], ["paid_search", "Paid search"],
  ["organic", "Organic search"], ["organic_search", "Organic search"],
  ["social", "Social"], ["organic_social", "Social"], ["paid_social", "Paid social"],
  ["email", "Email"], ["newsletter", "Email"], ["referral", "Referral"],
  ["display", "Display"], ["affiliate", "Affiliate"],
]);

/** Persist a category derived from UTM tags. Visitor-controlled strings can contain personal data. */
export function taggedChannel({ properties }: { properties: WebEvent["properties"] }): VisitChannel | undefined {
  const [medium, source, campaign] = [properties.utm_medium, properties.utm_source, properties.utm_id].map(value =>
    typeof value === "string" ? value.trim().toLowerCase() : "");
  if (!medium && !source && !campaign) return undefined;
  return mediumChannels.get(medium) ?? (medium ? undefined : mediumChannels.get(source)) ?? "Other tagged";
}

/** Point each row at its surviving contact, so a merged person is counted once. Only subjects that
 * the summary can count (scanned and inside the window) are looked up, in batches. */
export async function canonicalVisits(required: {
  events: readonly unknown[]; context: CallContext; window: TimeWindow; subjects?: CanonicalSubjectPort;
}, optional?: CallOptions): Promise<Outcome<readonly unknown[]>> {
  const { events, context, window, subjects } = required;
  if (!subjects) return { ok: true, value: events };
  const roots = await resolveRoots({ ids: countedSubjects({ events, window }), context, subjects }, optional);
  if (!roots.ok) return roots;
  return { ok: true, value: events.map(raw => atRoot({ raw, roots: roots.value })) };
}

function countedSubjects({ events, window }: { events: readonly unknown[]; window: TimeWindow }): string[] {
  const ids = new Set<string>();
  for (const raw of events.slice(0, visitScanLimit)) {
    const row = rowSchema.safeParse(raw);
    if (row.success && row.data.subjectId && inWindow({ event: row.data, window })) ids.add(row.data.subjectId);
  }
  return [...ids];
}

async function resolveRoots(required: {
  ids: readonly string[]; context: CallContext; subjects: CanonicalSubjectPort;
}, optional?: CallOptions): Promise<Outcome<Map<string, string>>> {
  const { ids, context, subjects } = required;
  const roots = new Map<string, string>();
  for (let start = 0; start < ids.length; start += canonicalBatchSize) {
    const batch = await subjects.canonical({ context, subjectIds: ids.slice(start, start + canonicalBatchSize) }, optional);
    if (!batch.ok) return batch;
    for (const [id, root] of batch.value) roots.set(id, root);
  }
  return { ok: true, value: roots };
}

/** Unparsable rows pass through unchanged, so the summary still reports them. */
function atRoot({ raw, roots }: { raw: unknown; roots: ReadonlyMap<string, string> }): unknown {
  const row = rowSchema.safeParse(raw);
  if (!row.success || !row.data.subjectId) return raw;
  const root = roots.get(row.data.subjectId);
  return root ? { ...row.data, subjectId: root } : raw;
}

function inWindow({ event, window }: { event: SummaryEvent; window: TimeWindow }): boolean {
  return event.occurredAt >= window.start && event.occurredAt < window.end;
}

/** Read newest stored landings up to the scan limit and assign each person to their earliest
 * included landing. For equal occurrence times, the older stored landing wins. */
export function summarizeVisits({ events, window }: {
  events: readonly unknown[]; window: TimeWindow;
}): Outcome<VisitSummary> {
  const earliest = firstLandings({ events, window });
  if (!earliest.ok) return earliest;
  const counts = new Map<VisitChannel, number>();
  for (const { channel } of earliest.value.values()) {
    const key = channel === null ? "Not tagged" : visitChannelSchema.safeParse(channel).data ?? "Other tagged";
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  const rows = [...counts].map(([channel, visitors]) => ({ channel, visitors }));
  rows.sort((left, right) => right.visitors - left.visitors || left.channel.localeCompare(right.channel, "en"));
  return { ok: true, value: { partial: events.length > visitScanLimit, rows } };
}

function firstLandings({ events, window }: { events: readonly unknown[]; window: TimeWindow }): Outcome<Map<string, SummaryEvent>> {
  const earliest = new Map<string, SummaryEvent>();
  for (const raw of events.slice(0, visitScanLimit)) {
    const row = rowSchema.safeParse(raw);
    if (!row.success) return { ok: false, error: { code: "unavailable", message: "Stored visit summary row unavailable", retryable: true } };
    const event = row.data;
    if (inWindow({ event, window })) keepEarlierLanding({ earliest, event });
  }
  return { ok: true, value: earliest };
}

function keepEarlierLanding({ earliest, event }: { earliest: Map<string, SummaryEvent>; event: SummaryEvent }) {
  const person = event.subjectId ? "subject:" + event.subjectId : "anonymous:" + event.anonymousId;
  const previous = earliest.get(person);
  if (!previous || event.occurredAt <= previous.occurredAt) earliest.set(person, event);
}
