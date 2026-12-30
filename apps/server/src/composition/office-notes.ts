import type Database from 'better-sqlite3';
import { createNotes, type Note, type NoteDraft, type NoteLink, type NoteSummary } from '@jini-ai/office/notes';
import { createSqliteNotesStorage } from '@jini-ai/office/notes/sqlite';
import { OfficeError } from '@jini-ai/office/storage';
import type { ClockPort, IdPort } from '@open-marketing/contracts';

type NoteVisibility = NonNullable<Parameters<typeof createSqliteNotesStorage>[0]['live']>;
type NotesDb = Pick<Database.Database, 'prepare' | 'transaction'>;
type Ports = { db: NotesDb; workspaceKey: string; ids: IdPort; clock: ClockPort };
type Target = { id: string };
type Revised = Target & { revision: number };
export type TrashedNote = NoteSummary & { trashedAt: number };
export type WorkspaceNotes = ReturnType<typeof openWorkspaceNotes>;

/**
 * SQL for "this note belongs to the workspace and is not in the trash". Jini's visibility hook takes SQL text with no
 * bound values, so the key is written into it, and anything but a 64-digit hex workspace key is refused.
 */
export function noteVisibility({ workspaceKey }: { workspaceKey: string }): NoteVisibility {
    if (!/^[0-9a-f]{64}$/.test(workspaceKey)) throw new OfficeError('invalid-data', 'Invalid workspace key.');
    return column => `EXISTS (SELECT 1 FROM om_note_scope scope WHERE scope.note_id = ${column}
        AND scope.workspace_id = '${workspaceKey}' AND scope.trashed_at IS NULL)`;
}

/**
 * Jini's notes, limited to one workspace. Every read, edit, trash and restore answers "not found" for a note the
 * workspace does not own. There is no permanent delete. Calls are synchronous; run them inside the connection's
 * unit of work so they cannot join another request's transaction.
 */
export function openWorkspaceNotes({ db, workspaceKey, ids, clock }: Ports) {
    const storage = createSqliteNotesStorage({ db, live: noteVisibility({ workspaceKey }),
        transaction: ({ work }) => { db.transaction(work)(); } });
    const notes = createNotes({ storage, now: () => clock.now({}), newId: () => ids.next({}) });
    const insertOwner = db.prepare('INSERT INTO om_note_scope(note_id, workspace_id) VALUES (?, ?)');
    const moveToTrash = db.prepare('UPDATE om_note_scope SET trashed_at=? WHERE note_id=? AND workspace_id=? AND trashed_at IS NULL');
    const takeFromTrash = db.prepare('UPDATE om_note_scope SET trashed_at=NULL WHERE note_id=? AND workspace_id=? AND trashed_at IS NOT NULL');
    const trashedRows = db.prepare(`SELECT n.id, n.title, n.tags, n.revision, n.updated_at AS updatedAt, s.trashed_at AS trashedAt
        FROM notes n JOIN om_note_scope s ON s.note_id = n.id
        WHERE s.workspace_id = ? AND s.trashed_at IS NOT NULL ORDER BY s.trashed_at DESC, n.rowid DESC`);
    // One transaction, so a note can never exist without its owner.
    const create = (input: NoteDraft): Note => db.transaction(() => {
        const note = notes.create(input);
        insertOwner.run(note.id, workspaceKey);
        return note;
    })();
    const update = (input: NoteDraft & Revised): Note => {
        notes.get({ id: input.id });
        return notes.update(input);
    };
    return {
        get: ({ id }: Target) => notes.get({ id }),
        find: notes.find,
        links: notes.links,
        append: notes.append,
        create,
        update,
        // Jini's own `save` calls its unscoped `create`, so it is rebuilt on the scoped one.
        save: (input: NoteDraft | (NoteDraft & Revised)) => 'id' in input ? update(input) : create(input),
        backlinks: ({ kind, id }: NoteLink) => {
            if (kind === 'note') notes.get({ id });
            return notes.backlinks({ kind, id });
        },
        trash: ({ id, revision }: Revised) => {
            const note = notes.get({ id });
            if (note.revision !== revision) throw new OfficeError('stale-revision', 'This note changed. Read it again before moving it to the trash.');
            moveToTrash.run(clock.now({}), id, workspaceKey);
            return { id, title: note.title };
        },
        restore: ({ id }: Target) => {
            if (!takeFromTrash.run(id, workspaceKey).changes) throw new OfficeError('not-found', 'This note is not in the trash.');
            return notes.get({ id });
        },
        trashed: (): TrashedNote[] => (trashedRows.all(workspaceKey) as (Omit<TrashedNote, 'tags'> & { tags: string })[])
            .map(row => ({ ...row, tags: JSON.parse(row.tags) as string[] })),
    };
}
