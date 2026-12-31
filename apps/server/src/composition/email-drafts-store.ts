import { toolPage } from './tool-page.js';
import { z } from 'zod';
import { localFailure } from './local-auth.js';
import { idSchema, type CallContext, type SqlSession } from '@open-marketing/contracts';
import { reviewTime } from './organic-schedule-types.js';


export const key = z.strictObject({ draftId: idSchema.describe('Draft ID from the drafts list or save result.'), revision: z.number().int().positive().max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision of this draft.') });
const content = z.strictObject({
    recipient: z.email().max(254).nullable().default(null).describe('Exact recipient address, or null while it is unknown.'), subject: z.string().trim().min(1).max(200).regex(/^[^\r\n]+$/).describe('Subject line of the email draft.'),
    body: z.string().min(1).max(4000).describe('Plain-text email content.'),
});
export const saveInput = content.extend({ edit: key.optional().describe('Existing draft to update. Omit to create a draft.') });
export const reviewInput = key.extend(reviewTime);
export const review = z.strictObject({ ...reviewTime, from: z.email().max(254), pluginId: idSchema, connectionId: idSchema,
    cost: z.strictObject({ currency: z.literal('USD'), minorUnits: z.literal(0) }) });
const payload = content.extend({ review: review.optional() });
const stored = key.extend({ payload: z.string().max(32_000) });
type Draft = z.infer<typeof key> & z.infer<typeof payload>;
type Scope = { context: CallContext };
type Query = Scope & { session: SqlSession };
const success = <T>(result: { value: T }) => ({ ok: true as const, ...result });
const columns = 'draft_id AS draftId, revision, payload';
const scopeValues = ({ context }: Scope) => [context.scope.ownerId, context.scope.workspaceId];

function readRow({ row }: { row: unknown }): Draft {
    const { payload: raw, ...identity } = stored.parse(row);
    return { ...identity, ...payload.parse(JSON.parse(raw)) };
}
function view({ draft, now }: { draft: Draft; now: number }) {
    const state = !draft.review ? 'draft' : draft.review.scheduledAt > now ? 'scheduled_for_review' : 'due_for_review';
    return { ...draft, state, delivery: 'not_supported' as const };
}
function stale() {
    return localFailure<never>({ code: 'conflict', message: 'This draft changed. Refresh and use its current revision.' });
}
async function current(input: Query & { draftId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_email_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3',
        values: [...scopeValues(input), input.draftId] });
    return result.rows[0] ? readRow({ row: result.rows[0] }) : null;
}

async function update(input: Query & { draft: Draft }) {
    const { draftId, revision, ...data } = input.draft;
    const result = await input.session.query({ text: 'UPDATE server_email_draft SET revision=$4, payload=$5 WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND revision=$6 RETURNING revision',
        values: [...scopeValues(input), draftId, revision, JSON.stringify(data), revision - 1] });
    return result.rows.length === 1;
}

export async function save(input: Query & { value: z.infer<typeof saveInput>; operationId?: string; now: number }) {
    const { edit, ...data } = input.value;
    if (edit) {
        const prior = await current({ ...input, draftId: edit.draftId });
        if (!prior || prior.revision !== edit.revision) return stale();
        if (prior.review) return localFailure({ code: 'conflict', message: 'Cancel the current review before editing this draft.' });
        const draft = { ...data, draftId: edit.draftId, revision: edit.revision + 1 };
        return await update({ ...input, draft }) ? success({ value: view({ ...input, draft }) }) : stale();
    }
    if (!input.operationId) return localFailure({ code: 'invalid_input', message: 'A stable draft operation ID is required.' });
    const result = await input.session.query({ text: 'INSERT INTO server_email_draft(owner_id,workspace_id,draft_id,revision,payload) VALUES ($1,$2,$3,1,$4) ON CONFLICT DO NOTHING RETURNING revision',
        values: [...scopeValues(input), input.operationId, JSON.stringify(data)] });
    return result.rows.length ? success({ value: view({ ...input, draft: { ...data, draftId: input.operationId, revision: 1 } }) }) : stale();
}
export async function changeReview(input: Query & { key: z.infer<typeof key>; review?: z.infer<typeof review>; now: number }) {
    const prior = await current({ ...input, draftId: input.key.draftId });
    if (!prior || prior.revision !== input.key.revision || Boolean(prior.review) === Boolean(input.review)) return stale();
    if (input.review && !prior.recipient) return localFailure({ code: 'invalid_input', message: 'Add the exact recipient address before scheduling this review.' });
    const { review: _priorReview, ...data } = prior;
    const draft = { ...data, revision: prior.revision + 1, ...(input.review ? { review: input.review } : {}) };
    return await update({ ...input, draft }) ? success({ value: view({ ...input, draft }) }) : stale();
}
export async function list(input: Query & { cursor?: string; limit?: number; now: number }) {
    const limit = input.limit ?? 20;
    const result = await input.session.query({ text: 'SELECT ' + columns + ' FROM server_email_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id>$3 ORDER BY draft_id LIMIT $4',
        values: [...scopeValues(input), input.cursor ?? '', limit + 1] });
    const records = result.rows.map(row => view({ ...input, draft: readRow({ row }) }));
    return success({ value: toolPage({ rows: records, limit, cursorOf: ({ row }) => row.draftId }) });
}
