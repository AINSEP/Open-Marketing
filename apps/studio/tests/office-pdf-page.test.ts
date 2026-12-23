import { expect, it, vi } from 'vitest';
import { officeField, officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { pdfListWrites, pdfPageCounts, pdfPageTool, renamePdf } from '../src/pages/office/model/office-pdf.js';
import { pdfUiSlots } from '../src/pages/office/ui/PdfUiSlots.js';

it('restores a PDF viewer target and maps Jini page edits to their OM tools', () => {
    const id = '11111111-1111-4111-8111-111111111111';
    expect(officePieceRoute({ piece: 'pdf', hash: '#/pdf/' + id })).toEqual({ piece: 'pdf', view: 'viewer', params: { ref: id } });
    expect(pdfPageTool({ command: 'pdf.reorder_pages', input: { id, order: [2, 1] } })).toEqual({
        name: 'om_pdf_reorder_pages', input: { id, pages: [2, 1] },
    });
    expect(pdfPageTool({ command: 'pdf.rotate_pages', input: { id, pages: [1], degrees: 90 } })).toEqual({
        name: 'om_pdf_rotate_pages', input: { id, pages: [1], degrees: 90 },
    });
});

it('refreshes the PDF list after chat calls that change Library files', () => {
    const changes = ['om_pdf_merge', 'mcp__om__om_pdf_split', 'om_media_trash', 'om_media_import', 'om_doc_export', 'om_deck_export'];
    const reads = ['om_pdf_list', 'om_pdf_extract', 'mcp__om__om_pdf_find_text', 'om_media_list', 'om_doc_edit', 'om_deck_get'];
    expect(changes.filter(name => !pdfListWrites.test(name))).toEqual([]);
    expect(reads.filter(name => pdfListWrites.test(name))).toEqual([]);
});

it('fills in PDF page counts after the list is shown and inspects each file once', async () => {
    const inspected: string[] = [];
    const counted = vi.fn();
    const counts = pdfPageCounts({ counted, signal: new AbortController().signal, inspect: async ({ id }) => {
        inspected.push(id);
        if (id === 'damaged') throw new Error('This PDF cannot be read.');
        return { pageCount: 3 };
    } });
    const files = [{ id: 'plan', pages: null }, { id: 'damaged', pages: null }];
    expect(counts.fill({ files })).toEqual(files);
    await vi.waitFor(() => expect(counted).toHaveBeenCalledTimes(1));
    expect(counts.fill({ files })).toEqual([{ id: 'plan', pages: 3 }, { id: 'damaged', pages: null }]);
    expect(inspected).toEqual(['plan', 'damaged']);
});

function renaming() {
    const run = vi.fn(async (_input: { name: string; input: unknown }) => ({ ok: true as const, value: { createdAt: '2026-01-02T00:00:00.000Z' } }));
    const connection = { api: { toolOperations: { run } }, runtime: { ids: { next: () => 'operation' } }, signal: new AbortController().signal };
    return { run, connection: connection as unknown as Parameters<typeof renamePdf>[0]['connection'], changed: { emit: vi.fn() } };
}

it('renames a PDF by title alone, without looking it up in the Library media list', async () => {
    const { run, connection, changed } = renaming();
    expect(await renamePdf({ connection, changed, id: 'unfiled', name: ' Signed brief.PDF ' }))
        .toMatchObject({ id: 'unfiled', name: 'Signed brief.pdf', created: '2026-01-02T00:00:00.000Z' });
    expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
        name: 'om_media_update_details', input: { assetId: 'unfiled', details: { title: 'Signed brief' } },
    }));
    expect(changed.emit).toHaveBeenCalledOnce();
});

it.each(['', '   ', '.pdf', ' .PDF '])('asks for a name instead of saving %j', async name => {
    const { run, connection, changed } = renaming();
    await expect(renamePdf({ connection, changed, id: 'unfiled', name })).rejects.toThrow('Enter a name for this PDF.');
    expect(run).not.toHaveBeenCalled();
});

it.each(['Q1/Q2 plan', 'Q1\\Q2 plan', 'x'.repeat(241)])('says what is wrong with the name %j before saving', async name => {
    const { run, connection, changed } = renaming();
    await expect(renamePdf({ connection, changed, id: 'unfiled', name })).rejects.toThrow("PDF names can't include / or \\");
    expect(run).not.toHaveBeenCalled();
});

it('leaves out only the share toggle, since the assistant already reads every Library PDF', () => {
    const t: Parameters<typeof pdfUiSlots>[0]['t'] = key => key;
    const scope = { root: { ownerDocument: { documentElement: { lang: 'en' } } }, t };
    const { IconButton } = pdfUiSlots(scope as unknown as Parameters<typeof pdfUiSlots>[0]);
    expect(IconButton({ label: 'Share', icon: 'sparkling-2-line' })).toBeNull();
    expect(IconButton({ label: 'Stop sharing', icon: 'sparkling-2-fill' })).toBeNull();
    expect(IconButton({ label: 'Rename', icon: 'edit-line' })).not.toBeNull();
});

it('limits the spreadsheet title field when asked and keeps the document limit otherwise', () => {
    const created: { maxLength?: number }[] = [];
    const root = { ownerDocument: { createElement: () => { const element: { append: unknown; maxLength?: number } = { append: vi.fn() }; created.push(element); return element; } } };
    const target = { root: root as unknown as HTMLElement, label: 'Title', name: 'title' };
    expect(officeField(target).input.maxLength).toBe(200);
    expect(officeField(target, { maxLength: 120 }).input.maxLength).toBe(120);
});
