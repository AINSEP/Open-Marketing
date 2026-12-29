import { expect, it, vi } from 'vitest';
import { withRouteFaults } from '../src/composition/route-faults.js';
import type { HttpRequest } from '../src/ports.js';

const request = ({ method, path }: { method: string; path: string }) => ({ method, path }) as HttpRequest;

it('fails only the named route and passes everything else through', async () => {
    const handle = vi.fn(async () => ({ status: 200, body: {} }));
    const faulted = withRouteFaults({ handle, faults: new Map([['http.approval', 'unavailable'], ['http.packageFiles', 'forbidden']]) });
    expect(await faulted(request({ method: 'POST', path: '/api/safety/approvals/a1/answer' }))).toMatchObject({ status: 503, body: { ok: false, error: { code: 'unavailable' } } });
    expect(await faulted(request({ method: 'GET', path: '/api/addons/v1/package-files' }))).toMatchObject({ body: { error: { code: 'forbidden' } } });
    expect(handle).not.toHaveBeenCalled();
    expect(await faulted(request({ method: 'GET', path: '/api/safety/approvals/a1' }))).toMatchObject({ status: 200 });
    expect(await faulted(request({ method: 'GET', path: '/api/assistant/settings' }))).toMatchObject({ status: 200 });
});

it('does nothing without faults', async () => {
    const handle = vi.fn(async () => ({ status: 200, body: {} }));
    expect(await withRouteFaults({ handle })(request({ method: 'POST', path: '/api/safety/approvals/a1/answer' }))).toMatchObject({ status: 200 });
});

it('holds the model catalog answer to show the loading state, then answers normally', async () => {
    const handle = vi.fn(async () => ({ status: 200, body: {} }));
    const wait = vi.fn(async (_required: { ms: number }) => { expect(handle).not.toHaveBeenCalled(); });
    const faulted = withRouteFaults({ handle, faults: new Map([['http.modelCatalogLoading', 'unavailable']]) }, { wait });
    expect(await faulted(request({ method: 'GET', path: '/api/assistant/settings' }))).toMatchObject({ status: 200 });
    expect(wait).toHaveBeenCalledWith({ ms: 20_000 });
});
