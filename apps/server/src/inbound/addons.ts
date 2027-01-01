/** Authenticated owner routes for the one add-on upload/lifecycle flow. */
import { z } from 'zod';
import { addonPackageFilesQuerySchema } from '@open-marketing/contracts';
import type { createPackageInspection } from '../addon-package-files.js';
export type InspectableAddons = Addons & { packageFiles?: ReturnType<typeof createPackageInspection> };

import { addonKindSchema, addonListRequestSchema, appErrorSchema, callContextSchema, idSchema, installAddonSchema,
    parseBoundary, setAddonEnabledSchema, uninstallAddonSchema } from '@open-marketing/contracts';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { Addons } from '../addons.js';
import { addonFailure } from '../addons.js';
import type { OmTools } from '../om-tool-types.js';
import type { HttpRequest, HttpResponse } from '../ports.js';
import { dispatchOwnerTool } from './owner-tool.js';

/** Rechecks trusted owner scope before the lazy body reader, including direct/test callers.
 * Shared listener bounds only install JSON at 48 MiB; decoded bytes remain capped at 32 MiB.
 * @example await handleAddonRequest({ request, context: authenticatedOwner, addons });
 */
export async function handleAddonRequest(required: { request: HttpRequest; context: CallContext; addons: InspectableAddons; tools?: Pick<OmTools, 'dispatch'> }): Promise<HttpResponse> {
    const context = callContextSchema.safeParse(required.context);
    if (!context.success) return respond({ outcome: addonFailure({ code: 'invalid_input' }) });
    if (context.data.principal.kind !== 'owner' || context.data.principal.ownerId !== context.data.scope.ownerId) return respond({ outcome: addonFailure({ code: 'forbidden' }) });
    try {
        switch (required.request.method + ' ' + required.request.path) {
            case addonRoutes.package_files: return await packageFiles(required);
            case addonRoutes.packages: return list(required);
            case addonRoutes.install: return mutation({ ...required, schema: installAddonSchema, invoke: ({ value: request }) => required.addons.install({ context: required.context, request }) });
            case addonRoutes.set_enabled: return mutation({ ...required, schema: setAddonEnabledSchema, invoke: ({ value: request }) => required.addons.setEnabled({ context: required.context, request }) });
            case addonRoutes.uninstall: return mutation({ ...required, schema: uninstallAddonSchema, invoke: ({ value: input }) => dispatchOwnerTool({ ...required, name: 'addons_uninstall', input }) });
            default: return { status: 404, body: addonFailure({ code: 'not_implemented' }) };
        }
    } catch { return respond({ outcome: addonFailure({ code: 'unavailable' }) }); }
}

async function list(required: { request: HttpRequest; context: CallContext; addons: InspectableAddons }): Promise<HttpResponse> {
    const schema = z.strictObject({ limit: z.string().regex(/^\d{1,3}$/).default('25').transform(Number), cursor: idSchema.optional(), kind: addonKindSchema.optional() }).pipe(addonListRequestSchema);
    const parsed = parseBoundary({ schema, input: required.request.query ?? {} });
    return respond({ outcome: parsed.ok ? await required.addons.list({ context: required.context, query: parsed.value }) : parsed });
}

async function mutation<T>(required: { request: HttpRequest; schema: z.ZodType<T>; invoke(input: { value: T }): Promise<Outcome<unknown>> }): Promise<HttpResponse> {
    const body = required.request.readBody ? await required.request.readBody({}) : { ok: true as const, value: required.request.body };
    if (!body.ok) return respond({ outcome: body });
    const parsed = parseBoundary({ schema: required.schema, input: body.value });
    return respond({ outcome: parsed.ok ? await required.invoke({ value: parsed.value }) : addonFailure({ code: 'invalid_input' }) });
}

function respond(required: { outcome: Outcome<unknown> }): HttpResponse {
    if (required.outcome.ok) return { status: 200, body: required.outcome, headers: { 'cache-control': 'no-store' } };
    const status = { invalid_input: 400, unauthenticated: 401, forbidden: 403, expired: 409, conflict: 409,
        limit_exceeded: 413, unavailable: 503, not_implemented: 503, cancelled: 409, protocol_mismatch: 502 }[required.outcome.error.code];
    const diagnostic = appErrorSchema.safeParse(required.outcome.error);
    return { status, body: diagnostic.success ? { ok: false, error: diagnostic.data } : addonFailure({ code: required.outcome.error.code }), headers: { 'cache-control': 'no-store' } };
}

async function packageFiles(required: { request: HttpRequest; context: CallContext; addons: InspectableAddons }): Promise<HttpResponse> {
    const query = addonPackageFilesQuerySchema.safeParse(required.request.query ?? {});
    if (!query.success) return respond({ outcome: addonFailure({ code: 'invalid_input' }) });
    return respond({ outcome: await required.addons.packageFiles?.({ context: required.context, query: query.data }) ?? addonFailure({ code: 'unavailable' }) });
}

export const addonRoutes = {
    package_files: 'GET /api/addons/v1/package-files',
    packages: 'GET /api/addons/v1/packages',
    install: 'POST /api/addons/v1/install',
    set_enabled: 'POST /api/addons/v1/set-enabled',
    uninstall: 'POST /api/addons/v1/uninstall',
} as const;
