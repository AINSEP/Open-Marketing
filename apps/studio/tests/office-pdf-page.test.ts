import { expect, it } from 'vitest';
import { officePieceRoute } from '../src/pages/office/model/office-piece.js';
import { pdfPageTool } from '../src/pages/office/model/office-pdf.js';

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
