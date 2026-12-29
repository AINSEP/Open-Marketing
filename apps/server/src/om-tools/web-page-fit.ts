import { z } from 'zod';
import { fitsToolOutput } from '../om-tool-schema.js';

const listsSchema = z.looseObject({ content: z.string(), links: z.array(z.unknown()), images: z.array(z.unknown()),
    stylesheets: z.array(z.unknown()) });
type Page = z.infer<typeof listsSchema>;

/** A page read can carry hundreds of links and images on top of its text, more than one tool result
 * holds. Cuts images first, then links, then the less useful page facts, then the text, and raises the
 * reader's own flag for each thing cut. A result that already fits, or is not a page, is returned as is.
 * @example fitPage({ page }) // { ..., images: firstFew, imagesTruncated: true }
 * @complexity O(n log n) in the page size: each list is halved and the text length is binary searched.
 */
export function fitPage({ page }: { page: unknown }): unknown {
    if (fitsToolOutput({ value: page })) return page;
    const parsed = listsSchema.safeParse(page);
    if (!parsed.success) return page;
    const images = cutList({ page: parsed.data, key: 'images', flag: 'imagesTruncated' });
    const links = cutList({ page: images, key: 'links', flag: 'linksTruncated' });
    return cutContent({ page: dropExtras({ page: links }) });
}

function cutList({ page, key, flag }: { page: Page; key: 'images' | 'links'; flag: string }): Page {
    let next = page;
    while (next[key].length > 0 && !fitsToolOutput({ value: next }))
        next = { ...next, [key]: next[key].slice(0, Math.floor(next[key].length / 2)), [flag]: true };
    return next;
}

function dropExtras({ page }: { page: Page }): Page {
    if (fitsToolOutput({ value: page })) return page;
    const short = ({ value }: { value: unknown }) => typeof value === 'string' ? value.slice(0, 500) : value;
    return { ...page, stylesheets: [], meta: {}, title: short({ value: page.title }), description: short({ value: page.description }), truncated: true };
}

/** Keeps the longest start of the text that fits, never half of a two-unit character. */
function cutContent({ page }: { page: Page }): Page {
    if (fitsToolOutput({ value: page })) return page;
    const cut = ({ length }: { length: number }) => ({ ...page, content: page.content.slice(0, length).replace(/[\uD800-\uDBFF]$/, ''), truncated: true });
    let low = 0;
    let high = page.content.length;
    while (low < high) {
        const middle = Math.ceil((low + high) / 2);
        if (fitsToolOutput({ value: cut({ length: middle }) })) low = middle;
        else high = middle - 1;
    }
    return cut({ length: low });
}
