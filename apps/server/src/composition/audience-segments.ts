/** Audience segments: named, saved lead filters the owner or the assistant creates
 * (for example "Won in the last 30 days" or tags "LA" + "25-34"). Members are evaluated on read from
 * the leads feature; a segment stores rules, never people. Sending a segment to an ad platform goes
 * through contacts (consent-checked destination hashes) and a caller-owned upload port. */
import { z } from 'zod';
import { idSchema, type CallContext, type CallOptions, type ClockPort, type Outcome, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import { leadStageSchema, leadTagSchema, type Lead, type LeadsService } from '@open-marketing/leads';
import type { ContactService } from '@open-marketing/contacts';
import type { createSubjectLane } from './subject-lane.js';
import { localFailure } from './local-auth.js';

export const segmentRulesSchema = z.strictObject({
    stage: leadStageSchema.optional().describe('Only leads at this stage.'), tags: z.array(leadTagSchema).min(1).max(5).optional().describe('Tags a lead must all have to match.'),
    source: z.string().trim().min(1).max(200).optional().describe('Exact manual source to filter on.'), query: z.string().trim().min(1).max(100).optional().describe('Text to match against lead name or source.'),
    createdWithinDays: z.number().int().min(1).max(365).optional().describe('Only include leads created within this rolling number of days.'),
}).refine(rules => Object.keys(rules).length > 0, 'A segment needs at least one rule');
const segmentKey = z.strictObject({ segmentId: idSchema.describe('ID of a segment returned by the segments list.'), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision of the selected segment.') });
const saveInput = z.strictObject({ name: z.string().trim().min(1).max(120).regex(/^[^\r\n]+$/).describe('Name shown in the segments list.'), rules: segmentRulesSchema.describe('Lead filters to evaluate as this segment.'), edit: segmentKey.optional().describe('Existing segment and revision to change. Omit to create.') });
const membersInput = z.strictObject({ segmentId: idSchema.describe('Saved segment to evaluate.'), limit: z.number().int().min(1).max(500).optional().describe('Maximum matching lead records, defaulting to 100.') });
const sendInput = z.strictObject({ segmentId: idSchema.describe('Saved segment whose eligible contacts will be sent.'), pluginId: idSchema.describe('Installed ad platform plugin ID.'), connectionId: idSchema.describe('Saved connection for the destination.'), accountId: idSchema.describe('Ad account owning the destination audience.'), audienceId: idSchema.describe('Existing custom audience ID in that ad account.') });
const stored = z.strictObject({ name: saveInput.shape.name, rules: segmentRulesSchema });
const row = z.strictObject({ segmentId: idSchema, revision: segmentKey.shape.revision, payload: z.string().max(8000) });

export type SegmentRules = z.infer<typeof segmentRulesSchema>;
export type Segment = z.infer<typeof stored> & { segmentId: string; revision: number };
export type SegmentMember = { leadId: string; subjectId: string; name: string | null; stage: Lead['stage']; tags: string[] };
/** One hashed member upload to one ad-platform audience. Implemented by the ad agent-plugin host. */
export interface AudienceUploadPort {
    addMember(required: { context: CallContext; pluginId: string; operationId?: string; connection: { connectionId: string; accountId: string }; input: { audienceId: string; emailSha256: string } },
        optional?: CallOptions): Promise<Outcome<{ status: 'accepted' | 'unknown' }>>;
}
export type AudienceDeps = { unit: UnitOfWork; clock: ClockPort; leads: Pick<LeadsService, 'list'>; contacts?: Pick<ContactService, 'identifiersFor'>; upload?: AudienceUploadPort; subjectLane?: ReturnType<typeof createSubjectLane> };
type Scope = { context: CallContext };
type Query = Scope & { session: SqlSession };

const columns = 'segment_id AS segmentId, revision, payload';
const scopeValues = ({ context }: Scope) => [context.scope.ownerId, context.scope.workspaceId];
const stale = () => localFailure<never>({ code: 'conflict', message: 'This segment changed. List segments again and use its current revision.' });
const missing = () => localFailure<never>({ code: 'unavailable', message: 'No audience segment with that ID in this workspace.' });

function readRow({ value }: { value: unknown }): Segment {
    const { payload, ...identity } = row.parse(value);
    return { ...identity, ...stored.parse(JSON.parse(payload)) };
}

async function current(input: Query & { segmentId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_audience_segment WHERE owner_id=$1 AND workspace_id=$2 AND segment_id=$3',
        values: [...scopeValues(input), input.segmentId] });
    return result.rows[0] ? readRow({ value: result.rows[0] }) : null;
}

async function save(input: Query & { value: z.infer<typeof saveInput>; operationId?: string }): Promise<Outcome<Segment>> {
    const { edit, ...data } = input.value;
    if (edit) {
        const result = await input.session.query({ text: 'UPDATE server_audience_segment SET revision=$4, payload=$5 WHERE owner_id=$1 AND workspace_id=$2 AND segment_id=$3 AND revision=$6 RETURNING revision',
            values: [...scopeValues(input), edit.segmentId, edit.revision + 1, JSON.stringify(data), edit.revision] });
        return result.rows.length ? { ok: true as const, value: { ...data, segmentId: edit.segmentId, revision: edit.revision + 1 } } : stale();
    }
    if (!input.operationId) return localFailure({ code: 'invalid_input', message: 'A stable segment operation ID is required.' });
    const result = await input.session.query({ text: 'INSERT INTO server_audience_segment(owner_id,workspace_id,segment_id,revision,payload) VALUES ($1,$2,$3,1,$4) ON CONFLICT DO NOTHING RETURNING revision',
        values: [...scopeValues(input), input.operationId, JSON.stringify(data)] });
    return result.rows.length ? { ok: true as const, value: { ...data, segmentId: input.operationId, revision: 1 } } : stale();
}

async function list(input: Query & { cursor?: string; limit?: number }) {
    const limit = input.limit ?? 50;
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_audience_segment WHERE owner_id=$1 AND workspace_id=$2 AND segment_id>$3 ORDER BY segment_id LIMIT $4',
        values: [...scopeValues(input), input.cursor ?? '', limit + 1] });
    const items = result.rows.slice(0, limit).map(value => readRow({ value }));
    return { ok: true as const, value: { items, cursor: result.rows.length > limit ? items.at(-1)!.segmentId : null } };
}

async function remove(input: Query & { value: z.infer<typeof segmentKey> }) {
    const result = await input.session.query({ text: 'DELETE FROM server_audience_segment WHERE owner_id=$1 AND workspace_id=$2 AND segment_id=$3 AND revision=$4 RETURNING segment_id',
        values: [...scopeValues(input), input.value.segmentId, input.value.revision] });
    return result.rows.length ? { ok: true as const, value: { segmentId: input.value.segmentId, deleted: true } } : stale();
}

/** The leads list query for a segment; extra tags beyond the first are matched after the read. */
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

type SendOutcome = 'accepted' | 'unknown' | 'not_permitted' | 'no_email' | 'failed';
/** One subject: consent-checked destination hash from contacts, then one upload. Never throws. */
async function sendOne(input: Scope & { deps: AudienceDeps; value: z.infer<typeof sendInput>; subjectId: string; operationId?: string; signal?: AbortSignal }): Promise<SendOutcome> {
    const { deps, value } = input;
    const hashed = await deps.contacts!.identifiersFor({ context: input.context, subjectId: input.subjectId, destination: value.pluginId, purpose: 'custom_audience' }, { signal: input.signal });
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
        members: (input: Scope & { value: z.infer<typeof membersInput> }, optional?: CallOptions) => members({ ...input, deps, signal: optional?.signal }),
        send: (input: Scope & { value: z.infer<typeof sendInput>; operationId?: string }, optional?: CallOptions) => send({ ...input, deps, signal: optional?.signal }),
        remove: (input: Scope & { value: z.infer<typeof segmentKey> }) => deps.unit.transaction({ work: ({ session }) => remove({ ...input, session }) }),
    };
}
export type Audience = ReturnType<typeof bindAudience>;
export const audienceSchemas = { saveInput, membersInput, sendInput, segmentKey };
