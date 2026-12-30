import { z } from 'zod';
import { epochSchema, idSchema, pageQuerySchema, type CallContext, type Outcome, type SqlSession } from '@open-marketing/contracts';
import { localFailure } from './local-auth.js';

const fields = z.strictObject({
    title: z.string().trim().min(1).max(200).describe('A short title for the saved text.'),
    text: z.string().max(8000).refine(value => value.trim().length > 0).describe('The text to save.'),
    channel: z.string().trim().min(1).max(100).optional().describe('An optional channel, in plain words.'),
});
export const saveCopyInput = fields.extend({ id: idSchema.describe('The saved text ID. Use the same ID to replace the text.') });
export const listCopyInput = pageQuerySchema.partial().extend({
    search: z.string().trim().min(1).max(200).optional().describe('Find a word or phrase in the title or text.'),
});
type Scope = { context: CallContext };
export type SaveCopyInput = z.infer<typeof saveCopyInput>;
export type ListCopyInput = z.infer<typeof listCopyInput>;
export type SavedCopy = SaveCopyInput & { updatedAt: number };
export interface SavedCopyPort {
    save(required: Scope & { request: SaveCopyInput }): Promise<Outcome<SavedCopy>>;
    list(required: Scope & ListCopyInput): Promise<Outcome<{ items: SavedCopy[]; cursor: string | null }>>;
}

type Bound = Scope & { session: SqlSession };
const projection = 'draft_id AS "draftId", updated_at AS "updatedAt", payload';
const rowSchema = z.strictObject({ draftId: idSchema, updatedAt: epochSchema, payload: z.string().max(64_000) });

function keys({ context }: Scope): string[] { return [context.scope.ownerId, context.scope.workspaceId]; }

export function decodeCopy({ row }: { row: unknown }) {
    const { payload, ...metadata } = rowSchema.parse(row);
    return { ...metadata, ...fields.parse(JSON.parse(payload)) };
}

export function savedCopy({ draftId, ...data }: ReturnType<typeof decodeCopy>): SavedCopy {
    return { id: draftId, ...data };
}

/** Reused copy lives with post drafts. The same scope and privacy cleanup apply to both. */
export async function upsertCopy({ context, session, request, updatedAt }: Bound & { request: SaveCopyInput; updatedAt: number }): Promise<Outcome<SavedCopy>> {
    const { id, ...data } = request;
    const values = [...keys({ context }), id, updatedAt, JSON.stringify(data)];
    const result = await session.query({ text: `INSERT INTO server_post_draft (owner_id,workspace_id,draft_id,revision,updated_at,payload,kind)
        SELECT $1,$2,$3,1,$4,$5,'copy'
        WHERE EXISTS (SELECT 1 FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND kind='copy')
            OR (SELECT COUNT(*) FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND kind='copy') < 2000
        ON CONFLICT(owner_id,workspace_id,draft_id) DO UPDATE SET payload=excluded.payload,
            updated_at=CASE WHEN server_post_draft.payload=excluded.payload THEN server_post_draft.updated_at ELSE excluded.updated_at END
        WHERE server_post_draft.kind='copy'
        RETURNING ${projection}`, values });
    if (result.rows[0]) return { ok: true, value: savedCopy(decodeCopy({ row: result.rows[0] })) };
    const collision = await session.query({ text: "SELECT 1 FROM server_post_draft WHERE owner_id=$1 AND workspace_id=$2 AND draft_id=$3 AND kind='draft'",
        values: values.slice(0, 3) });
    return collision.rows.length ? localFailure({ code: 'conflict', message: 'That ID belongs to a post draft.' })
        : localFailure({ code: 'limit_exceeded', message: 'This workspace can hold up to 2,000 saved texts.' });
}

export async function listCopyRows(input: Bound & { after: { updatedAt: number; draftId: string }; limit: number; search?: string }) {
    return input.session.query({ text: `SELECT ${projection} FROM server_post_draft
        WHERE owner_id=$1 AND workspace_id=$2 AND kind='copy' AND (updated_at<$3 OR (updated_at=$3 AND draft_id<$4))
          AND ($6 IS NULL OR instr(lower(json_extract(payload,'$.title')),lower($6))>0 OR instr(lower(json_extract(payload,'$.text')),lower($6))>0)
        ORDER BY updated_at DESC,draft_id DESC LIMIT $5`,
        values: [...keys(input), input.after.updatedAt, input.after.draftId, input.limit + 1, input.search ?? null] });
}
