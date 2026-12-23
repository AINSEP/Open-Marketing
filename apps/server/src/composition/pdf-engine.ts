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

function afterPdfEngine<Input extends unknown[], Output>({ extract }: { extract: (...input: Input) => Promise<Output> }) {
    return async (...input: Input): Promise<Output> => {
        await sharePdfEngine({});
        return extract(...input);
    };
}

/** Jini's document text reader, for upload checks and models that take text only. */
export function createPdfTextExtractor(_required: Record<string, never>): DocumentTextExtractorPort {
    const extractor = createUnpdfDocumentTextExtractor({});
    return { ...extractor, extract: afterPdfEngine(extractor) };
}

/** Jini's file reader entry for PDF attachments. */
export const sharedEnginePdfExtractor = { ...pdfExtractor, extract: afterPdfEngine(pdfExtractor) };
