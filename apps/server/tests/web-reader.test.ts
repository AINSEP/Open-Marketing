import { expect, it } from 'vitest';
import { createWebReader } from '../src/composition/web-reader.js';
import { webDefinitions } from '../src/om-tools/web.js';

const results = { results: [{ title: 'Spring offers', url: 'https://example.com/spring' }] };

it('hands a search to the Jini plugin and returns its results', async () => {
    const seen: unknown[] = [];
    const web = createWebReader({ loadSearch: async () => ({ default: { invoke: async ({ input }: { input: unknown }) => { seen.push(input); return results; } } }) });
    await expect(web.search({ query: 'spring offers', limit: 3 })).resolves.toEqual({ ok: true, value: results });
    expect(seen).toEqual([{ query: 'spring offers', limit: 3 }]);
});

it('keeps the reason when the search engine fails', async () => {
    const web = createWebReader({ loadSearch: async () => ({ default: { invoke: async () => { throw new Error('Search provider returned HTTP 503.'); } } }) });
    await expect(web.search({ query: 'spring offers' })).resolves.toMatchObject({ ok: false,
        error: { code: 'unavailable', message: 'Search provider returned HTTP 503.' } });
});

it('says plainly that the search engine refused', async () => {
    const web = createWebReader({ loadSearch: async () => ({ default: { invoke: async () => { throw new Error('Search provider returned an unrecognized results page.'); } } }) });
    await expect(web.search({ query: 'spring offers' })).resolves.toMatchObject({ ok: false,
        error: { code: 'unavailable', message: 'The public search engine refused an automated search.' } });
});

it('refuses to read an address on this computer', async () => {
    const web = createWebReader({ loadSearch: async () => ({}) });
    await expect(web.fetchPage({ page: { url: 'http://127.0.0.1/' }, workspaceId: 'workspace' }))
        .resolves.toMatchObject({ ok: false, error: { code: 'invalid_input' } });
});

it('offers both web tools only when the host supplies a reader', () => {
    expect(webDefinitions({})).toEqual([]);
    const web = createWebReader({ loadSearch: async () => ({}) });
    expect(webDefinitions({ web }).map(({ name, policy }) => [name, policy])).toEqual([['om_web_search', 'read'], ['om_web_fetch_page', 'read']]);
});
