import { expect, it } from 'vitest';
import { createWebReader } from '../src/composition/web-reader.js';
import { webDefinitions } from '../src/om-tools/web.js';
import type { createNodeGuardedHttpPorts } from '@jini-ai/platform/http/guarded';
import type { CallContext, ToolCall } from '@open-marketing/contracts';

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

it('only connects to a private peer in an authenticated owner chat run and keeps redirect origins bounded', async () => {
    const context: CallContext = { scope: { workspaceId: 'workspace', ownerId: 'owner' }, correlationId: 'trace', traceId: 'trace',
        runId: 'owner-chat', principal: { kind: 'agent', runId: 'owner-chat', agentInstanceId: 'fixture' } };
    const connected: string[] = [];
    const redirects: Record<string, string> = {
        'https://public.example/to-lan': 'http://192.168.1.2/',
        'http://192.168.1.2/to-other-origin': 'http://192.168.1.2:8081/',
        'http://192.168.1.2/to-local-page': '/more',
        'http://192.168.1.2/to-metadata': 'http://169.254.169.254/',
    };
    const ports: ReturnType<typeof createNodeGuardedHttpPorts> = {
        clock: { nowMs: () => 1, timeoutSignal: () => new AbortController().signal },
        dns: { resolve: async ({ hostname }) => hostname === 'public.example' ? ['93.184.216.34'] : ['169.254.169.254'] },
        transport: { async requestPinned({ request }) {
            connected.push(request.url);
            const location = redirects[request.url];
            const headers: Record<string, string> = location ? { location } : { 'content-type': 'text/plain' };
            return { status: location ? 302 : 200, headers, bodyText: location ? '' : 'Fixture LAN page' };
        } },
    };
    const web = createWebReader({ loadSearch: async () => ({}) }, { ports });
    const tool = webDefinitions({ web, isAuthenticatedOwnerRun: ({ context: caller }) =>
        caller.principal.kind === 'agent' && caller.runId === context.runId }).find(definition => definition.name === 'om_web_fetch_page')!;
    const read = ({ url, caller = context }: { url: string; caller?: CallContext }) => tool.invoke({ context: caller, input: { url } satisfies ToolCall['input'] });
    const otherCallers: CallContext[] = ['delegated', 'scheduled', 'open-mode'].map(runId => ({
        ...context, runId, principal: { kind: 'agent', runId, agentInstanceId: 'fixture' },
    }));
    otherCallers.push({ ...context, runId: undefined, principal: { kind: 'service', serviceId: 'inbound' } });
    for (const url of ['http://127.0.0.1/', 'http://192.168.1.2/', 'http://[fd12::3]/']) {
        for (const caller of otherCallers)
            await expect(read({ url, caller })).resolves.toMatchObject({ ok: false, error: { code: 'invalid_input' } });
        await expect(read({ url })).resolves.toMatchObject({ ok: true, value: { content: 'Fixture LAN page' } });
    }
    const publicRedirect = 'https://public.example/to-lan';
    await expect(read({ url: publicRedirect, caller: otherCallers[0] })).resolves.toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    await expect(read({ url: publicRedirect })).resolves.toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    await expect(read({ url: 'http://192.168.1.2/to-local-page' })).resolves.toMatchObject({ ok: true, value: { finalUrl: 'http://192.168.1.2/more' } });
    for (const url of ['http://192.168.1.2/to-other-origin', 'http://192.168.1.2/to-metadata', 'http://169.254.169.254/',
        'http://[::ffff:169.254.169.254]/', 'http://[fd00:ec2:0:0:0:0:0:254]/', 'http://100.100.100.200/', 'http://168.63.129.16/', 'http://alias.example/']) {
        await expect(read({ url })).resolves.toMatchObject({ ok: false, error: { code: 'invalid_input' } });
    }
    expect(connected).toEqual(['http://127.0.0.1/', 'http://192.168.1.2/', 'http://[fd12::3]/',
        'https://public.example/to-lan', 'https://public.example/to-lan', 'http://192.168.1.2/to-local-page',
        'http://192.168.1.2/more', 'http://192.168.1.2/to-other-origin', 'http://192.168.1.2/to-metadata']);
});
