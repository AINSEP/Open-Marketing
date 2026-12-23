import { cleanDocument, fromMarkdown, patchDocument, OfficeError, type DocCreate, type DocEdit, type DocRef, type DocSnapshot, type EditorTarget, type RevisionTarget } from '@jini-ai/office/docs';
import { createSqliteUnitOfWork, type OfficeSqliteKernel } from '@jini-ai/office/storage/sqlite';
import type { RowQuery, Versioned } from '@jini-ai/office/storage';
import type { CallContext, ClockPort, IdPort } from '@open-marketing/contracts';
import { scopeKey } from './calendar.js';
import type { bindServerDatabase } from './database.js';
import { datedStore } from './office-store.js';

/** `html` holds the text on screen. `review` keeps the owner's accepted text while suggestions wait. */
type DocumentRow = { title: string; html: string; undo: { revision: number } | null;
    review?: { pending: number; html: string; revision: number }; updatedAt?: number };

export function bindOfficeDocuments({ kernel, unit, reads, ids }: Pick<ReturnType<typeof bindServerDatabase>, 'kernel' | 'unit' | 'reads'> & { ids: IdPort }, { clock }: { clock?: ClockPort } = {}) {
    const transact: OfficeSqliteKernel['transact'] = work => unit.transaction({ work });
    const initialize = () => unit.transaction({ work: () => createSqliteUnitOfWork<Record<string, DocumentRow>>({ ...kernel, transact }) });
    let storage: ReturnType<typeof initialize> | undefined;
    return async ({ context }: { context: CallContext }) => {
        storage ??= initialize().catch((error: unknown) => { storage = undefined; throw error; });
        const store = datedStore({ store: (await storage).store('doc:' + scopeKey({ context })) }, { clock });
        const newRef = () => ids.next({}) as DocRef;
        const setTrash = ({ ref, expectedRevision, trashed }: RevisionTarget & { trashed: boolean }) => store.transact(async tx => {
            const current = await tx.read(ref);
            if (!current) throw new OfficeError('not-found', 'Document not found in this workspace.');
            const saved = await tx.setTrash(ref, expectedRevision, trashed);
            return { id: String(ref), revision: saved.revision, trashed: saved.trashed };
        });
        return {
            list: (query: RowQuery<DocRef>) => reads.transaction({ work: () => store.list(query) }),
            open: (input: EditorTarget) => reads.transaction({ work: async () => snapshot({ saved: present({ saved: await store.read(input.ref) }) }) }),
            create: (input: DocCreate) => store.transact(async tx => {
                const html = 'html' in input ? cleanDocument(input.html) : fromMarkdown(input.markdown);
                return snapshot({ saved: await tx.create(newRef(), { title: input.title, html, undo: null }) });
            }),
            edit: (input: DocEdit) => store.transact(async tx => {
                const { ref, expectedRevision, patch, selection, suggestion } = input;
                const saved = present({ saved: await tx.read(ref) });
                if (saved.row.review && !suggestion) throw new OfficeError('invalid-data', 'Accept or undo the suggestions in this document before editing it.');
                const { pending, ...accepted } = saved.row.review ?? { pending: 0, html: saved.row.html, revision: saved.revision };
                const review = suggestion ? { ...accepted, pending: pending + 1 } : undefined;
                const content = patchDocument({ kind: 'Document', html: saved.row.html }, patch, selection);
                const next = await tx.compareAndSwap(ref, expectedRevision, { ...saved.row, html: content.html, undo: { revision: saved.revision }, review });
                await tx.appendHistory(ref, { revision: saved.revision, snapshot: saved.row });
                return snapshot({ saved: next });
            }),
            accept: (input: RevisionTarget) => store.transact(async tx => {
                const { ref, expectedRevision } = input;
                const saved = present({ saved: await tx.read(ref) });
                if (!saved.row.review) throw new OfficeError('invalid-data', 'This document has no suggestions to accept.');
                const next = await tx.compareAndSwap(ref, expectedRevision, { ...saved.row, undo: { revision: saved.revision }, review: undefined });
                await tx.appendHistory(ref, { revision: saved.revision, snapshot: saved.row });
                return snapshot({ saved: next });
            }),
            /** The text the owner has accepted, without waiting suggestions. */
            accepted: (input: EditorTarget) => reads.transaction({ work: async () => {
                const saved = present({ saved: await store.read(input.ref) });
                return { ...snapshot({ saved }), html: saved.row.review?.html ?? saved.row.html };
            } }),
            rename: (input: RevisionTarget & { title: string }) => store.transact(async tx => {
                const { ref, expectedRevision, title } = input;
                const saved = present({ saved: await tx.read(ref) });
                return snapshot({ saved: await tx.compareAndSwap(ref, expectedRevision, { ...saved.row, title }) });
            }),
            duplicate: (input: EditorTarget & { title: string }) => store.transact(async tx => {
                const { row } = present({ saved: await tx.read(input.ref) });
                return snapshot({ saved: await tx.create(newRef(), { title: input.title, html: row.html, undo: null }) });
            }),
            trash: (input: RevisionTarget) => setTrash({ ...input, trashed: true }),
            restore: (input: RevisionTarget) => setTrash({ ...input, trashed: false }),
            undo: (input: RevisionTarget) => store.transact(async tx => {
                const { ref, expectedRevision } = input;
                const saved = present({ saved: await tx.read(ref) });
                const history = await tx.readHistory(ref);
                const previous = history.find(entry => entry.revision === saved.row.undo?.revision)?.snapshot as DocumentRow | undefined;
                if (!previous) throw new OfficeError('invalid-range', 'This document has no edit to undo.');
                return snapshot({ saved: await tx.compareAndSwap(ref, expectedRevision, { ...previous, title: saved.row.title }) });
            }),
        };
    };
}

function present({ saved }: { saved: Versioned<DocumentRow, string> | undefined }) {
    if (!saved || saved.trashed) throw new OfficeError('not-found', 'Document not found in this workspace.');
    return saved;
}

function snapshot({ saved }: { saved: Versioned<DocumentRow, string> }): DocSnapshot {
    const { ref, row, revision } = saved;
    return { kind: 'Document', target: { ref: ref as DocRef }, title: row.title, html: row.html, revision,
        acceptedRevision: row.review?.revision ?? revision, pending: row.review?.pending ?? 0, canUndo: row.undo !== null };
}
