import type { CallContext, ObserverPort } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { assetResponse, createPluginPage, pageResponse, readPluginPage, type PluginPageReader } from './plugin-page.js';
import { matchesRoute } from './route-match.js';

export type CalendarPageReader = PluginPageReader;
export const calendarEntryPath = 'ui/calendar.html';
export const calendarAssetPrefix = '/api/addons/v1/calendar-assets/';
const assetPath = /^\/api\/addons\/v1\/calendar-assets\/((?:[a-z0-9-]{1,40}\/){0,4}[a-z0-9-]{1,60}\.(?:js|css))$/;

/** The Calendar page also carries the workspace time zone. */
export function createCalendarPage(required: { reader: CalendarPageReader; timeZone?: string }) {
    const plugin = createPluginPage({ reader: required.reader, entryPath: calendarEntryPath, assetPrefix: calendarAssetPrefix });
    return {
        asset: plugin.asset,
        async page(input: { context: CallContext }): Promise<{ html: string; assets: string[]; timeZone?: string } | undefined> {
            const page = await plugin.page(input);
            return page && { ...page, ...(required.timeZone ? { timeZone: required.timeZone } : {}) };
        },
    };
}
export type CalendarPage = ReturnType<typeof createCalendarPage>;

/** Owner-authenticated GET handler for the Calendar fragment and its declared assets.
 * Composition selects this handler after cookie/origin auth.
 * @example await handleCalendarPageRequest({ request, context, calendar, observer });
 * @returns The fragment JSON, a declared asset, or a bounded error: 403 non-owner, 404 inactive or undeclared.
 * @complexity O(fragment or asset bytes); one verdict lookup per request.
 */
export async function handleCalendarPageRequest(required: { request: HttpRequest; context: CallContext; calendar: CalendarPage; observer: ObserverPort }): Promise<HttpResponse> {
    return readPluginPage({ ...required, label: 'Calendar', operation: 'calendar.page.read',
        read: ({ context }) => calendarResponse({ ...required, context }) });
}

async function calendarResponse(required: { request: HttpRequest; context: CallContext; calendar: CalendarPage }): Promise<HttpResponse | undefined> {
    if (matchesRoute({ request: required.request, route: 'GET /api/addons/v1/calendar-page' })) {
        const page = await required.calendar.page({ context: required.context });
        return page && pageResponse({ value: page });
    }
    const match = matchesRoute({ request: required.request, route: 'GET /api/addons/v1/calendar-assets/:path' }, { path: assetPath })
        ? assetPath.exec(required.request.path) : null;
    return match ? assetResponse({ asset: await required.calendar.asset({ context: required.context, path: match[1]! }) }) : undefined;
}
