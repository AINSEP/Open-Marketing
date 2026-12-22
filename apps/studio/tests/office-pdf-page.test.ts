import { expect, it } from 'vitest';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { pdfListWrites, pdfPageTool } from '../src/pages/office/model/office-pdf.js';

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
