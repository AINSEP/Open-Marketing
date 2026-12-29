/** A service's refusal can arrive as text that holds its whole JSON reply. A list of errors shows one
 * plain line of it; the whole text is kept with the error's details (see error-text.ts). */
import { z } from 'zod';

const reply = z.object({ message: z.string(), httpStatus: z.number().int().optional().catch(undefined),
    status: z.number().int().optional().catch(undefined) });
const envelope = z.object({ vendorError: reply.optional().catch(undefined), error: reply.optional().catch(undefined) });
const lineMaxChars = 160;
// The reply's own error number, which the status already covers.
const leadingNumber = /^\s*\(#?\d+\)\s*/;
// Words that only introduce a link, left over once the link is cut off.
const linkWords = /[\s,;:(-]*\b(?:(?:please )?(?:refer to|see|visit)|at)?[\s,;:(-]*$/i;

function answered({ text }: { text: string }): z.infer<typeof reply> | undefined {
    try {
        const found = envelope.safeParse(JSON.parse(text));
        return found.success ? found.data.vendorError ?? found.data.error : undefined;
    } catch { return undefined; /* Not JSON: the text is already what was said. */ }
}

/** The first sentence, without the reply's error number and without links. */
function firstSentence({ message }: { message: string }): string {
    const [beforeLink = '', ...links] = message.replace(leadingNumber, '').split(/https?:\/\//);
    const [sentence = ''] = (links.length ? beforeLink.replace(linkWords, '') : beforeLink).trim().split(/(?<=[.!?])\s|\n/);
    const said = sentence.replace(/[.!\s]+$/, '');
    return said === '[redacted]' ? '' : said;
}

function statusWords({ status }: { status: number | undefined }): string {
    return status !== undefined && status >= 500 ? 'The service answered with an error' : 'The service refused the request';
}

/** `undefined` when the text holds no such reply. `clean` masks the reply's message before it is cut to a
 * sentence or to length, so that a cut can never leave half of a secret behind. */
export function plainErrorLine({ text, clean }: { text: string; clean: (required: { text: string }) => string }): string | undefined {
    const at = text.indexOf('{');
    const found = at < 0 ? undefined : answered({ text: text.slice(at) });
    if (!found) return undefined;
    const status = found.httpStatus ?? found.status;
    const lead = text.slice(0, at).replace(/[\s:]+$/, '');
    const said = clean({ text: [lead, firstSentence({ message: clean({ text: found.message }) }) || statusWords({ status })].filter(Boolean).join(': ') });
    const short = said.length > lineMaxChars ? said.slice(0, lineMaxChars - 1).replace(/[\uD800-\uDBFF]$/u, '') + '…' : said;
    return status === undefined ? short : `${short} (${status})`;
}
