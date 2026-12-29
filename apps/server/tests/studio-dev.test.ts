import { createNodeListener } from '@jini-ai/http-kit/node-listener';
import { expect, it } from 'vitest';
import { createStudioDevProxy } from '../src/composition/studio-dev.js';
import { createNodeHttpListener } from '../src/inbound/http.js';

it('preserves bare Vite worker flags and query encoding through the HTTP proxy', async () => {
    const listener = createNodeHttpListener({ host: '127.0.0.1', port: 0, ids: { next: () => 'fixture-request' },
        observer: { observe() {} }, effects: { createNodeListener, schedule: () => () => {} } });
    const proxy = createStudioDevProxy({ devUrl: 'http://127.0.0.1:5173/',
        fetch: async url => new Response(new URL(String(url)).search) });
    try {
        expect((await listener.start({ handle: request => proxy({ request }) })).ok).toBe(true);
        for (const query of ['?worker&v=abc', '?worker_file&type=module&label=a%20b&empty=']) {
            const response = await fetch(listener.origin({}) + '/fixture.js' + query);
            expect(response.status).toBe(200);
            expect(await response.text()).toBe(query);
        }
    } finally { await listener.stop({}); }
});
