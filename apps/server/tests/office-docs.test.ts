import Database from 'better-sqlite3';
import { describe, expect, it, vi } from 'vitest';
import type { DocRef } from '@jini-ai/office/docs';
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

it('searches the Docs page list by name and keeps Trash apart', async () => {
    const { readOfficeDocument } = await import('../src/composition/office-doc-tools.js');
    const native = new Database(':memory:');
    try {
        const context = owner({ workspaceId: 'workspace-a' });
        const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
        const ids = ['brief', 'plan', 'old-brief'];
        const documents = bindOfficeDocuments({ ...database, ids: { next: () => ids.shift()! } });
        const docs = await documents({ context });
        for (const title of ['Launch brief', 'Media plan', 'Old brief']) await docs.create({ title, markdown: '' });
        await docs.trash({ ref: 'old-brief' as DocRef, expectedRevision: 1 });
        const list = (value: { search?: string; trash?: boolean }) => readOfficeDocument({ documents, command: { id: 'doc.list', context, value } });
        // The page shows when each document last changed.
        const updatedAt = expect.any(Number);
        const brief = { id: 'brief', title: 'Launch brief', revision: 1, trashed: false, updatedAt };
        expect(await list({})).toEqual({ ok: true, value: { items: [brief, { id: 'plan', title: 'Media plan', revision: 1, trashed: false, updatedAt }] } });
        expect(await list({ search: 'BRIEF' })).toEqual({ ok: true, value: { items: [brief] } });
        expect(await list({ trash: true })).toEqual({ ok: true, value: { items: [{ id: 'old-brief', title: 'Old brief', revision: 2, trashed: true, updatedAt }] } });
    } finally {
        native.close();
    }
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

it('changes one part of a document and leaves the rest as the owner wrote it', async () => {
    const { officeDocumentTools } = await import('../src/composition/office-doc-tools.js');
    const native = new Database(':memory:');
    try {
        const context = owner({ workspaceId: 'workspace-a' });
        const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
        const documents = bindOfficeDocuments({ ...database, ids: { next: () => 'launch-brief' } });
        const tools = officeDocumentTools({ documents, files: { importWord: vi.fn(), exportDocument: vi.fn() } });
        const call = ({ name, input }: { name: string; input: object }) =>
            tools.find(tool => tool.name === name)!.invoke({ input: { id: 'launch-brief', ...input }, context });
        const docs = await documents({ context });
        await docs.create({ title: 'Launch brief', markdown: '# Launch\n\nMeet the **Glow serum**.\n\n## Budget\n\nTo be agreed.\n\n## Dates\n\nMarch 3.' });
        expect(await call({ name: 'om_doc_read', input: {} })).toMatchObject({ ok: true, value: { sectionCount: 3, sections: [
            { section: 1, heading: 'Launch', level: 1 }, { section: 2, heading: 'Budget', level: 2 }, { section: 3, heading: 'Dates', level: 2 }] } });
        expect(await call({ name: 'om_doc_replace_section', input: { revision: 1, section: 2, markdown: 'USD 7,500 for creators.' } })).toMatchObject({ ok: true, value: { revision: 2 } });
        expect(await call({ name: 'om_doc_insert', input: { revision: 2, afterSection: 2, markdown: '## Channels\n\nTikTok.' } })).toMatchObject({ ok: true, value: { revision: 3 } });
        expect(await call({ name: 'om_doc_replace_text', input: { revision: 3, find: 'Glow serum', replace: 'Glow Drops' } })).toMatchObject({ ok: true, value: { revision: 4 } });
        expect(await call({ name: 'om_doc_format', input: { revision: 4, section: 4, italic: true } })).toMatchObject({ ok: true, value: { revision: 5 } });
        const { html } = await docs.open({ ref: 'launch-brief' as import('@jini-ai/office/docs').DocRef });
        const blocks = ['<strong>Glow Drops</strong>', '>Budget<', 'USD 7,500 for creators.', '>Channels<', 'TikTok.', '<em>March 3.</em>'];
        const positions = blocks.map(block => html.indexOf(block));
        expect(positions.every(position => position >= 0), html).toBe(true);
        expect(positions).toEqual([...positions].sort((left, right) => left - right));
        expect(html).not.toContain('To be agreed.');
        expect(await call({ name: 'om_doc_insert', input: { revision: 1, markdown: 'Too late.' } })).toMatchObject({
            ok: false, error: { code: 'conflict', message: expect.not.stringContaining('ransaction') } });
        expect(await call({ name: 'om_doc_replace_section', input: { revision: 5, section: 9, markdown: 'Nowhere.' } })).toMatchObject({
            ok: false, error: { code: 'invalid_input', message: expect.stringContaining('om_doc_read') } });
    } finally {
        native.close();
    }
});

it('keeps suggestions apart from the accepted text until the owner accepts or undoes them', async () => {
    const { officeDocumentTools } = await import('../src/composition/office-doc-tools.js');
    const native = new Database(':memory:');
    try {
        const context = owner({ workspaceId: 'workspace-a' });
        const database = bindServerDatabase({ native, context, observer: { observe: vi.fn() } });
        const documents = bindOfficeDocuments({ ...database, ids: { next: () => 'offer' } });
        const exportDocument = vi.fn(async (_input: { doc: { html: string } }) => ({ libraryId: 'saved', name: 'Offer.docx', reference: 'LIB:saved', path: '/api/media/saved/content' }));
        const tools = officeDocumentTools({ documents, files: { importWord: vi.fn(), exportDocument } });
        const call = ({ name, input }: { name: string; input: object }) =>
            tools.find(tool => tool.name === 'om_doc_' + name)!.invoke({ input: { id: 'offer', ...input }, context });
        const docs = await documents({ context });
        const { target } = await docs.create({ title: 'Offer', markdown: 'Save 10% in March.' });
        expect(await call({ name: 'accept', input: { revision: 1 } })).toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        expect(await call({ name: 'replace_text', input: { revision: 1, suggest: true, find: '10%', replace: '15%' } })).toMatchObject({ ok: true, value: { revision: 2, pending: 1 } });
        expect(await call({ name: 'replace_text', input: { revision: 2, suggest: true, find: 'March', replace: 'April' } })).toMatchObject({ ok: true, value: { revision: 3, pending: 2 } });
        expect(await docs.open(target)).toMatchObject({ html: expect.stringContaining('15% in April'), pending: 2, acceptedRevision: 1 });
        expect(await call({ name: 'insert', input: { revision: 3, markdown: 'Ends soon.' } })).toMatchObject({
            ok: false, error: { code: 'invalid_input', message: expect.stringContaining('Accept or undo the suggestions') } });
        expect(await call({ name: 'export', input: { revision: 3, format: 'docx' } })).toMatchObject({ ok: true, value: { reference: 'LIB:saved', pending: 2 } });
        expect(exportDocument.mock.calls[0]![0].doc.html).toContain('10% in March');
        expect(await call({ name: 'undo', input: { revision: 3 } })).toMatchObject({ ok: true, value: { revision: 4, pending: 1 } });
        const accepted = await call({ name: 'accept', input: { revision: 4 } });
        expect(accepted).toMatchObject({ ok: true, value: { revision: 5 } });
        expect(accepted).not.toHaveProperty('value.pending');
        expect(await docs.open(target)).toMatchObject({ html: expect.stringContaining('15% in March'), pending: 0, acceptedRevision: 5 });
        expect(await call({ name: 'insert', input: { revision: 5, markdown: 'Ends soon.' } })).toMatchObject({ ok: true, value: { revision: 6 } });
    } finally {
        native.close();
    }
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

it('returns complete Unicode characters in headings and across document pages', async () => {
    const { pageDocument } = await import('../src/composition/office-doc-tools.js');
    const text = 'a'.repeat(9999) + '🌎';
    const heading = 'b'.repeat(79) + '🌎';
    const document = { title: 'Summary', revision: 1, text, sections: [{ heading, level: 1, section: 1 }] };
    const first = pageDocument({ document, offset: 0 });
    expect(first.text.endsWith('a')).toBe(true);
    expect(first.sections?.[0]?.heading).toBe('b'.repeat(79));
    const second = pageDocument({ document, offset: first.nextOffset! });
    expect(second.text).toBe('🌎');
    expect(first.text + second.text).toBe(text);
});
