/** Slide decks end to end on OM's side: Jini's real slide tools and SQLite store, a stand-in Library and a
 * stand-in Chrome. No browser is started here; a real Chrome PDF needs its own check. */
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import { strFromU8, unzipSync } from 'fflate';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';
import { toolImageOutputSchema, type CallContext, type Outcome } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindOffice } from '../src/composition/office.js';
import { bindOfficeFiles, openChromeCapture } from '../src/composition/office-files.js';
import { loadBundledOffice } from '../src/composition/office-package.js';
import { bundledOffice } from '../src/composition/serve.js';
import { compactToolPicture } from '../src/composition/tool-picture.js';
import { handleOfficePageRequest, officeAssetPrefix, officeCommandPath, officeEntryPath } from '../src/inbound/office-page.js';
import { createPluginPage, type PluginPageReader } from '../src/inbound/plugin-page.js';
import { fitsToolOutput } from '../src/om-tool-schema.js';
import type { HttpRequest } from '../src/ports.js';
import { createFixture } from './boot-fixture.js';

type OpenCapture = ReturnType<typeof openChromeCapture>;
type Capture = Awaited<ReturnType<OpenCapture>>;
type FilesInput = Parameters<typeof bindOfficeFiles>[0];
type Outline = { id: string; revision: number; title: string; canUndo: boolean; designed: boolean; slides: { id: string; title: string; layout: string }[] };

const owner = (required: { ownerId: string; workspaceId: string }): CallContext => ({ scope: required,
    principal: { kind: 'owner', ownerId: required.ownerId }, correlationId: 'office-correlation', traceId: 'office-trace' });
const context = owner({ ownerId: 'office-owner', workspaceId: 'workspace-a' });
const otherWorkspace = owner({ ownerId: 'office-owner', workspaceId: 'workspace-b' });
const observer = { observe: vi.fn() };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const spendId = '11111111-1111-4111-8111-111111111111';
const spendCsv = 'Campaign,Spend (USD)\nSpring launch,1250\nRetargeting,430.5\n';
const chartSlide = { title: 'Spend by campaign', notes: 'Say which campaign cost most.', layout: 'chart',
    source: { reference: 'LIB:' + spendId, worksheet: 'Sheet1', range: 'A1:B3', headers: true } };
const reportDeck = { title: 'November report', style: { footer: '<p>Lumen Beauty</p>' }, slides: [
    { title: 'Leads rose 12%', layout: 'html', html: '<h1>Leads rose 12%</h1>', notes: 'Open with the result.' }, chartSlide] };

/** Stand-in Chrome: every printed page is a real one-page PDF, so Jini's merge and OM's PDF check both run. */
function captureFixture({ failure }: { failure?: Error } = {}) {
    const loaded: string[] = [];
    const close = vi.fn(async () => undefined);
    const openCapture: OpenCapture = async () => ({
        load: async html => { if (failure) throw failure; loaded.push(html); },
        captureScreenshot: async () => ({ mime: 'image/png', width: 1, height: 1, bytes: new Uint8Array(png) }),
        print: async () => {
            const page = await PDFDocument.create();
            page.addPage([960, 540]).drawText('Slide', { font: await page.embedFont(StandardFonts.Helvetica) });
            return page.save();
        },
        close,
    } satisfies Partial<Capture>) as unknown as Capture;
    return { openCapture, loaded, close };
}

/** Stand-in Library keyed by workspace, holding one spreadsheet and recording each saved export. */
function libraryFixture({ files }: { files: Record<string, { name: string; text: string }> }) {
    const uploads: { filename: string; kind?: string; bytes: Uint8Array; context: CallContext }[] = [];
    const media = {
        readPublishedAttachment: async (input: { context: CallContext; assetId: string }) => {
            const file = input.context.scope.workspaceId === context.scope.workspaceId ? files[input.assetId] : undefined;
            if (!file) return { ok: false, error: { code: 'invalid_input', message: 'Media asset not found', retryable: false } };
            return { ok: true, value: { asset: { record: { originalFilename: file.name } }, bytes: new TextEncoder().encode(file.text) } };
        },
        uploadAttachment: async (input: typeof uploads[number]) => {
            uploads.push(input);
            return { ok: true, value: { record: { id: '22222222-2222-4222-8222-' + String(uploads.length).padStart(12, '0') } } };
        },
    } as unknown as FilesInput['media'];
    return { media, uploads };
}

function officeFixture(required: { csv?: string; filename?: string; failure?: Error } = {}) {
    const native = new Database(':memory:');
    const { unit } = bindServerDatabase({ native, context, observer });
    const capture = captureFixture(required);
    const library = libraryFixture({ files: { [spendId]: { name: required.filename ?? 'spend.csv', text: required.csv ?? spendCsv } } });
    let id = 0;
    const office = bindOffice({ db: native, unit, ids: { next: () => 'office-' + ++id }, files: bindOfficeFiles({ media: library.media, openCapture: capture.openCapture }) });
    const tool = ({ name }: { name: string }) => {
        const found = office.definitions.find(definition => definition.name === name);
        if (!found) throw new Error('Missing ' + name);
        return found;
    };
    return { office, native, capture, library, tool,
        call: async (input: { name: string; input: unknown; context?: CallContext }) => tool(input).invoke({ context: input.context ?? context, input: input.input }) as Promise<Outcome<unknown>>,
        close: () => { native.close(); } };
}

function outline({ result }: { result: Outcome<unknown> }): Outline {
    if (!result.ok) throw new Error(result.error.message);
    return result.value as Outline;
}

/** Run one case on a fresh database and always close it. */
async function withOffice({ work, ...options }: { work(fixture: ReturnType<typeof officeFixture>): Promise<void> } & NonNullable<Parameters<typeof officeFixture>[0]>) {
    const fixture = officeFixture(options);
    try { await work(fixture); } finally { fixture.close(); }
}

describe('slide tools for the assistant', () => {
    it('offers Jini’s deck tools as om_deck_*, and only whole-deck deletion asks first', async () => withOffice({ work: async ({ office }) => {
        expect(Object.fromEntries(office.definitions.map(({ name, policy }) => [name, policy]))).toEqual({
            om_deck_list: 'read', om_deck_get: 'read', om_deck_create: 'write', om_deck_add_slide: 'write', om_deck_update_slide: 'write',
            om_deck_duplicate_slide: 'write', om_deck_move_slide: 'write', om_deck_move_to: 'write', om_deck_remove_slide: 'write',
            om_deck_rename: 'write', om_deck_set_style: 'write', om_deck_apply_theme: 'write', om_deck_undo: 'write', om_deck_capture: 'read', om_deck_export: 'write', om_deck_delete: 'destructive' });
        expect(office.definitions.filter(({ prepareReview }) => prepareReview).map(({ name }) => name)).toEqual(['om_deck_delete']);
        const add = office.definitions.find(({ name }) => name === 'om_deck_add_slide')!;
        expect(add.inputSchema).toMatchObject({ type: 'object', required: expect.arrayContaining(['id', 'revision', 'slide']) });
        expect(JSON.stringify(office.definitions.map(({ description, inputSchema }) => [description, inputSchema]))).not.toMatch(/\bdeck\.(?:create|get|list|export|undo)\b/);
    } }));

    it('creates, edits, undoes a removed slide and lists the deck', async () => withOffice({ work: async ({ call }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        expect(deck).toMatchObject({ title: 'November report', revision: 1, designed: true });
        expect(deck.slides.map(({ title, layout }) => [title, layout])).toEqual([['Leads rose 12%', 'html'], ['Spend by campaign', 'chart']]);
        const removed = outline({ result: await call({ name: 'om_deck_remove_slide', input: { id: deck.id, revision: 1, slideId: deck.slides[1]!.id } }) });
        expect(removed).toMatchObject({ revision: 2, canUndo: true });
        expect(removed.slides).toHaveLength(1);
        const restored = outline({ result: await call({ name: 'om_deck_undo', input: { id: deck.id, revision: 2 } }) });
        expect(restored.slides.map(({ id }) => id)).toEqual(deck.slides.map(({ id }) => id));
        expect(await call({ name: 'om_deck_list', input: { query: 'november' } })).toMatchObject({ ok: true, value: { decks: [{ id: deck.id, title: 'November report' }] } });
    } }));

    it('lets the Slides page, not the assistant, list earlier versions and restore one', async () => withOffice({ work: async ({ call, office }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        await call({ name: 'om_deck_rename', input: { id: deck.id, revision: 1, title: 'December report' } });
        const target = { id: deck.id, revision: 2 };
        expect(await office.run({ id: 'deck.history', actor: 'user', context, value: target }))
            .toMatchObject({ ok: true, value: [{ title: 'November report' }] });
        expect(await office.run({ id: 'deck.restore', actor: 'user', context, value: { ...target, version: 0 } }))
            .toMatchObject({ ok: true, value: { title: 'November report', revision: 3 } });
        expect(office.definitions.map(({ name }) => name)).not.toContain('om_deck_restore');
    } }));

    it('marks slide text for typing only in the editor’s preview', async () => withOffice({ work: async ({ call, office }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        const preview = async (input: { editable?: true; boxes?: true }) => {
            const result = await office.run({ id: 'deck.preview', actor: 'user', context, value: { id: deck.id, revision: 1, slideId: deck.slides[0]!.id, ...input } });
            if (!result.ok) throw new Error(result.error.message);
            return result.value as string;
        };
        // Jini takes `editable` as the renderer's fourth argument. Dropping it leaves HTML slides read-only.
        expect(await preview({ editable: true })).toContain('data-jini-text');
        expect(await preview({})).not.toContain('data-jini-text');
        // The same argument carries `boxes`, which marks each element so the editor can move and resize it.
        expect(await preview({ editable: true, boxes: true })).toContain('data-jini-box');
        expect(await preview({ editable: true })).not.toContain('data-jini-box');
    } }));

    it('refuses an edit made from an old revision and keeps the newer one', async () => withOffice({ work: async ({ call }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        await call({ name: 'om_deck_rename', input: { id: deck.id, revision: 1, title: 'December report' } });
        expect(await call({ name: 'om_deck_rename', input: { id: deck.id, revision: 1, title: 'Lost edit' } })).toMatchObject({ ok: false,
            error: { code: 'conflict', message: 'This deck changed. Load the latest revision before applying your edit.' } });
        expect(await call({ name: 'om_deck_get', input: { id: deck.id } })).toMatchObject({ ok: true, value: { title: 'December report', revision: 2 } });
    } }));

    it('keeps each workspace’s decks out of reach of the other', async () => withOffice({ work: async ({ call, office, tool }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        const slideId = deck.slides[0]!.id;
        const target = { id: deck.id, revision: 1 };
        const attempts = [['get', { id: deck.id }], ['add_slide', { ...target, slide: reportDeck.slides[0] }], ['update_slide', { ...target, slideId, patch: { title: 'Taken' } }],
            ['duplicate_slide', { ...target, slideId }], ['move_slide', { ...target, slideId, direction: 'down' }], ['move_to', { ...target, slideId, position: 2 }],
            ['remove_slide', { ...target, slideId }], ['rename', { ...target, title: 'Taken' }], ['set_style', { ...target, style: { footer: 'Taken' } }], ['apply_theme', { ...target, theme: 'fern' }],
            ['undo', target], ['capture', { ...target, slideId }], ['export', { ...target, format: 'pdf' }], ['delete', target]] as const;
        for (const [name, input] of attempts)
            expect(await call({ name: 'om_deck_' + name, input, context: otherWorkspace }), name).toMatchObject({ ok: false });
        expect(await tool({ name: 'om_deck_delete' }).prepareReview!({ context: otherWorkspace, input: target })).toMatchObject({ ok: false });
        expect(await call({ name: 'om_deck_list', input: {}, context: otherWorkspace })).toMatchObject({ ok: true, value: { decks: [] } });
        expect(await office.run({ id: 'deck.get', actor: 'user', context: otherWorkspace, value: { id: deck.id } })).toMatchObject({ ok: false });
        expect(await call({ name: 'om_deck_get', input: { id: deck.id } })).toMatchObject({ ok: true, value: { title: 'November report', revision: 1 } });
    } }));

    it('shows the assistant one drawn slide as a small JPEG', async () => withOffice({ work: async ({ call, capture }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        const slideId = deck.slides[0]!.id;
        const shot = await call({ name: 'om_deck_capture', input: { id: deck.id, revision: 1, slideId } });
        expect(shot).toMatchObject({ ok: true, value: { text: `Slide 1 of 2, ${slideId}, deck revision 1.` } });
        const { image } = toolImageOutputSchema.parse(shot.ok ? shot.value : undefined);
        expect(image.mimeType).toBe('image/jpeg');
        expect([...Buffer.from(image.data, 'base64').subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
        expect(capture.loaded.join('')).toContain('Leads rose 12%');
        expect(await call({ name: 'om_deck_capture', input: { id: deck.id, revision: 2, slideId } })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    } }));

    it('shrinks a detailed picture until it fits in a tool result', async () => {
        const noise = await sharp(randomBytes(960 * 540 * 3), { raw: { width: 960, height: 540, channels: 3 } }).png().toBuffer();
        const picture = await compactToolPicture({ content: [{ type: 'image', mimeType: 'image/png', data: noise.toString('base64') }, { type: 'text', text: 'Slide 1 of 1.' }] });
        expect(picture).toMatchObject({ ok: true, value: { text: 'Slide 1 of 1.' } });
        expect(fitsToolOutput({ value: picture.ok ? picture.value : undefined })).toBe(true);
    });

    it('names the deck on the delete card, then deletes only the revision the owner saw', async () => withOffice({ work: async ({ call, tool }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        // Jini's own command: it takes the deck ID, never the slug, and says so before any card.
        expect(tool({ name: 'om_deck_delete' }).description).toContain('Permanently delete a saved slide deck.');
        expect(await tool({ name: 'om_deck_delete' }).prepareReview!({ context, input: { id: 'november-report', revision: 1 } })).toMatchObject({ ok: false });
        const review = await tool({ name: 'om_deck_delete' }).prepareReview!({ context, input: { id: deck.id, revision: 1 } });
        expect(review.ok).toBe(true);
        expect(JSON.stringify(review)).toContain('Delete this slide deck permanently?');
        expect(JSON.stringify(review)).toContain('November report');
        await call({ name: 'om_deck_rename', input: { id: deck.id, revision: 1, title: 'December report' } });
        expect(await call({ name: 'om_deck_delete', input: { id: deck.id, revision: 1 } })).toMatchObject({ ok: false,
            error: { code: 'conflict', message: 'This deck changed. Load the latest revision before deleting it.' } });
        expect(await call({ name: 'om_deck_delete', input: { id: deck.id, revision: 2 } })).toEqual({ ok: true, value: { id: deck.id, deleted: true } });
        expect(await call({ name: 'om_deck_list', input: {} })).toMatchObject({ ok: true, value: { decks: [] } });
    } }));
});

describe('slide charts from Library spreadsheets', () => {
    const chart = ({ office, source = {}, from = context }: { office: ReturnType<typeof officeFixture>['office']; source?: Record<string, unknown>; from?: CallContext }) =>
        office.run({ id: 'deck.chart', actor: 'user', context: from, value: { source: { ...chartSlide.source, ...source } } });

    it('reads the labels, numbers and column name from a CSV', async () => withOffice({ work: async ({ office }) => {
        expect(await chart({ office })).toEqual({ ok: true, value: { series: 'Spend (USD)',
            points: [{ label: 'Spring launch', value: 1250 }, { label: 'Retargeting', value: 430.5 }] } });
    } }));

    it('says which row is not a number', async () => withOffice({ work: async ({ office }) => {
        expect(await chart({ office })).toMatchObject({ ok: false, error: { code: 'invalid_input', message: 'The value on row 3, column 2 must be a number. Found "n/a".' } });
    }, csv: 'Campaign,Spend\nSpring launch,1250\nRetargeting,n/a\n' }));

    it('reads amounts written with a currency sign', async () => withOffice({ work: async ({ office }) => {
        expect(await chart({ office })).toMatchObject({ ok: true, value: { points: [{ value: 1250 }, { value: 430 }] } });
    }, csv: 'Campaign,Spend\nSpring launch,"$1,250"\nRetargeting,$430\n' }));

    it('names the sheets a file has when the chart asks for another', async () => withOffice({ work: async ({ office }) => {
        expect(await chart({ office, source: { worksheet: 'Totals' } })).toMatchObject({ ok: false,
            error: { message: 'spend.csv has no sheet named Totals. Use one of: Sheet1.' } });
    } }));

    it('refuses a file that is not a spreadsheet by name', async () => withOffice({ work: async ({ office }) => {
        expect(await chart({ office })).toMatchObject({ ok: false,
            error: { message: 'A slide chart needs a CSV, TSV or XLSX file from the Library, but brief.pdf is not one.' } });
    }, filename: 'brief.pdf' }));

    it('cannot read another workspace’s spreadsheet', async () => withOffice({ work: async ({ office }) => {
        expect(await chart({ office, from: otherWorkspace })).toMatchObject({ ok: false, error: { message: 'Media asset not found' } });
    } }));
});

describe('slide export', () => {
    it('saves a PDF with one page per slide to the Library and draws the CSV’s numbers', async () => withOffice({ work: async ({ call, capture, library }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        const result = await call({ name: 'om_deck_export', input: { id: deck.id, revision: 1, format: 'pdf' } });
        const libraryId = '22222222-2222-4222-8222-000000000001';
        expect(result).toEqual({ ok: true, value: { libraryId, name: 'November report.pdf', reference: 'LIB:' + libraryId, path: '/api/media/' + libraryId + '/content', revision: 1 } });
        expect(library.uploads).toMatchObject([{ filename: 'November report.pdf', kind: 'document', context: { scope: context.scope } }]);
        expect((await PDFDocument.load(library.uploads[0]!.bytes)).getPageCount()).toBe(2);
        expect(capture.loaded[0]).toContain('Lumen Beauty');
        expect(capture.loaded[1]).toContain('Spend (USD)');
        expect(capture.loaded[1]).toContain('Retargeting');
        expect(capture.close).toHaveBeenCalledTimes(1);
    } }));

    it('saves a PowerPoint file with a picture and the speaker notes for each slide', async () => withOffice({ work: async ({ call, library }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        expect(await call({ name: 'om_deck_export', input: { id: deck.id, format: 'pptx' } })).toMatchObject({ ok: true, value: { name: 'November report.pptx' } });
        const files = unzipSync(library.uploads[0]!.bytes);
        expect(Object.keys(files).filter(path => /^ppt\/slides\/slide\d+\.xml$/.test(path))).toHaveLength(2);
        expect(strFromU8(files['ppt/notesSlides/notesSlide1.xml']!)).toContain('Open with the result.');
    } }));

    it('keeps the browser’s own failure text and saves nothing', async () => withOffice({ work: async ({ call, library, capture }) => {
        const deck = outline({ result: await call({ name: 'om_deck_create', input: reportDeck }) });
        const result = await call({ name: 'om_deck_export', input: { id: deck.id, format: 'pdf' } });
        expect(result).toMatchObject({ ok: false, error: { code: 'unavailable', message: 'Could not render the slide. Target page crashed' } });
        expect(library.uploads).toEqual([]);
        expect(capture.close).toHaveBeenCalledTimes(1);
    }, failure: new Error('Target page crashed') }));

    it('says what to install when Chrome is missing, on every platform', async () => {
        for (const platform of ['darwin', 'win32', 'linux']) {
            const checked: string[] = [];
            const open = openChromeCapture({ platform, env: { HOME: '/home/owner', LOCALAPPDATA: '/local' }, exists: async ({ path }) => { checked.push(path); return false; } });
            await expect(open({ scale: 1, signal: undefined })).rejects.toThrow('Install it from https://www.google.com/chrome and export again.');
            expect(checked.length, platform).toBeGreaterThan(0);
        }
    });
});

/** Mirrors Jini's reader: an asset is served only after its fragment declared it. */
function readerFixture() {
    const declared = ['ui/office.css', 'ui/office.js', 'slides/page.js', 'ui/chunk-AB12CD.js'];
    const state: { verdict: object | undefined } = { verdict: { digest: 'v1' } };
    const reader: PluginPageReader = {
        findVerdict: async () => state.verdict,
        readFragment: async ({ entryPath }) => ({ html: '<section class="jini-office" data-entry="' + entryPath + '"></section>', assets: declared }),
        readAsset: async ({ assetPath }) => {
            if (!declared.includes(assetPath)) throw new Error('Unsafe agent plugin HTML fragment');
            return { body: new TextEncoder().encode('/* ' + assetPath + ' */'), contentType: 'text/javascript; charset=utf-8' };
        },
    };
    return { reader, state };
}

function pageFixture() {
    const { reader, state } = readerFixture();
    const page = createPluginPage({ reader, entryPath: officeEntryPath, assetPrefix: officeAssetPrefix });
    const run = vi.fn(async (_input: { id: string; actor: string }): Promise<Outcome<unknown>> => ({ ok: true, value: [] }));
    const send = (input: { path: string; method?: HttpRequest['method']; body?: unknown; context?: CallContext }) => handleOfficePageRequest({
        request: { method: input.method ?? 'GET', path: input.path, headers: {}, query: {}, body: input.body }, context: input.context ?? context,
        page, findVerdict: reader.findVerdict, run, observer });
    const command = (input: { body: unknown; context?: CallContext }) => send({ ...input, path: officeCommandPath, method: 'POST' });
    return { send, command, run, state };
}

describe('Office page route', () => {
    it('serves the fragment and only the assets it declares, including Jini’s uppercase chunk names', async () => {
        const { send } = pageFixture();
        expect(await send({ path: '/api/addons/v1/office-page' })).toMatchObject({ status: 200, body: { ok: true, value: {
            html: expect.stringContaining(officeEntryPath), assets: expect.arrayContaining([officeAssetPrefix + 'slides/page.js', officeAssetPrefix + 'ui/chunk-AB12CD.js']) } } });
        const chunk = await send({ path: officeAssetPrefix + 'ui/chunk-AB12CD.js' });
        expect(chunk).toMatchObject({ status: 200, contentType: 'text/javascript; charset=utf-8' });
        for (const path of ['ui/other.js', '../secret.js', 'ui/office-built.html', 'plugin.json'])
            expect(await send({ path: officeAssetPrefix + path }), path).toMatchObject({ status: 404 });
    });

    it('runs reads as the signed-in user, returns files as base64 and refuses edits', async () => {
        const { command, run } = pageFixture();
        expect(await command({ body: { name: 'deck.list', input: {} } })).toMatchObject({ status: 200, body: { ok: true, value: { kind: 'value', value: [] } } });
        expect(run).toHaveBeenCalledWith(expect.objectContaining({ id: 'deck.list', actor: 'user', context }));
        run.mockResolvedValueOnce({ ok: true, value: new Uint8Array(png) });
        expect(await command({ body: { name: 'deck.image', input: {} } })).toMatchObject({ body: { value: { kind: 'bytes', base64: png.toString('base64') } } });
        run.mockResolvedValueOnce({ ok: true, value: { name: 'November report.pdf', bytes: new Uint8Array(png) } });
        expect(await command({ body: { name: 'deck.export', input: {} } })).toMatchObject({ body: { value: { kind: 'bytes', base64: png.toString('base64'), name: 'November report.pdf' } } });
        run.mockResolvedValueOnce({ ok: false, error: { code: 'conflict', message: 'This deck changed.', retryable: false } });
        expect(await command({ body: { name: 'deck.get', input: {} } })).toMatchObject({ status: 409, body: { error: { message: 'This deck changed.' } } });
        for (const name of ['deck.history', 'deck.restore'])
            expect(await command({ body: { name, input: {} } })).toMatchObject({ status: 200 });
        run.mockClear();
        for (const name of ['document.create', 'deck.rename', 'deck.save_markup'])
            expect(await command({ body: { name, input: {} } }), name).toMatchObject({ status: 400 });
        expect(run).not.toHaveBeenCalled();
    });

    it('refuses another principal and an Office plugin that is switched off', async () => {
        const { send, command, run, state } = pageFixture();
        const someoneElse: CallContext = { ...context, principal: { kind: 'owner', ownerId: 'someone-else' } };
        const list = { name: 'deck.list', input: {} };
        expect(await send({ path: '/api/addons/v1/office-page', context: someoneElse })).toMatchObject({ status: 403 });
        expect(await command({ body: list, context: someoneElse })).toMatchObject({ status: 403 });
        state.verdict = undefined;
        for (const reply of [await send({ path: '/api/addons/v1/office-page' }), await command({ body: list })])
            expect(reply).toMatchObject({ status: 404, body: { ok: false, error: { message: expect.stringContaining('Office plugin is not active') } } });
        expect(run).not.toHaveBeenCalled();
    });

    it('reads one fragment for page files asked for together under a shared verdict', async () => {
        const { page, readFragment } = newestReadFixture();
        const assets = ['ui/office.css', 'ui/office.js', 'slides/page.js', 'ui/chunk-AB12CD.js', 'ui/office.js'];
        const [opened, ...served] = await Promise.all([page.page({ context }), ...assets.map(path => page.asset({ context, path }))]);
        expect(opened?.html).toContain(officeEntryPath);
        expect(served.map(asset => asset?.contentType)).toEqual(assets.map(() => 'text/javascript; charset=utf-8'));
        expect(readFragment).toHaveBeenCalledTimes(1);
    });

    it('does not keep a refused fragment read', async () => {
        const { page, readFragment } = newestReadFixture();
        readFragment.mockRejectedValueOnce(new Error('Unsafe agent plugin HTML fragment'));
        await expect(page.page({ context })).rejects.toThrow('Unsafe agent plugin HTML fragment');
        await expect(page.asset({ context, path: 'ui/office.js' })).resolves.toMatchObject({ contentType: 'text/javascript; charset=utf-8' });
        expect(readFragment).toHaveBeenCalledTimes(2);
    });
});

/** Like Jini, only the newest fragment read succeeds, and no asset is served until one has finished. */
function newestReadFixture() {
    const { reader } = readerFixture();
    let newest = 0;
    let admitted = false;
    const readFragment = vi.fn<PluginPageReader['readFragment']>(async input => {
        const mine = ++newest;
        admitted = false;
        const read = await reader.readFragment(input);
        if (mine !== newest) throw new Error('Unsafe agent plugin HTML fragment');
        admitted = true;
        return read;
    });
    const readAsset: PluginPageReader['readAsset'] = async input => {
        if (!admitted) throw new Error('Unsafe agent plugin HTML fragment');
        return reader.readAsset(input);
    };
    const page = createPluginPage({ reader: { ...reader, readFragment, readAsset }, entryPath: officeEntryPath, assetPrefix: officeAssetPrefix });
    return { page, readFragment };
}

describe('bundled Office loader', () => {
    const fragment = { readAgentPluginHtmlFragment: vi.fn(), readAgentPluginAsset: vi.fn() };
    const input = ({ declared }: { declared: boolean }) => ({ projectRoot: '/om', exists: vi.fn(async (_file: { path: string }) => declared),
        resolve: ({ specifier }: { specifier: string }) => '/pkg/' + specifier.split('/').at(-1) + '.js',
        load: vi.fn(async (_module: { moduleUrl: string }): Promise<Record<string, unknown>> => fragment) });

    it('loads the page readers only when Open Marketing bundles Office', async () => {
        const absent = input({ declared: false });
        expect(await loadBundledOffice(absent)).toBeUndefined();
        expect(absent.exists).toHaveBeenCalledWith({ path: '/om/content/agent-plugins/office/package-source.json' });
        expect(absent.load).not.toHaveBeenCalled();
        const present = input({ declared: true });
        expect(await loadBundledOffice(present)).toEqual({ page: { readFragment: fragment.readAgentPluginHtmlFragment, readAsset: fragment.readAgentPluginAsset } });
        expect(present.load).toHaveBeenCalledWith({ moduleUrl: 'file:///pkg/html-fragment.js' });
    });
});

/** Boot the real server with the installed Office plugin; only Chrome is replaced. */
async function bootOffice() {
    const fixture = await createFixture({});
    const capture = captureFixture();
    const office = await bundledOffice({ projectRoot: fileURLToPath(new URL('../../../', import.meta.url)) });
    if (!office) throw new Error('Open Marketing does not bundle Office');
    const booted = await fixture.start({ io: { office: { ...office, openCapture: capture.openCapture } } });
    if (!booted.ok) throw new Error(booted.error.message);
    const { origin } = new URL(booted.value.studioUrl);
    const launched = await fetch(booted.value.studioUrl, { redirect: 'manual' });
    const headers = { cookie: launched.headers.get('set-cookie')?.split(';')[0] ?? '', origin };
    const post = ({ path, body }: { path: string; body: unknown }) => fetch(origin + path, { method: 'POST',
        headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    let operation = 0;
    return { fixture, post, get: ({ path }: { path: string }) => fetch(origin + path, { headers }),
        upload: ({ name, text }: { name: string; text: string }) => fetch(origin + '/api/attachments?name=' + name, { method: 'POST', headers, body: new TextEncoder().encode(text) }),
        async tool({ name, input }: { name: string; input: unknown }) {
            const reply = await (await post({ path: '/api/tools/call', body: { name, input, operationId: 'office-' + ++operation } })).json() as Outcome<{ status: string; output?: unknown }>;
            if (!reply.ok) throw new Error(name + ': ' + reply.error.message);
            return reply.value;
        } };
}

it('builds a deck from an uploaded CSV, exports both formats and shows the deck on the page', async () => {
    const { fixture, post, get, upload, tool } = await bootOffice();
    try {
        const uploaded = await (await upload({ name: 'spend.csv', text: spendCsv })).json() as Outcome<{ path: string }>;
        if (!uploaded.ok) throw new Error(uploaded.error.message);
        const slides = [reportDeck.slides[0], { ...chartSlide, source: { ...chartSlide.source, reference: 'LIB:' + uploaded.value.path } }];
        const created = await tool({ name: 'om_deck_create', input: { ...reportDeck, slides } });
        expect(created.status).toBe('completed');
        const deck = created.output as Outline;
        for (const [format, signature] of [['pdf', '%PDF-'], ['pptx', 'PK']] as const) {
            const { output } = await tool({ name: 'om_deck_export', input: { id: deck.id, format } });
            const file = output as { name: string; path: string };
            expect(file.name).toBe('November report.' + format);
            const saved = await get({ path: file.path });
            expect(saved.status, format).toBe(200);
            expect(Buffer.from(await saved.arrayBuffer()).subarray(0, signature.length).toString('latin1')).toBe(signature);
        }
        const page = await (await get({ path: '/api/addons/v1/office-page' })).json() as Outcome<{ html: string; assets: string[] }>;
        if (!page.ok) throw new Error(page.error.message);
        expect(page.value.html).toContain('jini-office');
        // The two modules Studio looks up by address; Jini serves each `.mjs` file as `.js`.
        expect(page.value.assets).toEqual(expect.arrayContaining([officeAssetPrefix + 'ui/office.js', officeAssetPrefix + 'slides/page.js']));
        for (const path of page.value.assets) expect((await get({ path })).status, path).toBe(200);
        const listed = await (await post({ path: officeCommandPath, body: { name: 'deck.list', input: {} } })).json();
        expect(listed).toMatchObject({ ok: true, value: { kind: 'value', value: [{ id: deck.id, title: 'November report' }] } });
        expect((await tool({ name: 'om_deck_delete', input: { id: deck.id, revision: deck.revision } })).status).toBe('pending');
        expect(await tool({ name: 'om_deck_get', input: { id: deck.id } })).toMatchObject({ output: { title: 'November report' } });
    } finally { await fixture.close(); }
}, 120000);

// bug#9164: Jini returns `style: undefined` for such a deck. Only the real tool executor checks what a tool returns.
it('reads a deck with no shared style through the tool executor', async () => {
    const { fixture, tool } = await bootOffice();
    try {
        const created = await tool({ name: 'om_deck_create', input: { title: 'Plain deck', slides: [reportDeck.slides[0]] } });
        const { id } = created.output as Outline;
        expect(await tool({ name: 'om_deck_get', input: { id } })).toMatchObject({ status: 'completed', output: { title: 'Plain deck' } });
    } finally { await fixture.close(); }
}, 120000);
