import { initialPdfView, type PdfBridge, type PdfViewState, type PdfViewChanges } from '@jini-ai/office/pdf';
import { z } from 'zod';
import { watchChatWrites } from '../../../shared/api/plugin-page.js';
import { pdfUiSlots } from '../ui/PdfUiSlots.js';
import { officePageAsset } from './office-assets.js';
import {
    downloadOfficeFile, failure, openOfficeRecord, readOfficePiece, requireValue, runOfficeTool,
    type PieceAdapter, type PieceConnection, type PieceScope,
} from './office-piece.js';

const pdfResult = z.object({ libraryId: z.string(), name: z.string(), path: z.string() });
const pdfList = z.object({ items: z.array(z.object({ id: z.string(), name: z.string(), created: z.string() })), cursor: z.string().nullable() });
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
            const changed = signals();
            const ports = pdfPorts({ ...connection, signal: scope.signal, scope, changed });
            const page = await loadPdfPage(ports);
            const open = z.function({ input: [z.string(), z.string(), z.object({ id: z.string().optional(), ref: z.string().optional() }).optional()] })
                .implement((_piece, view, params) => openOfficeRecord({ piece: 'pdf', ref: params?.id ?? params?.ref, view }));
            const release = await page.mount({ ...scope, open });
            const unwatch = watchChatWrites({ session: connection.session, changes: pdfListWrites, refresh: changed.emit });
            return () => { unwatch(); if (typeof release === 'function') release(); };
        },
    };
}

function pdfPorts({ changed, ...connection }: PieceConnection & { scope: PieceScope; changed: ReturnType<typeof signals> }) {
    const viewChanged = signals();
    const state = { current: initialPdfView };
    const counts = pdfPageCounts({
        inspect: ({ id }) => readOfficePiece({ ...connection, name: 'pdf.inspect', input: { id } }),
        counted: changed.emit, signal: connection.signal,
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

function signals() {
    const listeners = new Set<() => void>();
    return { listen: ({ listener }: { listener(): void }) => { listeners.add(listener); return () => { listeners.delete(listener); }; },
        emit: () => { for (const listener of listeners) listener(); } };
}

function unavailable() {
    return Promise.reject(failure({ code: 'missing-capability', message: 'This PDF action has no workspace-safe Jini binding in Open Marketing.' }));
}

function pdfBridge({ connection, changed, viewChanged, state, counts }: { connection: PieceConnection & { scope: PieceScope };
    changed: ReturnType<typeof signals>; viewChanged: ReturnType<typeof signals>; state: { current: PdfViewState }; counts: ReturnType<typeof pdfPageCounts> }): PdfBridge {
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
        // The assistant can already read every Library PDF, so there is nothing to switch on.
        share: async () => undefined,
        rename: input => renamePdf({ connection, changed, ...input }),
        save: unavailable,
        startSigning: unavailable,
        signing: { state: async () => ({ draft: { revision: 0, fields: [], appearances: {} }, saved: null }),
            detect: unavailable, update: unavailable, adopt: unavailable, finish: unavailable },
    };
}

function nextPdfView({ previous, changes }: { previous: PdfViewState; changes: PdfViewChanges }) {
    return { ...previous, ...changes, pageNavigation: previous.pageNavigation + (changes.page === undefined ? 0 : 1) };
}

async function renamePdf({ connection, changed, id, name }: { connection: PieceConnection; changed: ReturnType<typeof signals>; id: string; name: string }) {
    const item = await mediaItem({ connection, id });
    const title = name.trim().replace(/\.pdf$/iu, '');
    await runOfficeTool({ ...connection, name: 'om_media_update_details',
        input: { assetId: id, details: { title, alt: item.alt, caption: item.caption, credit: item.credit } } });
    changed.emit();
    return { id, name: title + '.pdf', created: item.createdAt, status: 'local' as const, pages: null, signing: { fields: 0, pending: 0 } };
}

/** The media update replaces every editorial field, so read the current ones first. */
async function mediaItem({ connection, id }: { connection: PieceConnection; id: string }) {
    const media = connection.api.media;
    if (!media) throw failure({ code: 'missing-capability', message: 'This Studio has no Library connection.' });
    let cursor: string | undefined;
    do {
        const page = requireValue({ result: await media.list({ status: 'active', cursor, signal: connection.signal }) });
        const item = page.items.find(entry => entry.id === id);
        if (item) return item;
        cursor = page.cursor ?? undefined;
    } while (cursor && !connection.signal.aborted);
    throw failure({ code: 'not-found', message: 'This PDF is unavailable in the Library.' });
}

const pageCount = z.object({ pageCount: z.number().int().positive() });

/**
 * Library listings carry no page count, so each PDF is inspected once, a few at a time, after the list is shown.
 * Counts are kept by id because page edits always save a new file. A PDF that can't be read stays unknown.
 */
export function pdfPageCounts({ inspect, counted, signal }: {
    inspect(input: { id: string }): Promise<unknown>; counted(): void; signal: AbortSignal;
}) {
    const known = new Map<string, number | null>();
    const count = async ({ id }: { id: string }) => {
        const result = pageCount.safeParse(await inspect({ id }).catch(() => undefined));
        if (result.success) known.set(id, result.data.pageCount);
        return result.success;
    };
    const countAll = async ({ files }: { files: { id: string }[] }) => {
        for (let start = 0; start < files.length && !signal.aborted; start += 4) {
            const found = await Promise.all(files.slice(start, start + 4).map(count));
            if (found.includes(true) && !signal.aborted) counted();
        }
    };
    return {
        fill<File extends { id: string; pages: number | null }>({ files }: { files: File[] }): File[] {
            const missing = files.filter(({ id }) => !known.has(id));
            for (const { id } of missing) known.set(id, null);
            void countAll({ files: missing });
            return files.map(file => ({ ...file, pages: known.get(file.id) ?? file.pages }));
        },
    };
}

async function libraryPdfs(connection: PieceConnection): Promise<Awaited<ReturnType<PdfBridge['list']>>> {
    const files: Awaited<ReturnType<PdfBridge['list']>> = [];
    let cursor: string | undefined;
    do {
        const listing = pdfList.parse(await readOfficePiece({ ...connection, name: 'office.library', input: { kind: 'pdf', cursor } }));
        for (const item of listing.items) files.push({ ...item, status: 'local', pages: null, signing: { fields: 0, pending: 0 } });
        cursor = listing.cursor ?? undefined;
    } while (cursor && !connection.signal.aborted);
    return files;
}

export function pdfPageTool({ command, input }: { command: string; input: unknown }) {
    if (command === 'pdf.rotate_pages') return { name: 'om_pdf_rotate_pages' as const, input };
    if (command === 'pdf.reorder_pages') {
        const { id, order } = target.extend({ order: z.array(z.number().int().positive()) }).parse(input);
        return { name: 'om_pdf_reorder_pages' as const, input: { id, pages: order } };
    }
    return undefined;
}

function pdfToolTransport({ connection, bridge, changed }: { connection: PieceConnection & { scope: PieceScope }; bridge: PdfBridge; changed: ReturnType<typeof signals> }) {
    const run = ({ name, input }: Pick<Parameters<typeof runOfficeTool>[0], 'name' | 'input'>) => runOfficeTool({ ...connection, name, input });
    const receive = async ({ files }: { files: File[] }) => {
        const upload = connection.api.attachments?.upload;
        if (!upload) throw failure({ code: 'missing-capability', message: 'This Studio has no Library upload connection.' });
        const refs = [];
        for (const file of files) refs.push(requireValue({ result: await upload({ file, signal: connection.signal }) }));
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
