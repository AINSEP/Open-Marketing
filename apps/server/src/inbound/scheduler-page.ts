import type { CallContext, ObserverPort } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { assetResponse, createPluginPage, pageResponse, readPluginPage, type PluginPageReader } from './plugin-page.js';
import { matchesRoute } from './route-match.js';

export type SchedulerPageReader = PluginPageReader;
const assetPrefix = '/api/addons/v1/scheduler-assets/';
const assetPath = /^\/api\/addons\/v1\/scheduler-assets\/((?:[a-z0-9-]{1,40}\/){0,4}[a-z0-9-]{1,60}\.(?:js|css))$/;

export function createSchedulerPage(required: { reader: SchedulerPageReader }) {
    return createPluginPage({ reader: required.reader, entryPath: 'ui/scheduler.html', assetPrefix });
}
export type SchedulerPage = ReturnType<typeof createSchedulerPage>;

/** Owner-authenticated GET handler for the Scheduler fragment and its declared assets.
 * @example await handleSchedulerPageRequest({ request, context, page, observer });
 * @returns The fragment JSON, a declared asset, or a bounded error: 403 non-owner, 404 inactive or undeclared.
 * @complexity O(fragment or asset bytes); one verdict lookup per request.
 */
export async function handleSchedulerPageRequest(required: { request: HttpRequest; context: CallContext; page: SchedulerPage; observer: ObserverPort }): Promise<HttpResponse> {
    return readPluginPage({ ...required, label: 'Scheduler', operation: 'routines.page.read',
        read: ({ context }) => schedulerResponse({ ...required, context }) });
}

async function schedulerResponse(required: { request: HttpRequest; context: CallContext; page: SchedulerPage }): Promise<HttpResponse | undefined> {
    if (matchesRoute({ request: required.request, route: 'GET /api/addons/v1/scheduler-page' })) {
        const value = await required.page.page({ context: required.context });
        return value && pageResponse({ value });
    }
    const match = matchesRoute({ request: required.request, route: 'GET /api/addons/v1/scheduler-assets/:path' }, { path: assetPath })
        ? assetPath.exec(required.request.path) : null;
    return match ? assetResponse({ asset: await required.page.asset({ context: required.context, path: match[1]! }) }) : undefined;
}
