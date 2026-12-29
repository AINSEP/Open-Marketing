import { expect, it, vi } from 'vitest';
import { createStudioDevProxy } from '../src/composition/studio-dev.js';

/** The URL Vite is asked for when the server received `path` with this parsed query. */
async function forwarded(required: { path: string; query: Record<string, string> }): Promise<string> {
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(''));
    const source = createStudioDevProxy({ devUrl: 'http://127.0.0.1:5199/', fetch });
    await source({ request: { method: 'GET', path: required.path, query: required.query, signal: new AbortController().signal } });
    return String(fetch.mock.calls[0]?.[0]);
}

it('keeps a valueless Vite flag bare, so a ?worker import returns a worker constructor', async () => {
    expect(await forwarded({ path: '/@fs/pdf/worker.js', query: { worker: '' } }))
        .toBe('http://127.0.0.1:5199/@fs/pdf/worker.js?worker');
    expect(await forwarded({ path: '/@fs/pdf/worker.js', query: { worker_file: '', type: 'module' } }))
        .toBe('http://127.0.0.1:5199/@fs/pdf/worker.js?worker_file&type=module');
});

it('forwards parameters that carry a value unchanged', async () => {
    expect(await forwarded({ path: '/src/main.ts', query: { t: '1798528111549', v: 'a=b&c' } }))
        .toBe('http://127.0.0.1:5199/src/main.ts?t=1798528111549&v=a%3Db%26c');
});
