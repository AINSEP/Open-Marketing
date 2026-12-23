import type { DocumentTextExtractorPort } from '@jini-ai/cms/media';
import { createUnpdfDocumentTextExtractor } from '@jini-ai/cms/media/plugins/document-text/unpdf';
import { pdfExtractor } from '@jini-ai/file-processor/read/pdf';

let shared: Promise<void> | undefined;

/** Points unpdf at the pdfjs-dist build that Office uses. Both copies of pdf.js find their worker through
 * one global, so with two of them whichever loads first breaks the other one.
 * Call before a PDF read, never at start: it loads pdf.js. */
export function sharePdfEngine(_required: Record<string, never>) {
    return shared ??= import('unpdf')
        .then(({ definePDFJSModule }) => definePDFJSModule(() => import('pdfjs-dist/legacy/build/pdf.mjs')))
        .catch((error: unknown) => { shared = undefined; throw error; });
}

/** Jini's document text reader, for upload checks and models that take text only. */
export function createPdfTextExtractor(_required: Record<string, never>): DocumentTextExtractorPort {
    const reader = createUnpdfDocumentTextExtractor({});
    const extract: DocumentTextExtractorPort['extract'] = async (input, options) => {
        await sharePdfEngine({});
        return reader.extract(input, options);
    };
    return { ...reader, extract };
}

/** Jini's file reader entry for PDF attachments. */
export const sharedEnginePdfExtractor: typeof pdfExtractor = { ...pdfExtractor, extract: async (input, options) => {
    await sharePdfEngine({});
    return pdfExtractor.extract(input, options);
} };
