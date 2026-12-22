import { useFileDropTarget } from '@jini-ai/ui/browser';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { describeError, useLibraryAction } from './office-library.hooks.js';
import { librarySignals, listLibraryFiles, uploadLibraryFiles } from './office-library.js';
import type { OfficeTranslation } from './office-module.js';
import { downloadOfficeFile, type PieceConnection } from './office-piece.js';

type SlidesConnection = Pick<PieceConnection, 'api' | 'signal' | 'session'>;
type LibraryFiles = Awaited<ReturnType<typeof listLibraryFiles>>;
type Listener = { listener(): void };
/** Chat calls that can add, rename or remove a Library file. */
const libraryWrites = /^(?:.*__)?om_(?:media_(?!(?:list|evidence)$)[a-z_]{1,40}|(?:doc|sheet|deck)_export)$/;
const sheetExtensions = { csv: /\.(csv|tsv)$/iu, xlsx: /\.xlsx$/iu };

/** The Library ports Jini's Slides page needs for pictures, imported presentations, chart spreadsheets and dropped files. */
export function slidesLibrary({ connection, translate }: { connection: SlidesConnection; translate: OfficeTranslation }) {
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
        useFileDrop: useSlidesFileDrop, useLibraryAction, useLibraryQuery,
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

/** Jini calls this hook with the drop handler and then whether dropping is off. */
const useSlidesFileDrop = z.function({ input: z.tuple([z.custom<Parameters<typeof useFileDropTarget>[0]>(), z.custom<boolean>().optional()], z.unknown()) })
    .implement((onFiles, disabled) => {
        const { draggingFiles, onDragEnter, onDragOver, onDragLeave, onDrop } = useFileDropTarget(onFiles, { disabled, mode: 'native-files' });
        return { over: draggingFiles, handlers: { onDragEnter, onDragOver, onDragLeave, onDrop } };
    });

type LibraryQuery<Data> = { bridge: { onChanged(input: Listener): () => void }; read(): Promise<Data> };

/** Jini's default reads once. This one reads again when the Library changes, so a dropped file appears in the list. */
function useLibraryQuery<Data>({ bridge, read }: LibraryQuery<Data>) {
    const [result, setResult] = useState<{ data?: Data; error?: string }>();
    useEffect(() => watchLibraryQuery({ bridge, read, show: setResult }), [bridge, read]);
    return result;
}

function watchLibraryQuery<Data>({ bridge, read, show }: LibraryQuery<Data> & { show(result: { data?: Data; error?: string }): void }) {
    let latest = 0;
    let open = true;
    const load = () => {
        const request = ++latest;
        const current = () => open && request === latest;
        void read().then(data => { if (current()) show({ data }); }, error => { if (current()) show({ error: describeError({ error }) }); });
    };
    const stop = bridge.onChanged({ listener: load });
    load();
    return () => { open = false; stop(); };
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
