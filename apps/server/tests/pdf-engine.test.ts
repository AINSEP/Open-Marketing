import { PDFDocument } from 'pdf-lib';
import { expect, it } from 'vitest';
import type { CallContext } from '@open-marketing/contracts';
import { bindOfficePdfReads } from '../src/composition/office-pdf.js';
import { createPdfTextExtractor } from '../src/composition/pdf-engine.js';

it('still finds text in a PDF after the text extractor has read one', async () => {
    const pdf = await PDFDocument.create();
    pdf.addPage().drawText('Payment terms');
    const bytes = await pdf.save();
    const read = await createPdfTextExtractor({}).extract({ bytes, limits: { maxPages: 1, maxCharacters: 4_096 } });
    expect(read.text).toContain('Payment terms');

    const reads = bindOfficePdfReads({ library: {
        save: async () => { throw new Error('A search saves nothing'); },
        read: async () => ({ name: 'Agreement.pdf', mimeType: 'application/pdf', bytes }),
        listPdfs: async () => ({ items: [], cursor: null }),
    } });
    const context: CallContext = { scope: { ownerId: 'office-owner', workspaceId: 'workspace-a' }, principal: { kind: 'owner', ownerId: 'office-owner' },
        correlationId: 'office-correlation', traceId: 'office-trace' };
    const result = await reads({ id: 'pdf.find', value: { id: '11111111-1111-4111-8111-111111111111', query: 'payment' }, context });
    expect(result).toMatchObject({ ok: true, value: [{ page: 1, text: 'Payment terms' }] });
});
