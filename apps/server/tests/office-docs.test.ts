import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import { boundedJsonSchema, type CallContext } from '@open-marketing/contracts';
import { bindServerDatabase } from '../src/composition/database.js';
import { bindOfficeDocuments } from '../src/composition/office-docs.js';

const owner = ({ workspaceId }: { workspaceId: string }): CallContext => ({
    scope: { ownerId: 'office-owner', workspaceId },
    principal: { kind: 'owner', ownerId: 'office-owner' },
    correlationId: 'office-correlation', traceId: 'office-trace',
});

describe('Office Docs SQLite storage', () => {
    it('isolates documents and revision history across workspaces', async () => {
        const native = new Database(':memory:');
        try {
            const context = owner({ workspaceId: 'workspace-a' });
            const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
            const documents = bindOfficeDocuments({ ...database, ids: { next: () => 'november-report' } });
            const own = await documents({ context });
            const other = await documents({ context: owner({ workspaceId: 'workspace-b' }) });
            const created = await own.create({ title: 'November report', markdown: '# Results\n\nLeads rose 12%.' });
            const target = { ...created.target, expectedRevision: created.revision };
            const patch = { op: 'doc.replace_text', find: '12%', replace: '15%' } as const;
            expect(await other.list({})).toEqual({ items: [] });
            await expect(other.open(created.target)).rejects.toThrow();
            await expect(other.edit({ ...target, patch })).rejects.toThrow();
            await expect(other.undo(target)).rejects.toThrow();
            const edited = await own.edit({ ...target, patch });
            expect(edited).toMatchObject({ html: expect.stringContaining('15%'), revision: 2, canUndo: true });
            await expect(own.edit({ ...target, patch })).rejects.toThrow();
            expect(await own.undo({ ...target, expectedRevision: 2 })).toMatchObject({
                html: expect.stringContaining('12%'), revision: 3,
            });
            const deletion = { ...target, expectedRevision: 3 };
            await expect(other.trash(deletion)).rejects.toThrow();
            await expect(own.trash(target)).rejects.toThrow();
            expect(await own.trash(deletion)).toEqual({ id: created.target.ref, revision: 4, trashed: true });
            expect(await own.list({})).toEqual({ items: [] });
            await expect(own.open(created.target)).rejects.toThrow();
            await expect(other.restore({ ...target, expectedRevision: 4 })).rejects.toThrow();
            expect(await own.restore({ ...target, expectedRevision: 4 })).toEqual({ id: created.target.ref, revision: 5, trashed: false });
            expect(await own.open(created.target)).toMatchObject({ revision: 5 });
        } finally {
            native.close();
        }
    });
});

it('paginates a long document without exceeding the tool result budget', async () => {
    const { pageDocument } = await import('../src/composition/office-doc-tools.js');
    const text = 'Campaign summary with "quoted" metrics.\n'.repeat(3000);
    const document = { title: 'November report', revision: 1, text, sections: [{ heading: 'Campaign summary', level: 1, section: 1 }] };
    expect(boundedJsonSchema.safeParse(pageDocument({ document, offset: text.length - 100 })).success).toBe(true);
    const first = pageDocument({ document, offset: 0 });
    expect(Buffer.byteLength(JSON.stringify(first))).toBeLessThanOrEqual(64 * 1024);
    expect(first.nextOffset).toBeGreaterThan(0);
    const second = pageDocument({ document, offset: first.nextOffset! });
    expect(first.text + second.text).toEqual(text.slice(0, second.nextOffset));
});

it('round trips Word exports through the workspace Library and reports missing Chrome', async () => {
    const { bindOfficeDocumentFiles } = await import('../src/composition/office-files.js');
    const context = owner({ workspaceId: 'workspace-a' });
    const written: Uint8Array[] = [];
    const uploadAttachment = vi.fn(async (input: { bytes: Uint8Array }) => {
        written.push(input.bytes);
        return { ok: true as const, value: { record: { id: '11111111-1111-4111-8111-111111111111' } } };
    });
    const readPublishedAttachment = vi.fn(async () => ({
        ok: true as const, value: { asset: { record: { originalFilename: 'November report.docx', source: { contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' } } }, bytes: written[0] },
    }));
    const files = bindOfficeDocumentFiles({
        media: { uploadAttachment, readPublishedAttachment } as unknown as Parameters<typeof bindOfficeDocumentFiles>[0]['media'],
        env: {}, platform: 'linux', exists: async () => false,
    });
    const doc = {
        kind: 'Document', title: 'November report', target: { ref: 'november-report' as import('@jini-ai/office/docs').DocRef },
        html: '<h1>November recap</h1><div data-page-break="true"></div><h2>December plan</h2>',
        revision: 1, acceptedRevision: 1, pending: 0, canUndo: false,
    } as const;
    const file = await files.exportDocument({ context, format: 'docx', doc });
    expect(file).toMatchObject({ name: 'November report.docx', reference: 'LIB:11111111-1111-4111-8111-111111111111' });
    expect(await files.importWord({ context, reference: file.reference })).toMatchObject({ title: doc.title, html: expect.stringContaining('November recap') });
    await expect(files.exportDocument({ context, format: 'pdf', doc })).rejects.toMatchObject({
        code: 'missing-capability', message: expect.stringContaining('Google Chrome, and it was not found'),
    });
    expect(uploadAttachment).toHaveBeenCalledTimes(1);
});
