import { officeCommandSchema, officeReplySchema, parseBoundary, type CallContext, type ObserverPort, type Outcome } from '@open-marketing/contracts';
import type { HttpRequest, HttpResponse } from '../ports.js';
import type { Office } from '../composition/office.js';
import { requestBody, respond } from './owner.js';
import { assetResponse, pageFailure, pageNotFound, pageOwner, pageResponse, readPluginPage, type PluginPage, type PluginPageReader } from './plugin-page.js';
import { matchesRoute } from './route-match.js';

export const officeEntryPath = 'ui/office-built.html';
export const officeAssetPrefix = '/api/addons/v1/office-assets/';
export const officeCommandPath = '/api/addons/v1/office-command';
/** A slide markup drawing is the largest command input; Jini allows 8,000,000 characters for it. */
export const officeCommandMaxBytes = 8 * 1024 * 1024 + 64 * 1024;
const assetPath = /^\/api\/addons\/v1\/office-assets\/((?:[a-z0-9-]{1,40}\/){0,4}[A-Za-z0-9-]{1,60}(?:\.bundle)?\.(?:mjs|js|css))$/;
type OfficeRequest = { request: HttpRequest; context: CallContext; page: PluginPage; findVerdict: PluginPageReader['findVerdict']; run: Office['run']; observer: ObserverPort };

/** Owner-authenticated routes behind the Slides page: its fragment, its declared assets, and its commands.
 * Commands run Jini's slide tools as the signed-in user; file results travel as base64.
 * @example await handleOfficePageRequest({ request, context, page, findVerdict, run: office.run, observer });
 * @returns The fragment, an asset or a command reply; 403 non-owner, 404 inactive, otherwise the command's own failure.
 * @complexity O(response bytes); one verdict lookup per request.
 */
export async function handleOfficePageRequest(required: OfficeRequest): Promise<HttpResponse> {
    if (matchesRoute({ request: required.request, route: 'POST /api/addons/v1/office-command' })) return officeCommand(required);
    return readPluginPage({ ...required, label: 'Office', operation: 'office.page.read', read: ({ context }) => officeResponse({ ...required, context }) });
}

async function officeResponse(required: OfficeRequest): Promise<HttpResponse | undefined> {
    if (matchesRoute({ request: required.request, route: 'GET /api/addons/v1/office-page' })) {
        const page = await required.page.page({ context: required.context });
        return page && pageResponse({ value: page });
    }
    const match = matchesRoute({ request: required.request, route: 'GET /api/addons/v1/office-assets/:path' }, { path: assetPath })
        ? assetPath.exec(required.request.path) : null;
    return match ? assetResponse({ asset: await required.page.asset({ context: required.context, path: match[1]! }) }) : undefined;
}

async function officeCommand(required: OfficeRequest): Promise<HttpResponse> {
    const owner = pageOwner({ ...required, label: 'Office' });
    if (!owner.ok) return pageFailure({ status: owner.error.code === 'forbidden' ? 403 : 400, outcome: owner });
    if (!await required.findVerdict({ context: owner.value })) return pageNotFound({ label: 'Office' });
    const body = await requestBody(required);
    const command = body.ok ? parseBoundary({ schema: officeCommandSchema, input: body.value }) : body;
    if (!command.ok) return respond({ outcome: command, schema: officeReplySchema });
    const result = await required.run({ id: command.value.name, actor: 'user', context: owner.value, value: command.value.input, signal: required.request.signal });
    return respond({ outcome: result.ok ? { ok: true, value: officeReply({ value: result.value }) } satisfies Outcome<unknown> : result, schema: officeReplySchema });
}

function officeReply({ value }: { value: unknown }) {
    if (value instanceof Uint8Array) return { kind: 'bytes' as const, base64: Buffer.from(value).toString('base64') };
    const file = value as { name?: unknown; bytes?: unknown } | null | undefined;
    if (file?.bytes instanceof Uint8Array) return { kind: 'bytes' as const, base64: Buffer.from(file.bytes).toString('base64'), name: String(file.name) };
    return { kind: 'value' as const, value };
}
