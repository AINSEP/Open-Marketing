import { decodeKeysetCursor, encodeKeysetCursor } from '@jini-ai/core/keyset-cursor';
import type { CallContext, ClockPort, Outcome, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { epochSchema, idSchema, pageQuerySchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { fitsToolOutput } from '../om-tool-schema.js';
import { localFailure } from './local-auth.js';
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

function decode({ row }: { row: unknown }) {
    const { payload, scheduleId, ...metadata } = rowSchema.parse(row);
    return { ...metadata, ...content.parse(JSON.parse(payload)), ...(scheduleId ? { scheduleId } : {}) };
}
export type PostDraft = ReturnType<typeof decode>;

export async function readDraft(input: InSession & { draftId: string }) {
    const result = await input.session.query({ text: 'SELECT ' + projection + ' FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3',
        values: [...scope(input), input.draftId] });
    return result.rows[0] ? decode({ row: result.rows[0] }) : null;
}

/** Mark a draft as scheduled, so it is not treated as still waiting. */
export async function linkDraft(input: InSession & { draftId: string; scheduleId: string }) {
    await input.session.query({ text: 'UPDATE server_post_draft SET schedule_id=$4 WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3',
        values: [...scope(input), input.draftId, input.scheduleId] });
}

/** A cancelled schedule returns its draft to waiting. */
export async function unlinkDraft(input: InSession & { scheduleId: string }) {
    await input.session.query({ text: 'UPDATE server_post_draft SET schedule_id=NULL WHERE owner_id=$1 AND workspace_id=$2 AND schedule_id=$3',
        values: [...scope(input), input.scheduleId] });
}

function stale() { return localFailure<never>({ code: 'conflict', message: 'This draft changed or no longer exists. List the drafts again.' }); }

function contained<T>(work: { run(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
    return work.run().catch(() => localFailure({ message: 'Post drafts are unavailable. List the drafts before retrying.' }));
}

function pagePosition({ cursor }: { cursor?: string }) {
    if (cursor === undefined) return { updatedAt: Number.MAX_SAFE_INTEGER, draftId: '' };
    try {
        const { createdAt, id } = decodeKeysetCursor({ cursor });
        return { updatedAt: Date.parse(createdAt), draftId: id };
    } catch { return undefined; }
}

function pageOf({ drafts, count }: { drafts: PostDraft[]; count: number }) {
    const items = drafts.slice(0, count);
    const last = items.at(-1);
    return { items, cursor: last && drafts.length > count ? encodeKeysetCursor({ createdAt: new Date(last.updatedAt).toISOString(), id: last.draftId }) : null };
}

function fittingPage({ drafts, limit }: { drafts: PostDraft[]; limit: number }) {
    let count = Math.min(limit, drafts.length);
    while (count > 1 && !fitsToolOutput({ value: pageOf({ drafts, count }) })) count -= 1;
    return pageOf({ drafts, count });
}

/** Post drafts need no publisher and are never queued, so saving one can never post it. */
export function bindPostDrafts({ unit, clock }: { unit: UnitOfWork; clock: ClockPort }) {
    async function insert(input: InSession & { draftId: string; data: Content }): Promise<Outcome<PostDraft>> {
        if (await readDraft(input)) return stale();
        await input.session.query({ text: 'INSERT INTO server_post_draft(owner_id, workspace_id, draft_id, revision, updated_at, payload) VALUES($1,$2,$3,1,$4,$5)',
            values: [...scope(input), input.draftId, clock.now({}), JSON.stringify(input.data)] });
        return { ok: true as const, value: (await readDraft(input))! };
    }
    async function update(input: InSession & { key: DraftKey; data: Content }): Promise<Outcome<PostDraft>> {
        const old = await readDraft({ ...input, draftId: input.key.draftId });
        if (old?.revision !== input.key.revision) return stale();
        await input.session.query({ text: 'UPDATE server_post_draft SET revision=$4, updated_at=$5, payload=$6 WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3',
            values: [...scope(input), input.key.draftId, input.key.revision + 1, clock.now({}), JSON.stringify(input.data)] });
        return { ok: true as const, value: (await readDraft({ ...input, draftId: input.key.draftId }))! };
    }
    function save(input: Scoped & { request: SaveDraftInput; operationId: string }): Promise<Outcome<PostDraft>> {
        const { draftId, revision: current, ...data } = input.request;
        return unit.transaction({ work: ({ session }) => draftId === undefined
            ? insert({ ...input, session, draftId: input.operationId, data })
            : update({ ...input, session, key: { draftId, revision: current! }, data }) });
    }
    /** Newest first. A page holds as many rows as the tool output can carry, and always at least one. */
    async function list(input: Scoped & { limit?: number; cursor?: string }): Promise<Outcome<ReturnType<typeof fittingPage>>> {
        const after = pagePosition({ cursor: input.cursor });
        if (!after) return localFailure<never>({ code: 'invalid_input', message: 'That cursor is not valid. List the drafts again without one.' });
        const limit = input.limit ?? 20;
        const result = await unit.transaction({ work: ({ session }) => session.query({
            text: 'SELECT ' + projection + ' FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND (updated_at<$3 OR (updated_at=$3 AND draft_id<$4)) ORDER BY updated_at DESC, draft_id DESC LIMIT $5',
            values: [...scope(input), after.updatedAt, after.draftId, limit + 1] }) });
        return { ok: true as const, value: fittingPage({ drafts: result.rows.map(row => decode({ row })), limit }) };
    }
    async function remove(input: Scoped & { key: DraftKey }): Promise<Outcome<{ draftId: string; deleted: boolean }>> {
        return unit.transaction({ work: async ({ session }) => {
            const old = await readDraft({ ...input, session, draftId: input.key.draftId });
            if (old?.revision !== input.key.revision) return stale();
            await session.query({ text: 'DELETE FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3',
                values: [...scope(input), input.key.draftId] });
            return { ok: true as const, value: { draftId: input.key.draftId, deleted: true } };
        } });
    }
    return {
        save: (input: Parameters<typeof save>[0]) => contained({ run: () => save(input) }),
        list: (input: Parameters<typeof list>[0]) => contained({ run: () => list(input) }),
        get: (input: Scoped & { draftId: string }) => contained({ run: async () => ({ ok: true as const,
            value: await unit.transaction({ work: ({ session }) => readDraft({ ...input, session }) }) }) }),
        remove: (input: Parameters<typeof remove>[0]) => contained({ run: () => remove(input) }),
    };
}
