import { segmentKey, saveInput, current, save, list, remove, missing, type Segment, type SegmentRules } from './audience-segments-store.js';
export { segmentRulesSchema, type Segment, type SegmentRules } from './audience-segments-store.js';
/** Audience segments: named, saved lead filters the owner or the assistant creates
 * (for example "Won in the last 30 days" or tags "LA" + "25-34"). Members are evaluated on read from
 * the leads feature; a segment stores rules, never people. Sending a segment to an ad platform goes
 * through contacts (consent-checked destination hashes) and a caller-owned upload port. */
import { z } from 'zod';
import { idSchema, type CallContext, type CallOptions, type ClockPort, type Outcome, type UnitOfWork, type CampaignExclusionMembers, type SavedAudienceExclusion } from '@open-marketing/contracts';
import { type Lead, type LeadsService } from '@open-marketing/leads';
import type { ContactService } from '@open-marketing/contacts';
import type { createSubjectLane } from './subject-lane.js';
import { localFailure } from './local-auth.js';

const membersInput = z.strictObject({ segmentId: idSchema.describe('Saved segment to evaluate.'), limit: z.number().int().min(1).max(500).optional().describe('Maximum matching lead records, defaulting to 100.') });
const sendInput = z.strictObject({ segmentId: idSchema.describe('Saved segment whose eligible contacts will be sent.'), pluginId: idSchema.describe('Installed ad platform plugin ID.'), connectionId: idSchema.describe('Saved connection for the destination.'), accountId: idSchema.describe('Ad account owning the destination audience.'), audienceId: idSchema.describe('Existing custom audience ID in that ad account.') });
export type SegmentMember = { leadId: string; subjectId: string; name: string | null; stage: Lead['stage']; tags: string[] };
/** One hashed member upload to one ad-platform audience. Implemented by the ad agent-plugin host. */
export interface AudienceUploadPort {
    addMember(required: { context: CallContext; pluginId: string; operationId?: string; connection: { connectionId: string; accountId: string }; input: { audienceId: string; emailSha256: string } },
        optional?: CallOptions): Promise<Outcome<{ status: 'accepted' | 'unknown' }>>;
}
export type AudienceDeps = { unit: UnitOfWork; clock: ClockPort; leads: Pick<LeadsService, 'list'>; contacts?: Pick<ContactService, 'identifiersFor'>; upload?: AudienceUploadPort; subjectLane?: ReturnType<typeof createSubjectLane> };
type Scope = { context: CallContext };
export function segmentQuery(required: { rules: SegmentRules; now: number }) {
    const { rules, now } = required;
    return {
        ...(rules.stage ? { stage: rules.stage } : {}), ...(rules.tags ? { tag: rules.tags[0] } : {}),
        ...(rules.source ? { source: rules.source } : {}), ...(rules.query ? { query: rules.query } : {}),
        ...(rules.createdWithinDays ? { createdAt: { start: Math.max(0, now - rules.createdWithinDays * 86_400_000), end: now + 1 } } : {}),
    };
}

function member({ lead, rules }: { lead: Lead; rules: SegmentRules }): SegmentMember | null {
    if (lead.erased || !lead.subjectId || !(rules.tags ?? []).every(tag => lead.tags?.includes(tag))) return null;
    return { leadId: lead.leadId, subjectId: lead.subjectId, name: lead.manual?.name ?? null, stage: lead.stage, tags: lead.tags ?? [] };
}

/** Page through the leads feature; at most 1,000 members, with an explicit truncated flag. */
async function evaluate(input: Scope & { segment: Segment; deps: AudienceDeps; limit: number; signal?: AbortSignal }): Promise<Outcome<{ items: SegmentMember[]; truncated: boolean }>> {
    const query = segmentQuery({ rules: input.segment.rules, now: input.deps.clock.now({}) });
    const items: SegmentMember[] = [];
    let cursor: string | undefined;
    do {
        const page = await input.deps.leads.list({ context: input.context, query: { ...query, page: { limit: 100, ...(cursor ? { cursor } : {}) } } }, { signal: input.signal });
        if (!page.ok) return page;
        items.push(...page.value.items.flatMap(lead => member({ lead, rules: input.segment.rules }) ?? []));
        cursor = page.value.cursor ?? undefined;
    } while (cursor && items.length <= input.limit);
    return { ok: true, value: { items: items.slice(0, input.limit), truncated: items.length > input.limit || Boolean(cursor) } };
}

async function load(input: Scope & { deps: AudienceDeps; segmentId: string }) {
    return input.deps.unit.transaction({ work: ({ session }) => current({ ...input, session }) });
}

async function members(input: Scope & { deps: AudienceDeps; value: z.infer<typeof membersInput>; signal?: AbortSignal }) {
    const segment = await load({ ...input, segmentId: input.value.segmentId });
    if (!segment) return missing();
    const result = await evaluate({ ...input, segment, limit: input.value.limit ?? 100 });
    return result.ok ? { ok: true as const, value: { segment, ...result.value } } : result;
}

function sharingIdentifiers(input: Scope & { deps: AudienceDeps; subjectId: string; pluginId: string }, options?: CallOptions) {
    return input.deps.contacts!.identifiersFor({ context: input.context, subjectId: input.subjectId, destination: input.pluginId, purpose: 'custom_audience' }, options);
}

/** Reopen the reviewed rules, then check permission under the contact lane at each upload. */
async function sendCampaignExclusion(input: Scope & { deps: AudienceDeps; selection: SavedAudienceExclusion; pluginId: string;
    add: Parameters<CampaignExclusionMembers['send']>[0]['add'] }, options?: CallOptions): Promise<Outcome<void>> {
    const { deps, selection } = input;
    if (!deps.contacts || !deps.subjectLane) return localFailure({ message: 'Campaign audience sharing unavailable' });
    const reviewed = { segment: await load({ ...input, segmentId: selection.segmentId }), selection };
    if (!matchesAudienceSelection(reviewed)) return changedExclusion();
    const evaluated = await evaluate({ ...input, segment: reviewed.segment, limit: 500, signal: options?.signal });
    if (!evaluated.ok) return evaluated;
    if (evaluated.value.truncated) return localFailure({ code: 'limit_exceeded', message: 'Use a saved exclusion list with at most 500 matching leads' });
    return shareCampaignMembers({ ...input, lane: deps.subjectLane, items: evaluated.value.items }, options);
}

async function shareCampaignMembers(input: Parameters<typeof sendCampaignExclusion>[0] & { lane: NonNullable<AudienceDeps['subjectLane']>; items: SegmentMember[] },
    options?: CallOptions): Promise<Outcome<void>> {
    const uploaded = new Set<string>();
    for (const subjectId of new Set(input.items.map(item => item.subjectId))) {
        const result = await input.lane.run({ context: input.context, subjectIds: [subjectId],
            work: () => shareCampaignMember({ ...input, subjectId, uploaded }, options) }, options);
        if (!result.ok) return result;
    }
    return uploaded.size > 0 ? { ok: true, value: undefined } : localFailure({ code: 'invalid_input', message: 'The exclusion list has no consented email contacts for this destination' });
}

async function shareCampaignMember(input: Parameters<typeof sendCampaignExclusion>[0] & { subjectId: string; uploaded: Set<string> },
    options?: CallOptions): Promise<Outcome<void>> {
    const identifiers = await sharingIdentifiers(input, options);
    if (!identifiers.ok) return identifiers.error.code === 'forbidden' ? { ok: true, value: undefined } : identifiers;
    const emailSha256 = identifiers.value.identifiers.email;
    if (!emailSha256 || input.uploaded.has(emailSha256)) return { ok: true, value: undefined };
    const result = await input.add({ emailSha256 }, options);
    if (result.ok) input.uploaded.add(emailSha256);
    return result;
}

export function matchesAudienceSelection(input: { segment: Segment | null; selection: SavedAudienceExclusion }): input is { segment: Segment; selection: SavedAudienceExclusion } {
    const { segment, selection } = input;
    return segment !== null && segment.segmentId === selection.segmentId && segment.revision === selection.revision && segment.name === selection.name;
}
export function changedExclusion() {
    return localFailure<never>({ code: 'conflict', message: 'The saved exclusion audience changed or is unavailable. Choose it again before requesting approval.' });
}

type SendOutcome = 'accepted' | 'unknown' | 'not_permitted' | 'no_email' | 'failed';
/** One subject: consent-checked destination hash from contacts, then one upload. Never throws. */
async function sendOne(input: Scope & { deps: AudienceDeps; value: z.infer<typeof sendInput>; subjectId: string; operationId?: string; signal?: AbortSignal }): Promise<SendOutcome> {
    const { deps, value } = input;
    const hashed = await sharingIdentifiers({ ...input, pluginId: value.pluginId }, { signal: input.signal });
    if (!hashed.ok) return hashed.error.code === 'forbidden' ? 'not_permitted' : 'failed';
    const emailSha256 = hashed.value.identifiers.email;
    if (!emailSha256) return 'no_email';
    const sent = await deps.upload!.addMember({ context: input.context, pluginId: value.pluginId, operationId: input.operationId, connection: { connectionId: value.connectionId, accountId: value.accountId },
        input: { audienceId: value.audienceId, emailSha256 } }, { signal: input.signal });
    return sent.ok ? sent.value.status : 'failed';
}

async function sendUnderConsentLane(input: Parameters<typeof sendOne>[0]): Promise<SendOutcome> {
    const lane = input.deps.subjectLane;
    if (!lane) return sendOne(input);
    const outcome = await lane.run({ context: input.context, subjectIds: [input.subjectId],
        work: async () => ({ ok: true as const, value: await sendOne(input) }) }, { signal: input.signal });
    return outcome.ok ? outcome.value : 'failed';
}

/** Upload each distinct contact of a segment to an existing custom audience. Counts, never addresses, come back. */
async function send(input: Scope & { deps: AudienceDeps; value: z.infer<typeof sendInput>; operationId?: string; signal?: AbortSignal }) {
    if (!input.deps.contacts || !input.deps.upload) return localFailure({ code: 'unavailable', message: 'Sending audiences to an ad platform is not available in this workspace.' });
    const evaluated = await members({ ...input, value: { segmentId: input.value.segmentId, limit: 500 } });
    if (!evaluated.ok) return evaluated;
    const counts: Record<SendOutcome, number> = { accepted: 0, unknown: 0, not_permitted: 0, no_email: 0, failed: 0 };
    for (const subjectId of new Set(evaluated.value.items.map(item => item.subjectId))) {
        if (input.signal?.aborted) break;
        counts[await sendUnderConsentLane({ ...input, subjectId })]++;
    }
    return { ok: true as const, value: { segmentId: input.value.segmentId, audienceId: input.value.audienceId, pluginId: input.value.pluginId, ...counts, truncated: evaluated.value.truncated } };
}

/** Bind segment storage and evaluation.
 * @example const audience = bindAudience({ unit, clock, leads, contacts, upload });
 * @complexity One SQL statement per write; member reads page the leads feature (<=1,000 rows). */
export function bindAudience(deps: AudienceDeps) {
    return {
        save: (input: Scope & { value: z.infer<typeof saveInput>; operationId?: string }) => deps.unit.transaction({ work: ({ session }) => save({ ...input, session }) }),
        list: (input: Scope & { cursor?: string; limit?: number }) => deps.unit.transaction({ work: ({ session }) => list({ ...input, session }) }),
        get: async (input: Scope & { segmentId: string }) => (await load({ ...input, deps })) ?? null,
        async messageMembers(input: Scope & { segmentId?: string; tag?: string }, options?: CallOptions): Promise<Outcome<string[]>> {
            const segment = input.segmentId ? await load({ ...input, deps, segmentId: input.segmentId })
                : input.tag && { name: input.tag, segmentId: input.tag, revision: 1, rules: { tags: [input.tag] } };
            if (!segment) return missing();
            const matches = await evaluate({ ...input, deps, segment, limit: 500, signal: options?.signal });
            if (!matches.ok) return matches;
            if (matches.value.truncated) return localFailure({ code: 'limit_exceeded', message: 'Choose a narrower audience of up to 500 leads.' });
            return { ok: true, value: matches.value.items.map(({ subjectId }) => subjectId) };
        },
        members: (input: Scope & { value: z.infer<typeof membersInput> }, optional?: CallOptions) => members({ ...input, deps, signal: optional?.signal }),
        send: (input: Scope & { value: z.infer<typeof sendInput>; operationId?: string }, optional?: CallOptions) => send({ ...input, deps, signal: optional?.signal }),
        sendCampaignExclusion: (input: Scope & Omit<Parameters<typeof sendCampaignExclusion>[0], 'context' | 'deps'>, optional?: CallOptions) => sendCampaignExclusion({ ...input, deps }, optional),
        remove: (input: Scope & { value: z.infer<typeof segmentKey> }) => deps.unit.transaction({ work: ({ session }) => remove({ ...input, session }) }),
    };
}
export type Audience = ReturnType<typeof bindAudience>;
export const audienceSchemas = { saveInput, membersInput, sendInput, segmentKey };
