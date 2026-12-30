import { createUnpdfDocumentTextExtractor } from '@jini-ai/cms/media/plugins/document-text/unpdf';
import type { CallContext } from '@open-marketing/contracts';
import { bindOfficePdfReads } from '../src/composition/office-pdf.js';

/** Find, as the PDF page asks for it, on a Library that holds one file. */
export function findInPdf({ bytes, query }: { bytes: Uint8Array; query: string }) {
    const reads = bindOfficePdfReads({ library: {
        save: async () => { throw new Error('A search saves nothing'); },
        read: async () => ({ name: 'Agreement.pdf', mimeType: 'application/pdf', bytes }),
        listPdfs: async () => ({ items: [], cursor: null }),
    } });
    const context: CallContext = { scope: { ownerId: 'office-owner', workspaceId: 'workspace-a' }, principal: { kind: 'owner', ownerId: 'office-owner' },
        correlationId: 'office-correlation', traceId: 'office-trace' };
    return reads({ id: 'pdf.find', value: { id: '11111111-1111-4111-8111-111111111111', query }, context });
}

/** The text an upload is searched and summarised by. */
export async function readAsUpload({ bytes }: { bytes: Uint8Array }) {
    return (await createUnpdfDocumentTextExtractor({}).extract({ bytes, limits: { maxPages: 1, maxCharacters: 4_096 } })).text;
}
