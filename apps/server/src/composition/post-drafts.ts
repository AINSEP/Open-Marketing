import { decodeCopy, listCopyRows, savedCopy, upsertCopy, type SavedCopyPort } from './saved-copy-store.js';
import { insert, update, listRows, deleteDraft, decode, readDraft, type DraftKey, type SaveDraftInput, type PostDraft } from './post-drafts-store.js';
export { draftKey, saveDraftInput, listDraftsInput, readDraft, linkDraft, unlinkDraft, type DraftKey, type SaveDraftInput, type PostDraft } from './post-drafts-store.js';
import { decodeKeysetCursor, encodeKeysetCursor } from '@jini-ai/core/keyset-cursor';
import { pageFromOverfetch } from '@jini-ai/core/list-page';
import type { CallContext, ClockPort, Outcome, UnitOfWork } from '@open-marketing/contracts';
import { toolOutputMaxBytes } from '../om-tool-schema.js';
import { localFailure } from './local-auth.js';
type Scoped = { context: CallContext };

function contained<T>(work: { run(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
    return work.run().catch(() => localFailure({ message: 'Post drafts are unavailable. List the drafts before retrying.' }));
}

function pagePosition({ cursor }: { cursor?: string }) {
    if (cursor === undefined) return { updatedAt: Number.MAX_SAFE_INTEGER, draftId: '' };
    try {
        const { createdAt, id } = decodeKeysetCursor({ cursor });
        return { updatedAt: Date.parse(createdAt), draftId: id };
    } catch { /* Invalid cursors provide no usable keyset position. */ return undefined; }
}

type PageRow = { updatedAt: number; draftId: string };

function draftCursor({ updatedAt, draftId }: PageRow): string {
    return encodeKeysetCursor({ createdAt: new Date(updatedAt).toISOString(), id: draftId });
}

function fittingPage<T extends PageRow>({ drafts, limit }: { drafts: T[]; limit: number }) {
    // Reserve the wire envelope and a separator per row. Keep the existing cursor format for active scans.
    const cursorBytes = Math.max(4, ...drafts.map(draft => Buffer.byteLength(JSON.stringify(draftCursor(draft)))));
    const envelopeBytes = Buffer.byteLength('{"items":[],"cursor":}') + cursorBytes;
    const { items, nextCursor } = pageFromOverfetch({ rows: drafts, limit, positionOf: draft => [draft.updatedAt, draft.draftId] }, {
        maxBytes: toolOutputMaxBytes - envelopeBytes,
        measureRow: draft => Buffer.byteLength(JSON.stringify(draft)) + 1,
    });
    const last = items.at(-1);
    return { items: [...items], cursor: nextCursor && last ? draftCursor(last) : null };
}

/** Post drafts need no publisher and are never queued, so saving one can never post it. */
export function bindPostDrafts({ unit, clock }: { unit: UnitOfWork; clock: ClockPort }) {
    function save(input: Scoped & { request: SaveDraftInput; operationId: string }): Promise<Outcome<PostDraft>> {
        const { draftId, revision: current, ...data } = input.request;
        return unit.transaction({ work: ({ session }) => draftId === undefined
            ? insert({ ...input, session, clock, draftId: input.operationId, data })
            : update({ ...input, session, clock, key: { draftId, revision: current! }, data }) });
    }
    /** Newest first. A page holds as many rows as the tool output can carry, and always at least one. */
    async function list(input: Scoped & { limit?: number; cursor?: string }): Promise<Outcome<ReturnType<typeof fittingPage>>> {
        const after = pagePosition({ cursor: input.cursor });
        if (!after) return localFailure<never>({ code: 'invalid_input', message: 'That cursor is not valid. List the drafts again without one.' });
        const limit = input.limit ?? 20;
        const result = await unit.transaction({ work: ({ session }) => listRows({ ...input, session, after, limit }) });
        return { ok: true as const, value: fittingPage({ drafts: result.rows.map(row => decode({ row })), limit }) };
    }
    async function remove(input: Scoped & { key: DraftKey }): Promise<Outcome<{ draftId: string; deleted: boolean }>> {
        return unit.transaction({ work: async ({ session }) => {
            return deleteDraft({ ...input, session });
        } });
    }
    const copy: SavedCopyPort = {
        save: input => contained({ run: () => unit.transaction({ work: ({ session }) => upsertCopy({ ...input, session, updatedAt: clock.now({}) }) }) }),
        list: input => contained({ run: () => listCopy({ ...input, unit }) }),
    };
    return {
        copy,
        save: (input: Parameters<typeof save>[0]) => contained({ run: () => save(input) }),
        list: (input: Parameters<typeof list>[0]) => contained({ run: () => list(input) }),
        get: (input: Scoped & { draftId: string }) => contained({ run: async () => ({ ok: true as const,
            value: await unit.transaction({ work: ({ session }) => readDraft({ ...input, session }) }) }) }),
        remove: (input: Parameters<typeof remove>[0]) => contained({ run: () => remove(input) }),
    };
}

async function listCopy(input: Parameters<SavedCopyPort['list']>[0] & { unit: UnitOfWork }): ReturnType<SavedCopyPort['list']> {
    const after = pagePosition({ cursor: input.cursor });
    if (!after) return localFailure({ code: 'invalid_input', message: 'That cursor is not valid. List saved texts again without one.' });
    const limit = input.limit ?? 20;
    const result = await input.unit.transaction({ work: ({ session }) => listCopyRows({ ...input, session, after, limit }) });
    const page = fittingPage({ drafts: result.rows.map(row => decodeCopy({ row })), limit });
    return { ok: true, value: { items: page.items.map(savedCopy), cursor: page.cursor } };
}
