import { z } from 'zod';
import { failure, readOfficePiece, requireValue, type PieceConnection } from './office-piece.js';

type LibraryConnection = Pick<PieceConnection, 'api' | 'signal'>;
const libraryList = z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), created: z.string() })), cursor: z.string().nullable() });

/** Every Library file of one kind. The server answers a page at a time. */
export async function listLibraryFiles({ connection, kind }: { connection: LibraryConnection; kind: 'pdf' | 'image' | 'sheet' | 'slides' }) {
    const files: z.infer<typeof libraryList>['items'] = [];
    let cursor: string | undefined;
    do {
        const listing = libraryList.parse(await readOfficePiece({ ...connection, name: 'office.library', input: { kind, cursor } }));
        files.push(...listing.items);
        cursor = listing.cursor ?? undefined;
    } while (cursor && !connection.signal.aborted);
    return files;
}

/** Saves files to the Library one after another. Each ref's path is the new Library ID. */
export async function uploadLibraryFiles({ connection, files }: { connection: LibraryConnection; files: File[] }) {
    const upload = connection.api.attachments?.upload;
    if (!upload) throw failure({ code: 'missing-capability', message: 'This Studio has no Library upload connection.' });
    const refs = [];
    for (const file of files) refs.push(requireValue({ result: await upload({ file, signal: connection.signal }) }));
    return refs;
}

export function librarySignals() {
    const listeners = new Set<() => void>();
    return { listen: ({ listener }: { listener(): void }) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        emit: () => { for (const listener of listeners) listener(); } };
}
