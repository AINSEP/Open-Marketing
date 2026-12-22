import { DocumentTextExtractionError, type DocumentTextExtractorPort } from '@jini-ai/cms/media';
import type { AppError } from '@open-marketing/contracts';

/** Opening the document and its first page proves the PDF parses; the run reads the rest later. */
const ADMISSION_LIMITS = { maxPages: 1, maxCharacters: 4_096 };

/**
 * Jini's ingress only checks the `%PDF-` signature, so a damaged or password-protected file would
 * be stored and then fail the run that reads it. Refuse it at upload with a plain-language reason.
 * A missing optional extractor is not the file's fault and admits the upload unchanged.
 * @complexity One bounded parse of at most one page; no retry.
 */
export async function unreadablePdf(required: { bytes: Uint8Array; filename: string; extractor: DocumentTextExtractorPort },
    optional: { signal?: AbortSignal } = {}): Promise<AppError | undefined> {
    if (!/\.pdf$/i.test(required.filename)) return undefined;
    try {
        await required.extractor.extract({ bytes: required.bytes, limits: ADMISSION_LIMITS }, optional);
        return undefined;
    } catch (error) {
        if (!(error instanceof DocumentTextExtractionError) || error.code !== 'DOCUMENT_TEXT_FAILED') return undefined;
        return { code: 'invalid_input', message: `The PDF is damaged or password-protected (${error.message})`.slice(0, 1024), retryable: false };
    }
}
