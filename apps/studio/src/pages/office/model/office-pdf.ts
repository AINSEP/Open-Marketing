import { initialPdfView, type PdfBridge, type PdfViewState, type PdfViewChanges } from '@jini-ai/office/pdf';
import { z } from 'zod';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { pdfUiSlots } from '../ui/PdfUiSlots.js';
import { officePageAsset } from './office-assets.js';
import { mirrorPageButtons } from './office-header.js';
import { forgetOpenFile } from './office-tabs.hooks.js';
import { librarySignals, listLibraryFiles, uploadLibraryFiles } from './office-library.js';
import {
    downloadOfficeFile, failure, openOfficeRecord, readOfficePiece, runOfficeTool,
    type PieceAdapter, type PieceConnection, type PieceScope,
} from './office-piece.js';

const pdfResult = z.object({ libraryId: z.string(), name: z.string(), path: z.string() });
const target = z.object({ id: z.string() });
/** Chat calls that can add, rename or remove a Library PDF. Page edits always save a new file. */
export const pdfListWrites = /^(?:.*__)?om_(?:pdf_(?!(?:list|inspect|extract|find_text)$)[a-z_]{1,40}|media_(?!(?:list|evidence)$)[a-z_]{1,40}|(?:doc|sheet|deck)_export)$/;

type LoadPdfPage = (options: { pdf: PdfBridge; library: { onChanged(input: { listener(): void }): () => void }; ui: unknown }) => Promise<PieceAdapter>;
type PdfChanges = Parameters<PdfBridge['view']>[0];

export async function connectPdf(connection: PieceConnection) {
    if (!officePageAsset({ assets: connection.page.assets, module: 'pdf/page' })) {
        throw failure({ code: 'missing-capability', message: 'The Office fragment does not declare the PDF page.' });
    }
    // The published PDF bundle imports bare React specifiers. Studio's build binds those
    // specifiers to the same React instance as the host-supplied controls.
    const { loadPdfPage } = await import('@jini-ai/agent-plugins/office/pdf') as { loadPdfPage: LoadPdfPage };
    return {
        invoke: async () => undefined,
        async mount(scope: PieceScope) {
            await import('@jini-ai/office/pdf/styles.css');
            const changed = librarySignals();
            const ports = pdfPorts({ ...connection, signal: scope.signal, scope, changed });
            const page = await loadPdfPage(ports);
            const open = z.function({ input: [z.string(), z.string(), z.object({ id: z.string().optional(), ref: z.string().optional() }).optional()] })
                .implement((_piece, view, params) => openOfficeRecord({ piece: 'pdf', ref: params?.id ?? params?.ref, view }));
            const release = await page.mount({ ...scope, open });
            const unmirror = scope.route.view === 'list' || !connection.onHeader ? undefined
                : mirrorPageButtons({ root: scope.root, signal: scope.signal, publish: connection.onHeader, buttons: pdfButtons,
                    title: () => scope.root.querySelector('.jini-office-pdfs-open-head h1')?.textContent ?? '' });
            const unwatch = watchChatWrites({ session: connection.session, changes: pdfListWrites, refresh: changed.emit });
            return () => { unmirror?.(); unwatch(); if (typeof release === 'function') release(); };
        },
    };
}

/** The open PDF's own buttons. Jini labels them in words that differ by language, so they are known by their icons. */
const pdfButtons = [
    { id: 'rename', icon: 'pencil', selector: '.jini-office-pdfs-tools button:has(.ri-edit-line)', group: 'icons' },
    { id: 'download', icon: 'download', selector: '.jini-office-pdfs-tools button:has(.ri-download-2-line)', group: 'icons' },
    { id: 'trash', icon: 'trash', selector: '.jini-office-pdfs-tools button:has(.ri-delete-bin-line)', group: 'menu' },
] as const;

/** Page counts survive leaving the page; library ids are unique and a file's pages never change. */
const countedPages = new Map<string, number>();

function pdfPorts({ changed, ...connection }: PieceConnection & { scope: PieceScope; changed: ReturnType<typeof librarySignals> }) {
    const viewChanged = librarySignals();
    const state = { current: initialPdfView };
    const counts = pdfPageCounts({
        inspect: ({ id }) => readOfficePiece({ ...connection, name: 'pdf.inspect', input: { id } }),
        counted: changed.emit, signal: connection.signal, known: countedPages,
    });
    const pdf = pdfBridge({ connection, changed, viewChanged, state, counts });
    return { pdf, library: { onChanged: changed.listen }, ui: {
        ...pdfUiSlots(connection.scope),
        bindPdfViewer: ({ bridge }: { bridge: PdfBridge }) => ({
            open: async (input: Parameters<Awaited<ReturnType<typeof pdfViewer>>['open']>[0]) => (await pdfViewer({ bridge })).open(input),
        }),
        readPdfView: z.function({ input: [z.string()] }).implementAsync(async id => pdf.viewState({ id })),
        ...pdfToolTransport({ connection, bridge: pdf, changed }),
    } };
}

async function pdfViewer({ bridge }: { bridge: PdfBridge }) {
    const [{ createBrowserPdf }, { default: Worker }] = await Promise.all([
        import('@jini-ai/office/pdf/pdfjs-browser'), import('@jini-ai/office/pdf/worker?worker'),
    ]);
    return createBrowserPdf({ createWorker: () => new Worker(), loadAsset: bridge.loadAsset });
}

function unavailable() {
    return Promise.reject(failure({ code: 'missing-capability', message: 'This PDF action has no workspace-safe Jini binding in Open Marketing.' }));
}

function pdfBridge({ connection, changed, viewChanged, state, counts }: { connection: PieceConnection & { scope: PieceScope };
    changed: ReturnType<typeof librarySignals>; viewChanged: ReturnType<typeof librarySignals>; state: { current: PdfViewState }; counts: ReturnType<typeof pdfPageCounts> }): PdfBridge {
    return {
        open: async ({ id }) => openOfficeRecord({ piece: 'pdf', ref: id }),
        list: async () => counts.fill({ files: await libraryPdfs(connection) }),
        read: async ({ id }) => {
            const [data, inspection] = await Promise.all([
                readOfficePiece({ ...connection, name: 'pdf.read', input: { id } }),
                readOfficePiece({ ...connection, name: 'pdf.inspect', input: { id } }),
            ]);
            return { bytes: data as Uint8Array, inspection: inspection as Awaited<ReturnType<PdfBridge['read']>>['inspection'] };
        },
        preview: async input => ({ kind: 'ok', value: await readOfficePiece({ ...connection, name: 'pdf.preview', input }) as Uint8Array }),
        loadAsset: async input => await readOfficePiece({ ...connection, name: 'pdf.viewerAsset', input: { ...input } }) as Uint8Array,
        onChanged: changed.listen,
        onViewChanged: viewChanged.listen,
        viewState: async () => state.current,
        view: async ({ id: _id, ...changes }) => {
            state.current = nextPdfView({ previous: state.current, changes });
            viewChanged.emit();
            return state.current;
        },
        find: async input => await readOfficePiece({ ...connection, name: 'pdf.find', input: { id: input.id, query: input.query, pages: input.pages } }) as Awaited<ReturnType<PdfBridge['find']>>,
        import: async () => [],
        // Required by Jini's port. PdfUiSlots leaves the share toggle out: the assistant already reads every Library PDF.
        share: async () => undefined,
        rename: input => renamePdf({ connection, changed, ...input }),
        save: unavailable,
        startSigning: unavailable,
        signing: { state: async () => ({ draft: { revision: 0, fields: [], appearances: {} }, saved: null }),
            detect: unavailable, update: unavailable, adopt: unavailable, finish: unavailable },
    };
}

/**
 * The viewer state after `changes`. The signing panel opens the form fields instead, because Open Marketing cannot
 * sign yet. TODO: replace with Jini's "signing off" setting (planned for 0.7.47).
 */
export function nextPdfView({ previous, changes }: { previous: PdfViewState; changes: PdfViewChanges }): PdfViewState {
    const next = { ...previous, ...changes, pageNavigation: previous.pageNavigation + (changes.page === undefined ? 0 : 1) };
    return next.panel === 'sign' ? { ...next, panel: 'fields' } : next;
}

const renamedMedia = z.object({ createdAt: z.string() });

/** The Library refuses these as a document title, in words that do not say which part of the name is wrong. */
function documentTitle({ name }: { name: string }) {
    const title = name.trim().replace(/\.pdf$/iu, '').trim();
    if (!title) throw failure({ code: 'invalid-data', message: 'Enter a name for this PDF.' });
    if (title.length > 240 || /[\\/\p{Cc}]/u.test(title)) {
        throw failure({ code: 'invalid-data', message: "PDF names can't include / or \\ and can be at most 240 characters." });
    }
    return title;
}

/** Sends the title alone: the Library keeps the fields left out, and no lookup can miss a PDF that is in no folder. */
export async function renamePdf({ connection, changed, id, name }: {
    connection: Pick<PieceConnection, 'api' | 'runtime' | 'signal'>; changed: { emit(): void }; id: string; name: string;
}) {
    const title = documentTitle({ name });
    const saved = renamedMedia.parse(await runOfficeTool({ ...connection, name: 'om_media_update_details', input: { assetId: id, details: { title } } }));
    changed.emit();
    return { id, name: title + '.pdf', created: saved.createdAt, status: 'local' as const, pages: null, signing: { fields: 0, pending: 0 } };
}

const pageCount = z.object({ pageCount: z.number().int().positive() });

/**
 * Library listings carry no page count, so each PDF is inspected once, a few at a time, after the list is shown.
 * Counts are kept by id because page edits always save a new file, so `known` can outlive one page mount.
 * A PDF that can't be read stays unknown until the next mount. The list is refreshed once, when all are
 * counted: each refresh reads the whole Library again.
 */
export function pdfPageCounts({ inspect, counted, signal, known = new Map() }: {
    inspect(input: { id: string }): Promise<unknown>; counted(): void; signal: AbortSignal; known?: Map<string, number>;
}) {
    const tried = new Set<string>();
    const count = async ({ id }: { id: string }) => {
        const result = pageCount.safeParse(await inspect({ id }).catch(() => { /* A failed inspection leaves page count unknown. */ return undefined; }));
        if (result.success) known.set(id, result.data.pageCount);
        return result.success;
    };
    const countAll = async ({ files }: { files: { id: string }[] }) => {
        let found = false;
        for (let start = 0; start < files.length && !signal.aborted; start += 4) {
            const batch = await Promise.all(files.slice(start, start + 4).map(count));
            found ||= batch.includes(true);
        }
        if (found && !signal.aborted) counted();
    };
    return {
        fill<File extends { id: string; pages: number | null }>({ files }: { files: File[] }): File[] {
            const missing = files.filter(({ id }) => !known.has(id) && !tried.has(id));
            for (const { id } of missing) tried.add(id);
            void countAll({ files: missing });
            return files.map(file => ({ ...file, pages: known.get(file.id) ?? file.pages }));
        },
    };
}

async function libraryPdfs(connection: PieceConnection): Promise<Awaited<ReturnType<PdfBridge['list']>>> {
    const files = await listLibraryFiles({ connection, kind: 'pdf' });
    return files.map(item => ({ ...item, status: 'local' as const, pages: null, signing: { fields: 0, pending: 0 } }));
}

export function pdfPageTool({ command, input }: { command: string; input: unknown }) {
    if (command === 'pdf.rotate_pages') return { name: 'om_pdf_rotate_pages' as const, input };
    if (command === 'pdf.reorder_pages') {
        const { id, order } = target.extend({ order: z.array(z.number().int().positive()) }).parse(input);
        return { name: 'om_pdf_reorder_pages' as const, input: { id, pages: order } };
    }
    return undefined;
}

function pdfToolTransport({ connection, bridge, changed }: { connection: PieceConnection & { scope: PieceScope }; bridge: PdfBridge; changed: ReturnType<typeof librarySignals> }) {
    const run = ({ name, input }: Pick<Parameters<typeof runOfficeTool>[0], 'name' | 'input'>) => runOfficeTool({ ...connection, name, input });
    const receive = async ({ files }: { files: File[] }) => {
        const refs = await uploadLibraryFiles({ connection, files });
        changed.emit();
        return refs;
    };
    const invoke = z.function({ input: [z.string(), z.unknown()] }).implementAsync(async (command, input) => {
        const page = pdfPageTool({ command, input });
        if (page) {
            const file = pdfResult.parse(await run(page));
            openOfficeRecord({ piece: 'pdf', ref: file.libraryId });
            return;
        }
        if (command === 'pdf.set_view') return bridge.view(input as PdfChanges);
        if (command === 'pdf.observe_page') return bridge.viewState(target.parse(input));
        if (command === 'pdf.fill') {
            const { fileId, values } = z.object({ fileId: z.string(), values: z.record(z.string(), z.unknown()) }).parse(input);
            const file = pdfResult.parse(await run({ name: 'om_pdf_fill', input: { id: fileId, values } }));
            changed.emit();
            return { kind: 'ok', value: { drafts: [{ id: file.libraryId, name: file.name }] } };
        }
        return unavailable();
    });
    return {
        invoke,
        dropLibraryFiles: z.function({ input: [z.unknown(), z.array(z.instanceof(File))] })
            .implementAsync(async (_library, files) => ({ imported: (await receive({ files })).length })),
        pickPdfs: async () => {
            const files = await choosePdfs({ root: connection.scope.root, signal: connection.signal });
            const added = await receive({ files });
            return added.map(({ path, name }) => ({ id: path, name, status: 'local' as const }));
        },
        renamePdf: bridge.rename,
        sharePdf: bridge.share,
        exportLibraryFile: z.function({ input: [z.string()] }).implementAsync(async id => {
            const file = (await libraryPdfs(connection)).find(entry => entry.id === id);
            if (!file) throw failure({ code: 'not-found', message: 'This PDF is unavailable in the Library.' });
            downloadOfficeFile({ root: connection.scope.root, file: { name: file.name, path: '/api/media/' + id + '/content' } });
            return true;
        }),
        trashLibraryFile: z.function({ input: [z.string()] }).implementAsync(async id => {
            await run({ name: 'om_media_trash', input: { assetId: id } });
            forgetOpenFile({ piece: 'pdf', ref: id });
            changed.emit();
        }),
    };
}

function choosePdfs({ root, signal }: { root: HTMLElement; signal: AbortSignal }): Promise<File[]> {
    const input = root.ownerDocument.createElement('input');
    input.type = 'file';
    input.accept = 'application/pdf,.pdf';
    input.multiple = true;
    return new Promise(resolve => {
        const finish = () => {
            signal.removeEventListener('abort', finish);
            resolve(Array.from(input.files ?? []));
        };
        input.addEventListener('change', finish, { once: true });
        input.addEventListener('cancel', finish, { once: true });
        signal.addEventListener('abort', finish, { once: true });
        input.click();
    });
}
