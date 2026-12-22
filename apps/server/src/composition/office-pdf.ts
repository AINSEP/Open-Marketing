import type { OfficeFile } from '@jini-ai/office/export';
import { createPdf, type PdfApi, type PdfBytes, type PdfResult } from '@jini-ai/office/pdf';
import { OfficeError } from '@jini-ai/office/storage';
import { idSchema, type CallContext } from '@open-marketing/contracts';
import { z } from 'zod';
import { serviceDefinition } from '../om-tools/service-definition.js';
import { officeToolAttempt } from './office-doc-tools.js';
import type { bindOfficeLibrary, listOfficeLibrary } from './office-files.js';

const target = z.strictObject({ id: idSchema.describe('PDF Library ID from om_pdf_list.') });
const page = z.number().int().positive();
const selection = target.extend({ pages: z.array(page).min(1).max(500) });
type Library = ReturnType<typeof bindOfficeLibrary> & {
    listPdfs(input: { context: CallContext; cursor?: string }): ReturnType<ReturnType<typeof listOfficeLibrary>>;
};

export function officePdfTools({ library }: { library: Library }) {
    let api: ReturnType<typeof pdfApi> | undefined;
    const getApi = () => api ??= pdfApi().catch((error: unknown) => { api = undefined; throw error; });

    function define<T>(tool: { name: string; capability: string; schema: z.ZodType<T>; policy: 'read' | 'write';
        work(input: { value: T; context: CallContext; signal?: AbortSignal }): Promise<unknown> }) {
        return serviceDefinition({ ...tool, name: 'om_pdf_' + tool.name,
            invoke: input => officeToolAttempt({ work: () => tool.work(input) }) });
    }

    function edit<T extends { id: string }>(tool: { name: string; capability: string; schema: z.ZodType<T>;
        apply(input: { api: PdfApi; file: OfficeFile; value: T }): Promise<PdfResult<Uint8Array>> }) {
        return define({ ...tool, policy: 'write', work: async ({ context, value, signal }) => {
            const file = await readPdf({ library, context, id: value.id });
            const bytes = pdfValue({ result: await tool.apply({ api: await getApi(), file, value }) });
            signal?.throwIfAborted();
            return library.save({ context, signal, file: { ...file, bytes } });
        } });
    }

    return [
        define({ name: 'list', policy: 'read', capability: 'List PDFs in the current workspace Library',
            schema: z.strictObject({ cursor: idSchema.optional() }), work: ({ context, value }) => library.listPdfs({ context, ...value }) }),
        define({ name: 'inspect', policy: 'read', capability: 'Inspect a Library PDF for page count, metadata and fillable form fields',
            schema: target.extend({ offset: z.number().int().nonnegative().default(0) }),
            work: async ({ context, value }) => inspectPdf({ api: await getApi(), file: await readPdf({ library, context, id: value.id }), offset: value.offset }) }),
        define({ name: 'extract', policy: 'read', capability: 'Read one page of selectable text from a Library PDF',
            schema: target.extend({ page, offset: z.number().int().nonnegative().default(0) }),
            work: async ({ context, value }) => {
                const file = await readPdf({ library, context, id: value.id });
                return extractPage({ api: await getApi(), file, page: value.page, offset: value.offset });
            } }),
        edit({ name: 'rotate_pages', capability: 'Save a PDF copy with selected one-based pages rotated',
            schema: selection.extend({ degrees: z.union([z.literal(90), z.literal(180), z.literal(270), z.literal(-90), z.literal(-180), z.literal(-270)]) }),
            apply: ({ api, file, value }) => api.rotate({ bytes: file.bytes, pages: value.pages, degrees: value.degrees }) }),
        edit({ name: 'reorder_pages', capability: 'Save a PDF copy with pages in the requested one-based order', schema: selection,
            apply: ({ api, file, value }) => api.reorder({ bytes: file.bytes, pages: value.pages }) }),
        edit({ name: 'remove_pages', capability: 'Save a PDF copy with selected one-based pages omitted', schema: selection,
            apply: ({ api, file, value }) => api.deletePages({ bytes: file.bytes, pages: value.pages }) }),
        edit({ name: 'fill', capability: 'Save a PDF copy with AcroForm fields filled',
            schema: target.extend({ values: z.record(z.string(), z.union([z.string(), z.boolean(), z.array(z.string()), z.null()])) }),
            apply: ({ api, file, value }) => api.fillForm({ bytes: file.bytes, values: value.values }) }),
    ];
}

async function readPdf({ library, context, id }: { library: Library; context: CallContext; id: string }) {
    const file = await library.read({ context, reference: id });
    if (file.mimeType !== 'application/pdf') throw new OfficeError('bad-format', 'Choose a PDF from the Library.');
    return file;
}

async function pdfApi() {
    const [{ createPdfLibEdits }, { openPdfViewer }] = await Promise.all([
        import('@jini-ai/office/pdf/pdf-lib'), import('@jini-ai/file-processor/read/pdf'),
    ]);
    const run = async <T>({ input, work }: { input: PdfBytes;
        work(viewer: Extract<Awaited<ReturnType<typeof openPdfViewer>>, { kind: 'ok' }>['value']): Promise<T> }): Promise<PdfResult<T>> => {
        const opened = await openPdfViewer(input);
        if (opened.kind !== 'ok') return { kind: 'error', message: opened.message };
        try {
            return { kind: 'ok', value: await work(opened.value) };
        } finally {
            await opened.value.close();
        }
    };
    return createPdf({ edits: createPdfLibEdits({}), text: {
        profile: input => run({ input, work: viewer => viewer.profile() }),
        extractText: input => run({ input, work: async viewer => {
            const result = await viewer.extractText({ pages: input.pages });
            if (result.kind !== 'ok') throw new OfficeError('bad-format', result.message);
            return result.value;
        } }),
    } });
}

function pdfValue<T>({ result }: { result: PdfResult<T> }): T {
    if (result.kind !== 'ok') throw new OfficeError('bad-format', result.message);
    return result.value;
}

async function inspectPdf({ api, file, offset }: { api: PdfApi; file: OfficeFile; offset: number }) {
    const { fields, pageCount, encrypted, signed, hasTextLayer } = pdfValue({ result: await api.inspect(file) });
    const size = Math.min(fields.length, offset + 25);
    const items = fields.slice(offset, size).map(field => ({ name: field.name, type: field.type }));
    return { pageCount, encrypted, signed, hasTextLayer, fields: items, nextOffset: size < fields.length ? size : undefined };
}

async function extractPage({ api, file, page, offset }: { api: PdfApi; file: OfficeFile; page: number; offset: number }) {
    const pages = pdfValue({ result: await api.extractText({ bytes: file.bytes, pages: [page] }) });
    const text = pages[0]?.text ?? '';
    const next = Math.min(text.length, offset + 10_000);
    return { page, text: text.slice(offset, next), nextOffset: next < text.length ? next : undefined,
        nextPage: next === text.length ? page + 1 : undefined };
}

export function bindOfficePdfReads({ library }: { library: Library }) {
    let api: ReturnType<typeof pdfApi> | undefined;
    const getApi = () => api ??= pdfApi().catch((error: unknown) => { api = undefined; throw error; });
    const asset = z.strictObject({ kind: z.enum(['cMapUrl', 'standardFontDataUrl', 'wasmUrl']), filename: z.string().max(128) });
    const preview = target.extend({ values: z.record(z.string(), z.union([z.string(), z.boolean(), z.array(z.string()), z.null()])).optional() });
    return (command: { id: string; value: unknown; context: CallContext }) => officeToolAttempt({ work: async () => {
        if (command.id === 'pdf.viewerAsset') {
            const { readPdfViewerAsset } = await import('@jini-ai/office/pdf/pdfjs-node');
            return readPdfViewerAsset(asset.parse(command.value));
        }
        const { id, values } = preview.parse(command.value);
        const file = await readPdf({ library, context: command.context, id });
        if (command.id === 'pdf.read') return file.bytes;
        const engine = await getApi();
        if (command.id === 'pdf.inspect') return engine.inspect(file);
        if (command.id === 'pdf.preview') return pdfValue({ result: await engine.fillForm({ bytes: file.bytes, values: values ?? {} }) });
        throw new OfficeError('missing-capability', 'The PDF read command is unavailable.');
    } });
}
