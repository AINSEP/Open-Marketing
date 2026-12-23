import { definePDFJSModule } from 'unpdf';

let shared: Promise<void> | undefined;

/** Points unpdf at the pdfjs-dist build that Office uses. Both copies of pdf.js find their worker through
 * one global, so with two of them whichever loads first breaks the other one. */
export function sharePdfEngine(_required: Record<string, never>) {
    return shared ??= definePDFJSModule(() => import('pdfjs-dist/legacy/build/pdf.mjs'))
        .catch((error: unknown) => { shared = undefined; throw error; });
}
