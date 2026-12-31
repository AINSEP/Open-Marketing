import { access } from 'node:fs/promises';
import { join } from 'node:path';
import type { OfficeFile } from '@jini-ai/office/export';
import type { DocExport, DocSnapshot } from '@jini-ai/office/docs';
import { pointsFrom, type ChartSource } from '@jini-ai/office/slides';
import type { registerSlidesTools } from '@jini-ai/office/slides/tools';
import { OfficeError } from '@jini-ai/office/storage';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { ChatMedia } from './catalog.js';

type SlidePorts = Pick<Parameters<typeof registerSlidesTools>[0], 'assets' | 'documents' | 'exportFile' | 'renderer'>;
type SlideExport = Parameters<SlidePorts['exportFile']>[0];
type OpenCapture = ReturnType<typeof import('@jini-ai/office/slides/capture').createBrowserSlideCapture>;
export type OfficeFiles = { slides(required: { context(): CallContext }): SlidePorts };
const assetMaxBytes = 12 * 1024 * 1024;
const sheetFormats = { csv: 'csv', tsv: 'csv', xlsx: 'xlsx' } as const;

/** Connect Jini's slide rendering and export to the workspace Library.
 * Styling, spreadsheet and PowerPoint modules are large, so each one loads when it is first used.
 * @example const files = bindOfficeFiles({ media, openCapture: openChromeCapture({ env: process.env, platform: process.platform }) });
 * @complexity One Library read per image or chart; an export captures each slide once.
 */
export function bindOfficeFiles(required: { media: Pick<ChatMedia, 'readPublishedAttachment' | 'uploadAttachment'>; openCapture: OpenCapture }): OfficeFiles {
    async function read(input: { context: CallContext; reference: string }) {
        const assetId = input.reference.replace(/^LIB:/, '');
        const { asset, bytes } = libraryValue(await required.media.readPublishedAttachment({ context: input.context, assetId, maxBytes: assetMaxBytes }));
        return { name: asset.record.originalFilename ?? input.reference, bytes };
    }
    return { slides: ({ context }) => {
        const assets: SlidePorts['assets'] = {
            image: async reference => (await read({ context: context(), reference })).bytes,
            chart: async source => chartData({ source, file: await read({ context: context(), reference: source.reference }) }),
        };
        return {
            assets,
            documents: async (...slide) => {
                const { createSlideDocuments, compileSlideCss } = await import('@jini-ai/office/slides/html');
                return createSlideDocuments({ assets, compileCss: compileSlideCss })(...slide);
            },
            renderer: { capture: async (...input) => (await slideRenderer(required)).capture(...input), render: async (...input) => (await slideRenderer(required)).render(...input) },
            exportFile: (file, { signal }) => saveExport({ media: required.media, context: context(), file, signal }),
        };
    } };
}

async function slideRenderer({ openCapture }: { openCapture: OpenCapture }) {
    const { createSlideRenderer } = await import('@jini-ai/office/slides/pptx');
    return createSlideRenderer({ open: openCapture });
}

/** Read the chart's range from a CSV, TSV or Excel file. Jini reports a missing sheet or a cell that is not a number. */
async function chartData({ source, file }: { source: ChartSource; file: { name: string; bytes: Uint8Array } }) {
    const format = sheetFormats[file.name.split('.').at(-1)?.toLowerCase() as keyof typeof sheetFormats];
    if (!format) throw new OfficeError('bad-format', 'A slide chart needs a CSV, TSV or XLSX file from the Library, but ' + file.name + ' is not one.');
    const [{ createNodeSheetCodec }, { detectCsvDelimiter }, { readXlsx }, { xlsxExporter }] = await Promise.all([
        import('@jini-ai/office/spreadsheets/xlsx'), import('@jini-ai/file-processor/csv-dialect'),
        import('@jini-ai/file-processor/read/xlsx'), import('@jini-ai/file-processor/write/xlsx')]);
    const sheets = await createNodeSheetCodec({ readXlsx, writeXlsx: xlsxExporter.write, detectCsvDelimiter }).open({ format, bytes: file.bytes });
    const sheet = sheets.find(({ name }) => name === source.worksheet);
    if (!sheet) throw new OfficeError('invalid-range', file.name + ' has no sheet named ' + source.worksheet + '. Use one of: ' + sheets.map(({ name }) => name).join(', ') + '.');
    return pointsFrom(sheet, source);
}

async function saveExport({ media, context, file, signal }: { media: Pick<ChatMedia, 'uploadAttachment'>; context: CallContext; file: SlideExport; signal?: AbortSignal }) {
    // Empty text exports need a final line break so the Library has a nonempty file to store.
    const blankText = !file.bytes.length && /^text\/(?:csv|markdown)(?:;|$)/iu.test(file.mime);
    const bytes = blankText ? new TextEncoder().encode('\n') : file.bytes;
    const asset = libraryValue(await media.uploadAttachment({ context, bytes, filename: file.name, contentTypes: ['image/png'],
        kind: file.mime.startsWith('image/') ? 'media' : 'document' }, { signal }));
    const { id } = asset.record;
    return { libraryId: id, name: file.name, reference: 'LIB:' + id, path: '/api/media/' + encodeURIComponent(id) + '/content' };
}

function libraryValue<T>(result: Outcome<T>): T {
    if (result.ok) return result.value;
    throw new OfficeError(result.error.code === 'cancelled' ? 'cancelled' : 'io-failed', result.error.message);
}

/** Open the installed Google Chrome, which draws the slides for PDF, PowerPoint and PNG export.
 * TODO(office-electron-capture): the desktop app can draw them in its own window instead.
 */
export function openChromeCapture(required: { env: Readonly<Record<string, string | undefined>>; platform: string;
    exists?(input: { path: string }): Promise<boolean> }): OpenCapture {
    return async input => {
        const executablePath = await findChrome({ exists: fileExists, ...required });
        if (!executablePath) throw new OfficeError('missing-capability', 'Exporting slides needs Google Chrome, and it was not found on this computer. Install it from https://www.google.com/chrome and export again.');
        const { createBrowserSlideCapture } = await import('@jini-ai/office/slides/capture');
        return createBrowserSlideCapture(executablePath)(input);
    };
}

async function findChrome(required: { env: Readonly<Record<string, string | undefined>>; platform: string; exists(input: { path: string }): Promise<boolean> }): Promise<string | undefined> {
    for (const path of chromePaths(required)) if (await required.exists({ path })) return path;
    return undefined;
}

function chromePaths({ env, platform }: { env: Readonly<Record<string, string | undefined>>; platform: string }): string[] {
    if (platform === 'darwin') {
        const app = 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
        return ['/' + app, ...(env.HOME ? [join(env.HOME, app)] : [])];
    }
    if (platform === 'win32') return [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].flatMap(root => root ? [join(root, 'Google/Chrome/Application/chrome.exe')] : []);
    return ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium'];
}

function fileExists({ path }: { path: string }): Promise<boolean> {
    return access(path).then(() => true, () => { /* This is a presence probe. Unreadable files are treated as unavailable. */ return false; });
}

export function bindOfficeLibrary({ media }: Pick<Parameters<typeof bindOfficeFiles>[0], 'media'>) {
    return {
        async read({ context, reference }: { context: CallContext; reference: string }): Promise<OfficeFile> {
            const assetId = reference.replace(/^LIB:/, '');
            const { asset, bytes } = libraryValue(await media.readPublishedAttachment({ context, assetId, maxBytes: assetMaxBytes }));
            return { name: libraryName(asset.record) || reference, mimeType: asset.record.source.contentType ?? 'application/octet-stream', bytes };
        },
        save: ({ context, signal, file }: { context: CallContext; signal?: AbortSignal; file: OfficeFile }) =>
            saveExport({ media, context, signal, file: { ...file, mime: file.mimeType } }),
    };
}

export type OfficeDocumentFiles = ReturnType<typeof bindOfficeDocumentFiles>;

export function bindOfficeDocumentFiles(required: Pick<Parameters<typeof bindOfficeFiles>[0], 'media'> & ChromeEnvironment) {
    const library = bindOfficeLibrary(required);
    return {
        async importWord({ context, reference, signal }: { context: CallContext; reference: string; signal?: AbortSignal }) {
            const codec = await documentWordCodec();
            return codec.importWord(await library.read({ context, reference }), signal);
        },
        async exportDocument({ context, doc, format, signal }: { context: CallContext; doc: DocSnapshot; format: DocExport['format']; signal?: AbortSignal }) {
            // Jini calls this port with the bare Library ID from the document.
            const loadImage: DocumentImageLoader = async assetId => {
                const result = await required.media.readPublishedAttachment({ context, assetId, maxBytes: assetMaxBytes }, { signal });
                // Jini retains the picture label if its Library asset is no longer available.
                if (!result.ok && result.error.code !== 'cancelled') return undefined;
                const { asset, bytes } = libraryValue(result);
                return 'data:' + asset.record.source.contentType + ';base64,' + Buffer.from(bytes).toString('base64');
            };
            const source = { html: doc.html, title: doc.title, signal, loadImage };
            const file = format === 'docx' ? await (await documentWordCodec()).exportDocx(source) : await printDocument({ ...source, format, chrome: required });
            return library.save({ context, file, signal });
        },
    };
}

async function documentWordCodec() {
    const [{ bindDocx }, { readDocxHtml, readWordText }, { docxExporter }] = await Promise.all([
        import('@jini-ai/office/docs/docx'), import('@jini-ai/file-processor/read/docx'), import('@jini-ai/file-processor/write/docx'),
    ]);
    return bindDocx({ readDocxHtml, readWordText, docxExporter });
}

type DocumentImageLoader = NonNullable<Parameters<Awaited<ReturnType<typeof documentWordCodec>>['exportDocx']>[0]['loadImage']>;

type ChromeEnvironment = { env: Readonly<Record<string, string | undefined>>; platform: string;
    exists?(input: { path: string }): Promise<boolean> };

async function printDocument({ html, title, format, signal, chrome, loadImage }: {
    loadImage: DocumentImageLoader;
    html: string; title: string; format: Exclude<DocExport['format'], 'docx'>; signal?: AbortSignal; chrome: ChromeEnvironment;
}) {
    const { bindPrint } = await import('@jini-ai/office/docs/print');
    const print = bindPrint({ pdfHtmlExporter: { write: async ({ document }) => {
        const web = await print({ ...document, signal }, 'html');
        return { mime: 'application/pdf', bytes: await chromePdf({ chrome, bytes: web.bytes, signal }) };
    } } });
    return print({ html, title, signal, loadImage }, format);
}

async function chromePdf({ chrome, bytes, signal }: { chrome: ChromeEnvironment; bytes: Uint8Array; signal?: AbortSignal }) {
    const executablePath = await findChrome({ exists: fileExists, ...chrome });
    if (!executablePath) throw new OfficeError('missing-capability', 'Exporting documents to PDF needs Google Chrome, and it was not found on this computer. Install it from https://www.google.com/chrome and export again.');
    signal?.throwIfAborted();
    const { chromium } = await import('playwright');
    const browser = await chromium.launch({ executablePath, timeout: 15_000 });
    const close = () => browser.close();
    signal?.addEventListener('abort', close, { once: true });
    try {
        signal?.throwIfAborted();
        const context = await browser.newContext({ javaScriptEnabled: false, serviceWorkers: 'block' });
        await context.route('**/*', route => route.abort());
        const page = await context.newPage();
        await page.setContent(new TextDecoder().decode(bytes), { timeout: 15_000 });
        return await page.pdf({ format: 'Letter', printBackground: true, preferCSSPageSize: true });
    } finally {
        signal?.removeEventListener('abort', close);
        await close();
    }
}

/** A rename changes the title, which holds a document's name without its extension; the stored filename keeps the extension. */
export function libraryName({ title, originalFilename }: { title: string; originalFilename?: string | null }): string {
    const extension = /\.[^./\\]+$/u.exec(originalFilename ?? '')?.[0] ?? '';
    if (!title) return originalFilename ?? '';
    return title.toLowerCase().endsWith(extension.toLowerCase()) ? title : title + extension;
}

/** Documents are picked by file name. Pictures are picked by their stored type: a generated one can have a title with no extension. */
export function listOfficeLibrary({ media }: { media: Pick<ReturnType<typeof import('./catalog.js').bindCatalogMedia>, 'listPublishedDocuments' | 'listPublishedImages'> }) {
    return async ({ context, pattern, cursor }: { context: CallContext; pattern: RegExp | 'image'; cursor?: string }) => {
        const records = pattern === 'image' ? await media.listPublishedImages({ context }) : await media.listPublishedDocuments({ context });
        const matches = records.flatMap(record => {
            const name = libraryName(record) || record.id;
            return pattern === 'image' || pattern.test(name) ? [{ id: record.id, name: name.slice(0, 256), created: record.createdAt }] : [];
        });
        const items = matches.filter(item => cursor === undefined || item.id > cursor).slice(0, 41);
        const more = items.length === 41;
        if (more) items.pop();
        return { items, cursor: more ? items.at(-1)!.id : null };
    };
}
