import { z } from "zod";
import { campaignKeySchema, encodeCampaignKey, epochSchema, parseCampaignKey } from "@open-marketing/contracts";
import type { CallContext, CallOptions, ClockPort, IdPort, Outcome } from "@open-marketing/contracts";
import type { CollectionAuthorityPort, ObservedCampaignPort, VisitTokenPort, WebEventRepoPort } from "./ports.js";
import type { AttributionTouch, DestinationReadiness, WebEventService } from "./types.js";
import { bindVisit, boundary, destinationIdentity, failure, mapTouch, touchSchema, validateContext, validateEvent, validateRead, validateSummary, validateSubject, validateVisit } from "./rules.js";

/** Collect one first-party landing, authenticate visit binding and expose scoped attribution.
 * Factory is inert. Authority/token/storage failures are sanitized typed Outcomes.
 * @example createWebEventService({ repo, tokens, collectionAuthority, observedCampaigns, clock, ids })
 * @complexity Bounded envelope validation; at most one observation batch per grain.
 */
export function createWebEventService(required: { repo: WebEventRepoPort; tokens: VisitTokenPort; collectionAuthority: CollectionAuthorityPort; observedCampaigns: ObservedCampaignPort; clock: ClockPort; ids: IdPort }): WebEventService {
  return {
    async visitSummary(input, options) {
      const invalid = validateSummary({ ...input, options });
      if (invalid) return invalid;
      return boundary({ options, work: () => required.repo.visitSummary(structuredClone(input), options) });
    },
    async recordTouch(input, options) {
      return boundary({ options, work: async () => {
        const invalid = validateContext({ context: input.context, options });
        if (invalid) return invalid;
        const parsed = validateEvent(input);
        if (!parsed.ok) return parsed;
        const context = structuredClone(input.context);
        const authority = await required.collectionAuthority.assess({ context: structuredClone(context), event: structuredClone(parsed.value) }, options);
        if (!authority.ok) return authority;
        const decision = z.strictObject({ allowed: z.boolean() }).safeParse(authority.value);
        if (!decision.success || !decision.data.allowed) return failure({ code: "forbidden" });
        if (options?.signal?.aborted) return failure({ code: "cancelled" });
        const event = { ...parsed.value, receivedAt: required.clock.now({}), cursor: 0, traceId: context.traceId };
        const touch = mapTouch({ event, touchId: required.ids.next({}) });
        const saved = await required.repo.recordTouch({ context: structuredClone(context), event, touch }, options);
        if (!saved.ok) return saved;
        const stored = touchSchema.safeParse(saved.value);
        if (!stored.success || stored.data.eventId !== event.eventId) return failure({ code: "unavailable" });
        const projected = await boundary({ options, work: () => attributedTouches({ context, touches: [stored.data], observedCampaigns: required.observedCampaigns }, options) });
        if (projected.ok) return { ok: true, value: projected.value[0] };
        // Service ingestion has already committed. Keep unverifiable credit out of its acknowledgement.
        return context.principal.kind === "service" ? { ok: true, value: projectTouch({ touch: stored.data, membership: new Set(), ads: new Set() }) } : projected;
      } });
    },
    async bindVisitor(input, options) {
      return boundary({ options, work: async () => {
        const invalid = validateSubject({ ...input, options });
        if (invalid) return invalid;
        if (!z.string().min(1).max(4096).safeParse(input.visitToken).success) return failure({ code: "invalid_input" });
        const context = structuredClone(input.context);
        const subjectId = input.subjectId;
        const verified = await required.tokens.verify({ context: structuredClone(context), visitToken: input.visitToken }, options);
        if (!verified.ok) return verified;
        const invalidVisit = validateVisit({ context, visit: verified.value, now: required.clock.now({}), options });
        if (invalidVisit) return invalidVisit;
        const bound = bindVisit({ visit: verified.value, subjectId, now: required.clock.now({}) });
        if (!bound.ok) return bound;
        return required.repo.bindVisitor({ context, visitId: bound.value.visitId, subjectId }, options);
      } });
    },
    async touchesFor(input, options) {
      const invalid = validateRead({ ...input, options });
      if (invalid) return invalid;
      return boundary({ options, work: async () => {
        const context = structuredClone(input.context);
        const saved = await required.repo.touchesFor({ ...input, context: structuredClone(context) }, options);
        if (!saved.ok) return saved;
        if (!Array.isArray(saved.value) || saved.value.length > input.limit) return failure({ code: "unavailable" });
        return attributedTouches({ context, touches: saved.value, observedCampaigns: required.observedCampaigns }, options);
      } });
    },
    async destinationReadiness(input, options) {
      const invalid = validateContext({ context: input.context, options });
      if (invalid) return invalid;
      const destination = destinationIdentity(input);
      if (!destination.ok) return destination;
      return boundary<DestinationReadiness>({ options, work: async () => {
        const heartbeat = await required.repo.lastHeartbeat({ context: structuredClone(input.context), destinationId: destination.value }, options);
        if (!heartbeat.ok) return heartbeat;
        const now = required.clock.now({});
        if (!epochSchema.nullable().safeParse(heartbeat.value).success || !epochSchema.safeParse(now).success) return failure({ code: "unavailable" });
        if (heartbeat.value === null) return { ok: true, value: { status: "missing", heartbeatAt: null } };
        if (heartbeat.value > now) return failure({ code: "unavailable" });
        return { ok: true, value: { status: now - heartbeat.value > 7 * 86400000 ? "stale" : "ready", heartbeatAt: heartbeat.value } };
      } });
    },
  };
}

/** Observation changes affect the returned projection, never stored claims or replay identity.
 * O(n) time/space, n<=100; one scoped batch per grain. Tainted adapter results must be a requested subset. */
async function attributedTouches(required: { context: CallContext; touches: readonly AttributionTouch[]; observedCampaigns: ObservedCampaignPort }, options?: CallOptions): Promise<Outcome<readonly AttributionTouch[]>> {
  if (options?.signal?.aborted) return failure({ code: "cancelled" });
  const parsed = z.array(touchSchema).max(100).safeParse(required.touches);
  if (!parsed.success) return failure({ code: "unavailable" });
  if (parsed.data.length === 0) return { ok: true, value: [] };
  const claims = [...new Set(parsed.data.map(touch => touch.campaignId))];
  const keys = claims.map(value => parseCampaignKey({ value })).flatMap(result => result.ok ? [result.value] : []);
  const result = keys.length === 0 ? { ok: true as const, value: [] }
    : await required.observedCampaigns.observed({ context: structuredClone(required.context), keys: structuredClone(keys) }, options);
  if (!result.ok) return failure({ code: "unavailable" });
  const observed = z.array(campaignKeySchema).max(100).safeParse(result.value);
  if (!observed.success) return failure({ code: "unavailable" });
  const accepted = observed.data.map(key => encodeCampaignKey({ key })).flatMap(value => value.ok ? [value.value] : []);
  const requested = new Set(claims);
  if (accepted.length !== observed.data.length || accepted.some(value => !requested.has(value))) return failure({ code: "unavailable" });
  if (options?.signal?.aborted) return failure({ code: "cancelled" });
  const membership = new Set(accepted);
  const ads = await observedAds({ ...required, touches: parsed.data }, options);
  if (options?.signal?.aborted) return failure({ code: "cancelled" });
  return { ok: true, value: parsed.data.map(touch => projectTouch({ touch, membership, ads })) };
}

/** A separate bounded lookup preserves campaign credit when ad observations are missing. */
async function observedAds(input: { context: CallContext; touches: readonly AttributionTouch[]; observedCampaigns: ObservedCampaignPort }, options?: CallOptions) {
  const keys = input.touches.flatMap(touch => {
    const campaign = parseCampaignKey({ value: touch.campaignId });
    const adId = touch.clickIdentifiers.om_ad;
    return campaign.ok && adId ? [{ ...campaign.value, adId }] : [];
  });
  const ads = new Set<string>();
  if (!keys.length) return ads;
  const read = await boundary({ options, work: () => input.observedCampaigns.observed({ context: structuredClone(input.context), keys }, options) });
  if (!read.ok) return ads;
  const observed = z.array(campaignKeySchema.extend({ adId: z.string().min(1).max(256) })).max(100).safeParse(read.value);
  if (!observed.success) return ads;
  for (const { adId, ...key } of observed.data) {
    const encoded = encodeCampaignKey({ key });
    if (encoded.ok) ads.add(JSON.stringify([encoded.value, adId]));
  }
  return ads;
}

function projectTouch({ touch, membership, ads }: { touch: AttributionTouch; membership: ReadonlySet<string>; ads: ReadonlySet<string> }): AttributionTouch {
  const { om_ad, ...clickIdentifiers } = touch.clickIdentifiers;
  const verified = om_ad && ads.has(JSON.stringify([touch.campaignId, om_ad]));
  const campaignId = verified ? touch.campaignId : attributedCampaign({ touch, membership });
  return { ...touch, campaignId, clickIdentifiers, ...(verified ? { adId: om_ad } : {}) };
}

/** Ordinary OM IDs were scope-verified by ingress; vendor keys still require observation. O(1). */
function attributedCampaign(required: { touch: AttributionTouch; membership: ReadonlySet<string> }): string | null {
  const { touch, membership } = required;
  if (touch.campaignId !== null && !touch.campaignId.startsWith("ck1:")) return touch.campaignId;
  return membership.has(touch.campaignId ?? "") ? touch.campaignId : null;
}
