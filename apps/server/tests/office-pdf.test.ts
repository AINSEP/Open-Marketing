import { PDFDocument } from 'pdf-lib';
import { expect, it, vi } from 'vitest';
import { boundedJsonSchema, type CallContext } from '@open-marketing/contracts';
import { officePdfTools } from '../src/composition/office-pdf.js';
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
    const library = {
        read: async (input: { context: CallContext; reference: string }) => {
            if (input.context.scope.workspaceId !== context.scope.workspaceId || input.reference !== id) throw new OfficeError('not-found', 'Media asset not found');
            return asset;
        },
        listPdfs: async (input: { context: CallContext }) => ({ items: input.context.scope.workspaceId === context.scope.workspaceId ? [{ id, name: asset.name, created: '2026-12-21T10:00:00.000Z' }] : [], cursor: null }),
        save: vi.fn(async (_input: { file: import('@jini-ai/office/export').OfficeFile }) => ({ libraryId: id, name: asset.name, reference: 'LIB:' + id, path: '/api/media/' + id + '/content' })),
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
    const rotated = await PDFDocument.load(library.save.mock.calls[0]![0].file.bytes);
    expect(rotated.getPage(0).getRotation().angle).toBe(90);
    expect(pdf.getPage(0).getRotation().angle).toBe(0);
});
