import { initialPdfView } from '@jini-ai/office/pdf';
import { expect, it, vi } from 'vitest';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { nextPdfView, pdfListWrites, pdfPageCounts, pdfPageTool } from '../src/pages/office/model/office-pdf.js';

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

it('opens the form fields when the signing panel is asked for, and leaves other panels alone', () => {
    expect(nextPdfView({ previous: initialPdfView, changes: { panel: 'sign' } }).panel).toBe('fields');
    expect(nextPdfView({ previous: initialPdfView, changes: { panel: 'fields' } }).panel).toBe('fields');
    expect(nextPdfView({ previous: initialPdfView, changes: { page: 2 } })).toEqual({
        ...initialPdfView, page: 2, pageNavigation: initialPdfView.pageNavigation + 1,
    });
});
