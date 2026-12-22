import { cleanDocument, fromMarkdown, patchDocument, OfficeError, type DocCreate, type DocEdit, type DocRef, type DocSnapshot, type EditorTarget, type RevisionTarget } from '@jini-ai/office/docs';
import { createSqliteUnitOfWork } from '@jini-ai/office/storage/sqlite';
import type { RowQuery, Versioned } from '@jini-ai/office/storage';
import type { CallContext, IdPort } from '@open-marketing/contracts';
import { scopeKey } from './calendar.js';
import type { bindServerDatabase } from './database.js';

type DocumentRow = { title: string; html: string; undo: { revision: number } | null };

export function bindOfficeDocuments({ kernel, unit, reads, ids }: Pick<ReturnType<typeof bindServerDatabase>, 'kernel' | 'unit' | 'reads'> & { ids: IdPort }) {
    const transact = <T>(work: () => Promise<T>) => unit.transaction({ work });
    const initialize = () => unit.transaction({ work: () => createSqliteUnitOfWork<Record<string, DocumentRow>>({ ...kernel, transact }) });
    let storage: ReturnType<typeof initialize> | undefined;
    return async ({ context }: { context: CallContext }) => {
        storage ??= initialize().catch((error: unknown) => { storage = undefined; throw error; });
        const store = (await storage).store('doc:' + scopeKey({ context }));
        const newRef = () => ids.next({}) as DocRef;
        return {
            list: (query: RowQuery<DocRef>) => reads.transaction({ work: () => store.list(query) }),
            open: (input: EditorTarget) => reads.transaction({ work: async () => snapshot({ saved: present({ saved: await store.read(input.ref) }) }) }),
            create: (input: DocCreate) => store.transact(async tx => {
                const html = 'html' in input ? cleanDocument(input.html) : fromMarkdown(input.markdown);
                return snapshot({ saved: await tx.create(newRef(), { title: input.title, html, undo: null }) });
            }),
            edit: (input: DocEdit) => store.transact(async tx => {
                const { ref, expectedRevision, patch, selection } = input;
                const saved = present({ saved: await tx.read(ref) });
                const content = patchDocument({ kind: 'Document', html: saved.row.html }, patch, selection);
                const next = await tx.compareAndSwap(ref, expectedRevision, { ...saved.row, html: content.html, undo: { revision: saved.revision } });
                await tx.appendHistory(ref, { revision: saved.revision, snapshot: saved.row });
                return snapshot({ saved: next });
            }),
            rename: (input: RevisionTarget & { title: string }) => store.transact(async tx => {
                const { ref, expectedRevision, title } = input;
                const saved = present({ saved: await tx.read(ref) });
                return snapshot({ saved: await tx.compareAndSwap(ref, expectedRevision, { ...saved.row, title }) });
            }),
            duplicate: (input: EditorTarget & { title: string }) => store.transact(async tx => {
                const { row } = present({ saved: await tx.read(input.ref) });
                return snapshot({ saved: await tx.create(newRef(), { title: input.title, html: row.html, undo: null }) });
            }),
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
    return { kind: 'Document', target: { ref: ref as DocRef }, title: row.title, html: row.html,
        revision, acceptedRevision: revision, pending: 0, canUndo: row.undo !== null };
}
