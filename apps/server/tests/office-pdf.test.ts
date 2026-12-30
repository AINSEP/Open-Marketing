import { PDFDocument, StandardFonts, degrees } from 'pdf-lib';
import { expect, it, vi } from 'vitest';
import { boundedJsonSchema, type CallContext } from '@open-marketing/contracts';
import { bindOfficePdfReads, officePdfTools } from '../src/composition/office-pdf.js';
import { libraryName } from '../src/composition/office-files.js';
import { findInPdf } from './pdf-library.js';
import { OfficeError } from '@jini-ai/office/storage';

const owner = ({ workspaceId }: { workspaceId: string }): CallContext => ({
    scope: { ownerId: 'office-owner', workspaceId },
    principal: { kind: 'owner', ownerId: 'office-owner' },
    correlationId: 'office-correlation', traceId: 'office-trace',
});

it('reads and edits a Library PDF only in its own workspace', async () => {
    const context = owner({ workspaceId: 'workspace-a' });
    const other = owner({ workspaceId: 'workspace-b' });
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Campaign agreement');
    pdf.addPage().drawText('Payment terms');
    const bytes = await pdf.save();
    const id = '11111111-1111-4111-8111-111111111111';
    const asset = { id, name: 'Campaign agreement.pdf', mimeType: 'application/pdf', bytes };
    const save = vi.fn(async (_input: { file: import('@jini-ai/office/export').OfficeFile }) => ({ libraryId: id, name: asset.name, reference: 'LIB:' + id, path: '/api/media/' + id + '/content' }));
    const library = {
        save,
        read: async (input: { context: CallContext; reference: string }) => {
            if (input.context.scope.workspaceId !== context.scope.workspaceId || input.reference !== id) throw new OfficeError('not-found', 'Media asset not found');
            return asset;
        },
        listPdfs: async (input: { context: CallContext }) => ({ items: input.context.scope.workspaceId === context.scope.workspaceId ? [{ id, name: asset.name, created: '2026-12-21T10:00:00.000Z' }] : [], cursor: null }),
    };
    const tools = officePdfTools({ library });
    const call = async ({ name, input, principal = context }: { name: string; input: unknown; principal?: CallContext }) => {
        const result = await tools.find(tool => tool.name === name)!.invoke({ input, context: principal });
        if (result.ok) expect(boundedJsonSchema.safeParse(result.value).success, name).toBe(true);
        return result;
    };
    expect(await call({ name: 'om_pdf_list', input: {}, principal: other })).toMatchObject({ ok: true, value: { items: [] } });
    expect(await call({ name: 'om_pdf_extract', input: { id, page: 2 }, principal: other })).toMatchObject({ ok: false });
    const rotation = { id, pages: [1], degrees: 90 };
    expect(await call({ name: 'om_pdf_rotate_pages', input: rotation, principal: other })).toMatchObject({ ok: false });
    expect(await call({ name: 'om_pdf_extract', input: { id, page: 2 } })).toMatchObject({ ok: true, value: { page: 2, text: 'Payment terms' } });
    expect(await call({ name: 'om_pdf_rotate_pages', input: rotation })).toMatchObject({ ok: true, value: { reference: 'LIB:' + id } });
    const rotated = await PDFDocument.load(save.mock.calls[0]![0].file.bytes);
    expect(rotated.getPage(0).getRotation().angle).toBe(90);
    expect(pdf.getPage(0).getRotation().angle).toBe(0);
    expect(await call({ name: 'om_pdf_find_text', input: { id, query: 'payment  TERMS' } })).toEqual({
        ok: true, value: { count: 1, pages: [2], matches: [{ page: 2, text: 'Payment terms' }] } });
    expect(await call({ name: 'om_pdf_find_text', input: { id, query: 'terms (net 30)' } })).toMatchObject({ ok: true, value: { count: 0, pages: [] } });
    save.mockClear();
    expect(await call({ name: 'om_pdf_split', input: { id, ranges: [{ start: 1, end: 2 }, { start: 2, end: 2 }] } })).toMatchObject({ ok: true });
    expect(await call({ name: 'om_pdf_merge', input: { ids: [id, id], name: 'Agreement pack' } })).toMatchObject({ ok: true });
    const files = await Promise.all(save.mock.calls.map(async ([{ file }]) => ({ name: file.name, pages: (await PDFDocument.load(file.bytes)).getPageCount() })));
    expect(files).toEqual([{ name: 'Campaign agreement pages 1-2.pdf', pages: 2 }, { name: 'Campaign agreement page 2.pdf', pages: 1 }, { name: 'Agreement pack.pdf', pages: 4 }]);
    expect(await call({ name: 'om_pdf_split', input: { id, ranges: [{ start: 2, end: 9 }] } })).toMatchObject({ ok: false });
    expect(await call({ name: 'om_pdf_merge', input: { ids: [id, id], name: 'Pack' }, principal: other })).toMatchObject({ ok: false });
});

it('tells the assistant when a PDF has no text to search, and caps a long match list', async () => {
    const context = owner({ workspaceId: 'workspace-a' });
    const id = '11111111-1111-4111-8111-111111111111';
    const search = async ({ pdf, query }: { pdf: PDFDocument; query: string }) => {
        const bytes = await pdf.save();
        const tools = officePdfTools({ library: {
            save: async () => { throw new Error('A search saves nothing'); },
            read: async () => ({ name: 'Agreement.pdf', mimeType: 'application/pdf', bytes }),
            listPdfs: async () => ({ items: [], cursor: null }),
        } });
        return tools.find(tool => tool.name === 'om_pdf_find_text')!.invoke({ input: { id, query }, context });
    };
    const scan = await PDFDocument.create();
    scan.addPage();
    expect(await search({ pdf: scan, query: 'payment' })).toEqual({ ok: true,
        value: { count: 0, pages: [], matches: [], message: 'This PDF has no selectable text, so it may be a scan.' } });
    const long = await PDFDocument.create();
    const page = long.addPage();
    for (let line = 0; line < 60; line++) page.drawText('Payment due', { x: 50, y: 780 - line * 12, size: 8 });
    const result = await search({ pdf: long, query: 'payment' });
    expect(result).toMatchObject({ ok: true, value: { count: 60, pages: [1] } });
    expect((result as unknown as { value: { matches: unknown[] } }).value.matches).toHaveLength(50);
});

it('returns where each match sits on the page for the viewer', async () => {
    const context = owner({ workspaceId: 'workspace-a' });
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Campaign agreement');
    pdf.addPage().drawText('Payment terms');
    const bytes = await pdf.save();
    const reads = bindOfficePdfReads({ library: {
        save: async () => { throw new Error('A search saves nothing'); },
        read: async () => ({ name: 'Agreement.pdf', mimeType: 'application/pdf', bytes }),
        listPdfs: async () => ({ items: [], cursor: null }),
    } });
    const result = await reads({ id: 'pdf.find', value: { id: '11111111-1111-4111-8111-111111111111', query: 'payment' }, context });
    expect(result).toMatchObject({ ok: true, value: [{ page: 2, text: 'Payment terms', source: 'text' }] });
    const [match] = (result as unknown as { value: { bounds: { width: number; height: number } }[] }).value;
    expect(match!.bounds.width).toBeGreaterThan(0);
    expect(match!.bounds.height).toBeGreaterThan(0);
});

it('places a match in fractions of the page as shown, from the top left, on a turned page too', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const width = ({ text }: { text: string }) => font.widthOfTextAtSize(text, 20);
    pdf.addPage([600, 800]).drawText('Payment terms', { x: 60, y: 700, size: 20, font });
    const turned = pdf.addPage([600, 800]);
    turned.setRotation(degrees(90));
    turned.drawText('Payment due', { x: 100, y: 60, size: 20, font, rotate: degrees(90) });
    const result = await findInPdf({ bytes: await pdf.save(), query: 'payment' });
    const { value } = result as unknown as { value: { page: number; bounds: { x: number; y: number; width: number; height: number } }[] };
    // The second page is shown 800 wide and 600 high.
    const expected = [
        { x: 60 / 600, y: (800 - 700 - 20) / 800, width: width({ text: 'Payment terms' }) / 600, height: 20 / 800 },
        { x: 60 / 800, y: (100 - 20) / 600, width: width({ text: 'Payment due' }) / 800, height: 20 / 600 },
    ];
    expect(value.map(match => match.page)).toEqual([1, 2]);
    for (const [index, { bounds }] of value.entries()) {
        for (const side of ['x', 'y', 'width', 'height'] as const) expect(bounds[side], side).toBeCloseTo(expected[index]![side], 2);
    }
});

it('says why a PDF that is too large cannot be searched', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Payment terms');
    pdf.context.register(pdf.context.stream(new Uint8Array(64 * 1024 * 1024)));
    expect(await findInPdf({ bytes: await pdf.save(), query: 'payment' })).toMatchObject({
        ok: false, error: { message: 'This PDF is larger than 64 MB, which is too large to read or search.' } });
}, 60_000);

it('names a renamed document by its new title and keeps the extension', () => {
    expect(libraryName({ title: 'brief', originalFilename: 'brief.pdf' })).toBe('brief.pdf');
    expect(libraryName({ title: 'Signed brief', originalFilename: 'brief.pdf' })).toBe('Signed brief.pdf');
    expect(libraryName({ title: 'Signed brief.PDF', originalFilename: 'brief.pdf' })).toBe('Signed brief.PDF');
    expect(libraryName({ title: '', originalFilename: 'brief.pdf' })).toBe('brief.pdf');
});
