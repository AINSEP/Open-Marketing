import type { useFileDropTarget } from '@jini-ai/ui/browser';
import { z } from 'zod';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { describeError } from './office-library.hooks.js';
import { librarySignals, listLibraryFiles, uploadLibraryFiles } from './office-library.js';
import type { OfficeTranslation } from './office-module.js';
import { downloadOfficeFile, type PieceConnection } from './office-piece.js';

type SlidesConnection = Pick<PieceConnection, 'api' | 'signal' | 'session'>;
type LibraryFiles = Awaited<ReturnType<typeof listLibraryFiles>>;
type Listener = { listener(): void };
type Report = (required: { message: string; failed: boolean }) => void;
type Dragged = { preventDefault(): void; dataTransfer: DataTransfer };
/** Chat calls that can add, rename or remove a Library file. */
const libraryWrites = /^(?:.*__)?om_(?:media_(?!(?:list|evidence)$)[a-z_]{1,40}|(?:doc|sheet|deck)_export)$/;
const sheetExtensions = { csv: /\.(csv|tsv)$/iu, xlsx: /\.xlsx$/iu };

/** The Library ports Jini's Slides page needs for pictures, imported presentations, chart spreadsheets and dropped files. */
export function slidesLibrary({ connection, translate, report }: { connection: SlidesConnection; translate: OfficeTranslation; report: Report }) {
    const changed = librarySignals();
    const library = {
        /** Jini asks for pictures by kind and for imported presentations by a '.pptx' name filter. */
        async request({ filter }: { filter: { kinds?: string[]; query?: string; limit?: number; offset?: number } }) {
            const files = await listLibraryFiles({ connection, kind: filter.kinds?.includes('image') ? 'image' : 'slides' });
            return libraryPage({ files, ...filter });
        },
        onChanged({ listener }: Listener) {
            const stop = changed.listen({ listener });
            const unwatch = watchChatWrites({ session: connection.session, changes: libraryWrites, refresh: listener });
            return () => { stop(); unwatch(); };
        },
    };
    const sheets = {
        async request({ format, ...page }: { format: keyof typeof sheetExtensions; query?: string; offset?: number }) {
            const files = await listLibraryFiles({ connection, kind: 'sheet' });
            return libraryPage({ files: files.filter(({ name }) => sheetExtensions[format].test(name)), ...page });
        },
    };
    const ui = {
        // Jini's Slides page runs on its own copy of React: nothing handed to it may call a hook of Studio's.
        useFileDrop: fileDrop, useLibraryAction: () => libraryAction({ translate, report }),
        // Jini's page passes its library port and then the files.
        dropLibraryFiles: z.function({ input: z.tuple([z.unknown(), z.custom<File[]>()], z.unknown()) }).implementAsync(async (_library, files) => {
            const ids = (await uploadLibraryFiles({ connection, files })).map(({ path }) => path);
            changed.emit();
            return { imported: ids.length, ids, failed: [] as { message: string }[] };
        }),
        importMessage: ({ imported }: { imported: number }) => translate.current('Presentations imported: {count}.').replace('{count}', String(imported)),
    };
    return { library: { library, sheets }, ui };
}

/** Jini's pickers page by offset and match names, so the whole listing is filtered here. */
export function libraryPage({ files, query = '', offset = 0, limit = 24 }: { files: LibraryFiles; query?: string; offset?: number; limit?: number }) {
    const needle = query.trim().toLowerCase();
    const found = files.filter(({ name }) => name.toLowerCase().includes(needle));
    return { items: found.slice(offset, offset + limit), more: found.length > offset + limit };
}

/** Jini calls this with the drop handler and then whether dropping is off. */
const fileDrop = z.function({ input: z.tuple([z.custom<Parameters<typeof useFileDropTarget>[0]>(), z.custom<boolean>().optional()], z.unknown()) })
    .implement((onFiles, disabled) => {
        const accept = (event: Dragged) => {
            const files = event.dataTransfer.types.includes('Files');
            if (files) event.preventDefault();
            return files;
        };
        const onDrop = (event: Dragged) => { if (accept(event) && !disabled) onFiles(Array.from(event.dataTransfer.files)); };
        return { over: false, handlers: { onDragEnter: accept, onDragOver: accept, onDrop } };
    });

/** Runs one Library action. Jini's page cannot be redrawn from here, so the outcome is shown beside it. */
function libraryAction({ translate, report }: { translate: OfficeTranslation; report: Report }) {
    const run = async ({ work }: { work(): Promise<string | void> }) => {
        report({ message: '', failed: false });
        try { report({ message: await work() ?? '', failed: false }); }
        catch (error) { report({ message: translate.current(describeError({ error })), failed: true }); }
    };
    return { busy: false, status: '', error: '', run };
}

/** One line under the plugin's page. Leaving the page removes it with everything else in the container. */
export function slidesNotice({ container }: { container: HTMLElement }): Report {
    const line = container.ownerDocument.createElement('p');
    return ({ message, failed }) => {
        line.setAttribute('role', failed ? 'alert' : 'status');
        line.textContent = message;
        if (message) container.append(line);
        else line.remove();
    };
}

/** Jini links an imported presentation to '#/files/<id>', an address Studio has no page for, so the link downloads it. */
export function openImportedFiles({ root }: { root: HTMLElement }) {
    const download = (event: Event) => {
        const link = (event.target as Element).closest('a[href^="#/files/"]');
        if (!link) return;
        event.preventDefault();
        const id = link.getAttribute('href')!.slice('#/files/'.length);
        downloadOfficeFile({ root, file: { path: '/api/media/' + id + '/content', name: link.textContent ?? id } });
    };
    root.addEventListener('click', download);
    return () => root.removeEventListener('click', download);
}
