import { access } from 'node:fs/promises';
import { join } from 'node:path';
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
    const asset = libraryValue(await media.uploadAttachment({ context, bytes: file.bytes, filename: file.name, contentTypes: ['image/png'],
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
    return access(path).then(() => true, () => false);
}
