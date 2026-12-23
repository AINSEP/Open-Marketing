import { fetchWebPage, htmlToMarkdown, readWebFetchInput } from '@jini-ai/platform/web';
import { expect, it } from 'vitest';
import { fitsToolOutput } from '../src/om-tool-schema.js';
import { fitPage } from '../src/om-tools/web-page-fit.js';

type Ports = Parameters<typeof fetchWebPage>[0]['ports'];
interface Read { content: string; links: unknown[]; images: unknown[]; truncated: boolean; linksTruncated: boolean; imagesTruncated: boolean }

/** Jini's own page reader over a fake client, so the result has the real shape. */
async function read({ html }: { html: string }) {
    const httpClient = { send: async () => ({ status: 200, headers: { 'content-type': 'text/html' }, bodyText: html,
        finalUrl: 'https://example.com/' }) } as unknown as Ports['httpClient'];
    return fetchWebPage({ input: readWebFetchInput({ url: 'https://example.com/', maxChars: 50000 }),
        ports: { httpClient, htmlToMarkdown, nowMs: () => 0 }, rateLimitScope: 'workspace' });
}

it('fits a page full of long links and images into one tool result', async () => {
    const long = 'a'.repeat(150);
    const html = '<html><body>' + Array.from({ length: 500 }, (_, index) => `<a href="/${long}/${index}">link</a>`).join('')
        + Array.from({ length: 300 }, (_, index) => `<img src="/${long}/${index}.png" alt="picture">`).join('') + '</body></html>';
    const page = await read({ html });
    expect(fitsToolOutput({ value: page })).toBe(false);
    const fitted = fitPage({ page }) as Read;
    expect(fitsToolOutput({ value: fitted })).toBe(true);
    expect(fitted).toMatchObject({ imagesTruncated: true, linksTruncated: true });
});

it.each(['日本語の文章', 'نص عربي طويل', '𠮷'])('cuts long %s text to fit without splitting a character', async sample => {
    const page = await read({ html: '<html><body><p>' + sample.repeat(50000) + '</p></body></html>' });
    const fitted = fitPage({ page }) as Read;
    expect(fitsToolOutput({ value: fitted })).toBe(true);
    expect(fitted.truncated).toBe(true);
    expect(fitted.content.length).toBeGreaterThan(5000);
    expect(fitted.content.isWellFormed()).toBe(true);
});

it('leaves a small page as it is', async () => {
    const page = await read({ html: '<html><body><p>Hello</p></body></html>' });
    expect(fitPage({ page })).toBe(page);
});
