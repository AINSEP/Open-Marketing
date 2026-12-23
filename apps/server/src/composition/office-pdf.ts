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
        define({ name: 'find_text', policy: 'read', capability: 'Find a word or phrase in a Library PDF and list the pages that contain it',
            schema: target.extend({ text: z.string().trim().min(1).max(200) }),
            work: async ({ context, value }) => {
                const file = await readPdf({ library, context, id: value.id });
                return findText({ api: await getApi(), file, text: value.text });
            } }),
        define({ name: 'merge', policy: 'write', capability: 'Combine PDFs from the Library, in the given order, into one new PDF',
            schema: z.strictObject({ ids: z.array(target.shape.id).min(2).max(20), name: z.string().trim().min(1).max(200).describe('Name for the new file.') }),
            work: async ({ context, value, signal }) => {
                const files = await Promise.all(value.ids.map(id => readPdf({ library, context, id })));
                const bytes = pdfValue({ result: await (await getApi()).merge({ files }) });
                return library.save({ context, signal, file: { name: baseName({ name: value.name }) + '.pdf', mimeType: 'application/pdf', bytes } });
            } }),
        define({ name: 'split', policy: 'write', capability: 'Save page ranges of a Library PDF as separate new PDFs',
            schema: target.extend({ ranges: z.array(z.strictObject({ start: page, end: page })).min(1).max(20)
                .describe('One-based page ranges, including both ends. Each range becomes one file.') }),
            work: async ({ context, value, signal }) => {
                const file = await readPdf({ library, context, id: value.id });
                const parts = pdfValue({ result: await (await getApi()).split({ bytes: file.bytes, ranges: value.ranges }) });
                const files = [];
                for (const [index, bytes] of parts.entries()) {
                    const { start, end } = value.ranges[index]!;
                    const name = baseName(file) + (start === end ? ' page ' + start : ' pages ' + start + '-' + end) + '.pdf';
                    files.push(await library.save({ context, signal, file: { name, mimeType: 'application/pdf', bytes } }));
                }
                return { files };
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
        const opened = await openPdfViewer(input).catch((error: unknown) => tooLarge({ error }));
        if (opened.kind !== 'ok') return { kind: 'error', message: opened.message };
        try {
            return { kind: 'ok', value: await work(opened.value) };
        } finally {
            await opened.value.close();
        }
    };
    return createPdf({ edits: createPdfLibEdits({}), text: {
        // Find needs where text sits on the page. The viewer reports it with the PDF.js that reads uploads, the only one to load.
        layout: input => run({ input, work: async viewer => {
            const pages = [];
            for (const page of input.pages ?? Array.from({ length: viewer.pageCount }, (_, index) => index + 1)) {
                pages.push(await viewer.layout({ page, includeRules: input.includeRules ?? true, forSigning: input.forSigning ?? false }));
            }
            return pages;
        } }),
        profile: input => run({ input, work: viewer => viewer.profile() }),
        extractText: input => run({ input, work: async viewer => {
            const result = await viewer.extractText({ pages: input.pages });
            if (result.kind !== 'ok') throw new OfficeError('bad-format', result.message);
            return result.value;
        } }),
    } });
}

/** The viewer throws for a file over its size limit. The owner is told why in plain words. */
function tooLarge({ error }: { error: unknown }) {
    if (!(error instanceof Error && 'code' in error && error.code === 'too_large')) throw error;
    return { kind: 'unsupported', message: 'This PDF is larger than 64 MB, which is too large to read or search.' } as const;
}

function pdfValue<T>({ result }: { result: PdfResult<T> }): T {
    if (result.kind !== 'ok') throw new OfficeError('bad-format', result.message);
    return result.value;
}

async function inspectPdf({ api, file, offset }: { api: PdfApi; file: OfficeFile; offset: number }) {
    const { fields, pageCount, encrypted, signed, hasTextLayer } = pdfValue({ result: await api.inspect(file) });
    const size = Math.min(fields.length, offset + 25);
    const items = fields.slice(offset, size).map(field => ({ name: field.name, type: field.type }));
    return { pageCount, encrypted, signed, hasTextLayer, fields: items, ...(size < fields.length ? { nextOffset: size } : {}) };
}

async function extractPage({ api, file, page, offset }: { api: PdfApi; file: OfficeFile; page: number; offset: number }) {
    const pages = pdfValue({ result: await api.extractText({ bytes: file.bytes, pages: [page] }) });
    const text = pages[0]?.text ?? '';
    const next = Math.min(text.length, offset + 10_000);
    return { page, text: text.slice(offset, next), ...(next < text.length ? { nextOffset: next } : { nextPage: page + 1 }) };
}

const maxMatches = 50;

function baseName({ name }: { name: string }) {
    return name.replace(/\.pdf$/iu, '');
}

/** The command takes a Library id of its own shape. The file is already read, so any well-formed one does. */
const loadedFile = '00000000-0000-4000-8000-000000000000';

/** Matches with their place on the page, for the viewer's highlights. Jini's own find command does the matching. */
export async function pageMatches({ api, file, query }: { api: PdfApi; file: OfficeFile; query: { query?: string; pages?: number[] } }) {
    const { registerPdfCommands, runPdfCommand } = await import('@jini-ai/office/pdf/tools');
    type Command = Parameters<typeof runPdfCommand>[0];
    const commands = new Map<string, Command>();
    const layout = async ({ pages, includeRules }: { pages?: number[]; includeRules?: boolean }) =>
        pdfValue({ result: await api.layout({ bytes: file.bytes, pages, includeRules }) });
    registerPdfCommands({
        registry: { register: (command: Command) => { commands.set(command.id, command); } },
        library: { entry: () => ({}), read: async () => file }, signing: { layout }, canAccess: () => true, changed: () => undefined,
    } as unknown as Parameters<typeof registerPdfCommands>[0]);
    const { output } = await runPdfCommand(commands.get('pdf.find_text')!, { id: loadedFile, ...query, includeLines: false }, { actor: 'user' });
    return output;
}

async function findText({ api, file, text }: { api: PdfApi; file: OfficeFile; text: string }) {
    const pages = pdfValue({ result: await api.extractText({ bytes: file.bytes }) });
    // PDF text breaks lines inside phrases, so any run of spaces matches any other.
    const words = text.split(/\s+/u).map(word => word.replace(/[\\^$.*+?()[\]{}|/-]/gu, '\\$&'));
    const pattern = new RegExp(words.join('\\s+'), 'giu');
    const matches = pages.flatMap(({ page, text: content }) => Array.from(content.matchAll(pattern), ({ 0: { length }, index }) =>
        ({ page, context: content.slice(Math.max(0, index - 80), index + length + 80).replace(/\s+/gu, ' ').trim() })));
    return { count: matches.length, pages: [...new Set(matches.map(({ page }) => page))].slice(0, 500), matches: matches.slice(0, maxMatches),
        ...(pages.some(({ text: content }) => content.trim()) ? {} : { message: 'This PDF has no selectable text, so it may be a scan.' }) };
}

export function bindOfficePdfReads({ library }: { library: Library }) {
    let api: ReturnType<typeof pdfApi> | undefined;
    const getApi = () => api ??= pdfApi().catch((error: unknown) => { api = undefined; throw error; });
    const asset = z.strictObject({ kind: z.enum(['cMapUrl', 'standardFontDataUrl', 'wasmUrl']), filename: z.string().max(128) });
    const search = target.extend({ query: z.string().trim().max(240).optional(), pages: z.array(z.number().int().positive()).min(1).max(1000).optional() });
    const preview = target.extend({ values: z.record(z.string(), z.union([z.string(), z.boolean(), z.array(z.string()), z.null()])).optional() });
    return (command: { id: string; value: unknown; context: CallContext }) => officeToolAttempt({ work: async () => {
        if (command.id === 'pdf.viewerAsset') {
            const { readPdfViewerAsset } = await import('@jini-ai/office/pdf/pdfjs-node');
            return readPdfViewerAsset(asset.parse(command.value));
        }
        if (command.id === 'pdf.find') {
            const { id, ...query } = search.parse(command.value);
            return pageMatches({ api: await getApi(), file: await readPdf({ library, context: command.context, id }), query });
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
