import { callContextSchema } from '@open-marketing/contracts';
import type { CallContext, ObserverPort, Outcome } from '@open-marketing/contracts';
import { addonBoundary, addonFailure } from '../addons.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { matchesRoute } from './route-match.js';

/** Host side of the Jini Calendar page. `findVerdict` is the add-on catalog's trusted page lookup
 * (findTrustedPluginPackages with requireActive, scoped to the caller's workspace): undefined unless the
 * bundled Calendar is switched on and still carries the shipped digest.
 * `readFragment` and `readAsset` are readAgentPluginHtmlFragment and readAgentPluginAsset from
 * `@jini-ai/agent-plugins/html-fragment`; both throw for a refused entry or an undeclared asset.
 */
export type CalendarPageReader = {
    findVerdict(required: { context: CallContext }): Promise<object | undefined>;
    readFragment(required: { plugin: object; entryPath: string }): Promise<{ html: string; assets: readonly string[] }>;
    readAsset(required: { plugin: object; assetPath: string }): Promise<{ body: Uint8Array; contentType: string; headers?: Readonly<Record<string, string>> }>;
};

export const calendarEntryPath = 'ui/calendar.html';
export const calendarAssetPrefix = '/api/addons/v1/calendar-assets/';
const assetPath = /^\/api\/addons\/v1\/calendar-assets\/((?:[a-z0-9-]{1,40}\/){0,4}[a-z0-9-]{1,60}\.(?:js|css))$/;
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

/** Remember which verdict objects have had their fragment read. The Jini reader admits assets per
 * verdict object, so a new verdict must read the fragment again before any asset is served. */
export function createCalendarPage(required: { reader: CalendarPageReader; timeZone?: string }) {
    const fragmentRead = new WeakSet<object>();
    const fragment = async ({ plugin }: { plugin: object }) => {
        const read = await required.reader.readFragment({ plugin, entryPath: calendarEntryPath });
        fragmentRead.add(plugin);
        return read;
    };
    return {
        async page(input: { context: CallContext }): Promise<{ html: string; assets: string[]; timeZone?: string } | undefined> {
            const plugin = await required.reader.findVerdict(input);
            if (!plugin) return undefined;
            const read = await fragment({ plugin });
            return { html: read.html, assets: read.assets.map(path => calendarAssetPrefix + path), ...(required.timeZone ? { timeZone: required.timeZone } : {}) };
        },
        async asset(input: { context: CallContext; path: string }) {
            const plugin = await required.reader.findVerdict({ context: input.context });
            if (!plugin) return undefined;
            if (!fragmentRead.has(plugin)) await fragment({ plugin });
            return required.reader.readAsset({ plugin, assetPath: input.path });
        },
    };
}
export type CalendarPage = ReturnType<typeof createCalendarPage>;

/** Owner-authenticated GET handler for the Calendar fragment and its declared assets.
 * Composition selects this handler after cookie/origin auth. Nothing is cached, so disabling the
 * plugin closes the page and its assets on the next request.
 * @example await handleCalendarPageRequest({ request, context, calendar, observer });
 * @returns The fragment JSON, a declared asset, or a bounded error: 403 non-owner, 404 inactive or undeclared.
 * @complexity O(fragment or asset bytes); one verdict lookup per request.
 */
export async function handleCalendarPageRequest(required: { request: HttpRequest; context: CallContext; calendar: CalendarPage; observer: ObserverPort }): Promise<HttpResponse> {
    const context = callContextSchema.safeParse(required.context);
    if (!context.success) return failureResponse({ status: 400, outcome: addonFailure({ code: 'invalid_input' }) });
    if (context.data.principal.kind !== 'owner' || context.data.principal.ownerId !== context.data.scope.ownerId) {
        return failureResponse({ status: 403, outcome: addonFailure({ code: 'forbidden', message: 'Only the workspace owner can open the calendar page' }) });
    }
    if (required.request.method !== 'GET' || Object.keys(required.request.query ?? {}).length) {
        return failureResponse({ status: 400, outcome: addonFailure({ code: 'invalid_input', message: 'Calendar page routes accept only GET without a query string' }) });
    }
    const result = await addonBoundary({ context: context.data, dependencies: required, operation: 'calendar.page.read', run: async () => {
        try {
            return { ok: true, value: await calendarResponse({ ...required, context: context.data }) };
        } catch {
            // The Jini reader throws one refusal for unsafe fragments and undeclared assets; never echo paths.
            return { ok: true, value: notFound() };
        }
    } });
    return result.ok ? result.value : failureResponse({ status: 503, outcome: result });
}

async function calendarResponse(required: { request: HttpRequest; context: CallContext; calendar: CalendarPage }): Promise<HttpResponse> {
    if (matchesRoute({ request: required.request, route: 'GET /api/addons/v1/calendar-page' })) {
        const page = await required.calendar.page({ context: required.context });
        return page ? { status: 200, body: { ok: true, value: page }, headers } : notFound();
    }
    const match = matchesRoute({ request: required.request, route: 'GET /api/addons/v1/calendar-assets/:path' }, { path: assetPath })
        ? assetPath.exec(required.request.path) : null;
    const asset = match ? await required.calendar.asset({ context: required.context, path: match[1]! }) : undefined;
    return asset ? { status: 200, body: Buffer.from(asset.body), contentType: asset.contentType, headers: { ...asset.headers, ...headers } } : notFound();
}

function notFound(): HttpResponse {
    return failureResponse({ status: 404, outcome: addonFailure({ code: 'invalid_input', message: 'The Calendar plugin is not active, or its page does not declare this asset' }) });
}

function failureResponse(required: { status: number; outcome: Outcome<unknown> }): HttpResponse {
    return { status: required.status, body: required.outcome, headers: { 'cache-control': 'no-store' } };
}
