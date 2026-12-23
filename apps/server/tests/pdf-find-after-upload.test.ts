import { PDFDocument } from 'pdf-lib';
import { expect, it } from 'vitest';
import { findInPdf, readAsUpload } from './pdf-library.js';

it('finds text in a PDF after the upload reader has read one', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Payment terms');
    const bytes = await pdf.save();
    expect(await readAsUpload({ bytes })).toContain('Payment terms');
    expect(await findInPdf({ bytes, query: 'payment' })).toMatchObject({ ok: true, value: [{ page: 1, text: 'Payment terms' }] });
    expect(await readAsUpload({ bytes })).toContain('Payment terms');
});
