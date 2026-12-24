import { z } from 'zod';
import { localFailure } from './local-auth.js';
import { epochSchema, idSchema, pageQuerySchema, type CallContext, type ClockPort, type Outcome, type SqlSession } from '@open-marketing/contracts';
import { reviewTime } from './organic-schedule-types.js';


const revision = epochSchema.min(1).max(Number.MAX_SAFE_INTEGER - 1).describe('Current revision from the draft list.');
const content = z.strictObject({
    text: z.string().max(10_000).refine(value => value.trim().length > 0).describe('Post text.'),
    channel: z.string().min(1).max(100).optional().describe('Where the post is meant to go, in plain words.'),
    mediaAssetIds: idSchema.array().max(10).optional().describe('Media library IDs for the post.'),
    plannedAt: reviewTime.scheduledAt.optional().describe('Optional planned instant in Unix epoch milliseconds.'),
    timeZone: reviewTime.timeZone.optional(),
});
export const draftKey = z.strictObject({ draftId: idSchema.describe('Draft ID from the draft list.'), revision });
export const saveDraftInput = content.extend({
    draftId: draftKey.shape.draftId.optional().describe('Draft to update. Omit for a new draft.'),
    revision: revision.optional(),
}).refine(value => (value.draftId === undefined) === (value.revision === undefined), 'Give draftId and revision together.');
export const listDraftsInput = pageQuerySchema.partial();

type Content = z.infer<typeof content>;
export type DraftKey = z.infer<typeof draftKey>;
export type SaveDraftInput = z.infer<typeof saveDraftInput>;
type Scoped = { context: CallContext };
type InSession = Scoped & { session: SqlSession };

const rowSchema = draftKey.extend({ updatedAt: z.coerce.number(), scheduleId: idSchema.nullable(), payload: z.string().max(64_000) });
const projection = 'draft_id AS "draftId", revision, updated_at AS "updatedAt", schedule_id AS "scheduleId", payload';

function scope({ context: { scope } }: Scoped) { return [scope.ownerId, scope.workspaceId]; }

export function decode({ row }: { row: unknown }) {
    const { payload, scheduleId, ...metadata } = rowSchema.parse(row);
    return { ...metadata, ...content.parse(JSON.parse(payload)), ...(scheduleId ? { scheduleId } : {}) };
}
export type PostDraft = ReturnType<typeof decode>;

export async function readDraft(input: InSession & { draftId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + projection + ' FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND kind=\'draft\'',
        values: [...scope(input), input.draftId] });
    return result.rows[0] ? decode({ row: result.rows[0] }) : null;
}

/** Mark a draft as scheduled, so it is not treated as still waiting. */
export async function linkDraft(input: InSession & { draftId: string; scheduleId: string }) {
    await input.session.query({ text: 'UPDATE server_post_draft SET schedule_id=$4 WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND kind=\'draft\'',
        values: [...scope(input), input.draftId, input.scheduleId] });
}

/** A cancelled schedule returns its draft to waiting. */
export async function unlinkDraft(input: InSession & { scheduleId: string }) {
    await input.session.query({ text: 'UPDATE server_post_draft SET schedule_id=NULL WHERE owner_id=$1 AND workspace_id=$2 AND schedule_id=$3 AND kind=\'draft\'',
        values: [...scope(input), input.scheduleId] });
}

function stale() { return localFailure<never>({ code: 'conflict', message: 'This draft changed or no longer exists. List the drafts again.' }); }

export async function insert(input: InSession & { draftId: string; data: Content; clock: ClockPort }): Promise<Outcome<PostDraft>> {
    // Saved copy shares this table, so the ID can be taken even when no draft has it.
    const added = await input.session.query({ text: 'INSERT INTO server_post_draft(owner_id, workspace_id, draft_id, revision, updated_at, payload) VALUES($1,$2,$3,1,$4,$5) ON CONFLICT DO NOTHING RETURNING draft_id',
        values: [...scope(input), input.draftId, input.clock.now({}), JSON.stringify(input.data)] });
    if (!added.rows.length) return stale();
    return { ok: true as const, value: (await readDraft(input))! };
}
export async function update(input: InSession & { key: DraftKey; data: Content; clock: ClockPort }): Promise<Outcome<PostDraft>> {
    const old = await readDraft({ ...input, draftId: input.key.draftId });
    if (old?.revision !== input.key.revision) return stale();
    await input.session.query({ text: 'UPDATE server_post_draft SET revision=$4, updated_at=$5, payload=$6 WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND kind=\'draft\'',
        values: [...scope(input), input.key.draftId, input.key.revision + 1, input.clock.now({}), JSON.stringify(input.data)] });
    return { ok: true as const, value: (await readDraft({ ...input, draftId: input.key.draftId }))! };
}

export async function listRows(input: InSession & { after: { updatedAt: number; draftId: string }; limit: number }) {
    return input.session.query({
            text: 'SELECT ' + projection + ' FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND kind=\'draft\' AND (updated_at<$3 OR (updated_at=$3 AND draft_id<$4)) ORDER BY updated_at DESC, draft_id DESC LIMIT $5',
            values: [...scope(input), input.after.updatedAt, input.after.draftId, input.limit + 1] });
}

export async function deleteDraft(input: InSession & { key: DraftKey }): Promise<Outcome<{ draftId: string; deleted: boolean }>> {
    const old = await readDraft({ ...input, draftId: input.key.draftId });
    if (old?.revision !== input.key.revision) return stale();
    await input.session.query({ text: 'DELETE FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND kind=\'draft\'',
        values: [...scope(input), input.key.draftId] });
    return { ok: true as const, value: { draftId: input.key.draftId, deleted: true } };
}
