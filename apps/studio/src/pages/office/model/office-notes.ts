import { mountNotes, type NotesUi } from '@jini-ai/office/notes/react';
import type { NotesOperations } from '@jini-ai/office/notes/wire';
import { z } from 'zod';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { notesUi } from '../ui/notes-ui.js';
import { failure, importOfficePage, lastingSignal, pieceInvoke, readOfficePiece, runOfficeTool } from './office-piece.js';
import type { PieceAdapter, PieceConnection, PieceScope } from './office-piece.js';

type CreateNotesPage = (hooks: { bridge: NotesOperations; ui: NotesUi; loadPage(): Promise<{ mountNotes: typeof mountNotes }> }) => PieceAdapter;
type Mutation = Parameters<NotesOperations['mutate']>[0];

/** Reads leave notes as they are; every other completed om_note_* call changes one. */
export const noteWrites = /^(?:.*__)?om_note_(?!(?:list|get|links|backlinks)$)[a-z_]{1,40}$/;

const noteLink = z.object({ kind: z.enum(['note', 'task', 'pdf', 'document']), id: z.string() });
const summary = z.object({ id: z.string(), title: z.string(), tags: z.array(z.string()), updatedAt: z.number(), revision: z.number() });
const note = summary.extend({ body: z.string(), links: z.array(noteLink) });
const notePage = z.object({ notes: z.array(summary), truncated: z.boolean() });
const saved = z.object({ id: z.string() });

export async function connectNotes(connection: PieceConnection): Promise<PieceAdapter & { invoke: ReturnType<typeof pieceInvoke.implementAsync> }> {
    const createNotesPage = await importOfficePage<CreateNotesPage>({ ...connection, piece: 'notes', name: 'createNotesPage' });
    return {
        // The Notes page talks to its bridge, not to the Office tool transport.
        invoke: pieceInvoke.implementAsync(async (name, _input, _options) => {
            throw failure({ code: 'missing-capability', message: 'Open Marketing has no note command named ' + name + '.' });
        }),
        mount(scope: PieceScope) {
            const bridge = notesBridge({ ...connection, signal: scope.signal });
            const page = createNotesPage({
                bridge,
                ui: notesUi({ scope, bridge }),
                loadPage: async () => ({ mountNotes }),
            });
            return page.mount(scope);
        },
    };
}

/** Jini's Notes operations over OM's page reads and note tools. Removing a note moves it to the trash. */
export function notesBridge(connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal' | 'session'>): NotesOperations {
    const get = async ({ id }: { id: string }) => note.parse(await readOfficePiece({ ...connection, name: 'note.get', input: { id } }));
    const search = async ({ query }: { query: string }) =>
        notePage.parse(await readOfficePiece({ ...connection, name: 'note.list', input: { query } }));
    return {
        get, search,
        mutate: mutation => changeNote({ connection, mutation, get }),
        links: async ({ query }) => (await search({ query })).notes.map(({ id, title }) => ({ kind: 'note' as const, id, title })),
        backlinks: async ({ kind, id }) => z.array(summary).parse(await readOfficePiece({ ...connection, name: 'note.backlinks', input: { kind, id } })),
        // Notes link to other notes only for now, and hold no Library pictures.
        listLibrary: async () => [],
        image: async () => { throw failure({ code: 'missing-capability', message: 'Notes cannot show Library pictures yet.' }); },
        editTaskDraft: async () => { throw failure({ code: 'missing-capability', message: 'Open Marketing cannot turn a note into a task yet.' }); },
        onChanged: ({ listener }) => watchChatWrites({ session: connection.session, changes: noteWrites, refresh: () => listener() }),
    };
}

/** The page changes notes with the assistant's own tools, then reads the whole note back. */
async function changeNote({ connection, mutation, get }: {
    connection: Pick<PieceConnection, 'api' | 'runtime'>; mutation: Mutation; get(input: { id: string }): ReturnType<NotesOperations['get']>;
}) {
    // Leaving the page must not cancel a save.
    const saving = { ...connection, signal: lastingSignal(connection) };
    if (mutation.operation === 'remove') {
        await runOfficeTool({ ...saving, name: 'om_note_trash', input: { id: mutation.id, revision: mutation.revision } });
        return null;
    }
    const { operation, ...input } = mutation;
    const name = operation === 'create' ? 'om_note_create' : 'om_note_update';
    // The editor loads the whole note, so its text may replace all of the saved text.
    const change = operation === 'create' ? input : { ...input, replaceWholeText: true };
    const { id } = saved.parse(await runOfficeTool({ ...saving, name, input: change }));
    return get({ id });
}
