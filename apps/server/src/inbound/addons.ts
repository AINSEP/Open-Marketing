/** Authenticated owner routes for the one add-on upload/lifecycle flow. */
import { z } from 'zod';
import { realpath } from 'node:fs/promises';
import { relative, resolve, sep } from 'node:path';
import { readPluginPackageFiles } from '@jini-ai/plugins/host/node';
import { addonPackageFilesSchema, addonPackageFilesQuerySchema } from '@open-marketing/contracts';

/** Composition resolves a catalog record; user-supplied paths never cross this port. */
export type InspectableAddons = Addons & { packageDirectory?: (required: {
    context: CallContext; query: z.infer<typeof addonPackageFilesQuerySchema>;
}) => Promise<{ rootDir: string; containerDir: string }> };

import { addonKindSchema, addonListRequestSchema, appErrorSchema, callContextSchema, idSchema, installAddonSchema,
    parseBoundary, setAddonEnabledSchema, uninstallAddonSchema } from '@open-marketing/contracts';
import type { CallContext, Outcome } from '@open-marketing/contracts';
import type { Addons } from '../addons.js';
import { addonFailure } from '../addons.js';
import type { HttpRequest, HttpResponse } from '../ports.js';

/** Rechecks trusted owner scope before the lazy body reader, including direct/test callers.
 * Shared listener bounds only install JSON at 48 MiB; decoded bytes remain capped at 32 MiB.
 * @example await handleAddonRequest({ request, context: authenticatedOwner, addons });
 */
export async function handleAddonRequest(required: { request: HttpRequest; context: CallContext; addons: InspectableAddons }): Promise<HttpResponse> {
    const context = callContextSchema.safeParse(required.context);
    if (!context.success) return respond({ outcome: addonFailure({ code: 'invalid_input' }) });
    if (context.data.principal.kind !== 'owner' || context.data.principal.ownerId !== context.data.scope.ownerId) return respond({ outcome: addonFailure({ code: 'forbidden' }) });
    try {
        switch (required.request.method + ' ' + required.request.path) {
            case addonRoutes.package_files: return await packageFiles(required);
            case addonRoutes.packages: return list(required);
            case addonRoutes.install: return mutation({ ...required, schema: installAddonSchema, invoke: ({ value: request }) => required.addons.install({ context: required.context, request }) });
            case addonRoutes.set_enabled: return mutation({ ...required, schema: setAddonEnabledSchema, invoke: ({ value: request }) => required.addons.setEnabled({ context: required.context, request }) });
            case addonRoutes.uninstall: return mutation({ ...required, schema: uninstallAddonSchema, invoke: ({ value: request }) => required.addons.uninstall({ context: required.context, request }) });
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
    if (!body.ok) return respond({ outcome: body, path: required.request.path });
    const parsed = parseBoundary({ schema: required.schema, input: body.value });
    return respond({ outcome: parsed.ok ? await required.invoke({ value: parsed.value }) : addonFailure({ code: 'invalid_input' }),
        path: required.request.path });
}

function respond(required: { outcome: Outcome<unknown>; path?: string }): HttpResponse {
    if (required.outcome.ok) return { status: 200, body: required.outcome, headers: { 'cache-control': 'no-store' } };
    const status = { invalid_input: 400, unauthenticated: 401, forbidden: 403, expired: 409, conflict: 409,
        limit_exceeded: 413, unavailable: 503, not_implemented: 503, cancelled: 409, protocol_mismatch: 502 }[required.outcome.error.code];
    const diagnostic = required.path === '/api/addons/v1/install' ? appErrorSchema.safeParse(required.outcome.error) : undefined;
    return { status, body: diagnostic?.success ? { ok: false, error: diagnostic.data } : addonFailure({ code: required.outcome.error.code }), headers: { 'cache-control': 'no-store' } };
}

/** Owner-only read: bounded Jini traversal, then conservative path/content privacy filtering.
 * @complexity <=1024 entries, 256 files, 256 KiB/file and 2 MiB total; no executable imports.
 */
async function packageFiles(required: { request: HttpRequest; context: CallContext; addons: InspectableAddons }): Promise<HttpResponse> {
    const query = addonPackageFilesQuerySchema.safeParse(required.request.query ?? {});
    if (!query.success) return respond({ outcome: addonFailure({ code: 'invalid_input' }) });
    if (!required.addons.packageDirectory) return respond({ outcome: addonFailure({ code: 'unavailable' }) });
    const directory = await required.addons.packageDirectory({ context: required.context, query: query.data });
    const root = await realpath(directory.rootDir);
    const listing = await readPluginPackageFiles({ input: directory }, { limits: { maxFiles: 256, maxEntries: 1024, maxFileBytes: 262144, maxTotalBytes: 2097152 } });
    const files = [];
    for (const file of listing.files) {
        if (await visiblePackageFile({ root, file })) files.push(file);
    }
    const value = addonPackageFilesSchema.parse({ files, truncated: listing.truncated });
    return respond({ outcome: { ok: true, value } });
}

/** Never publish credential stores, private material, linked files, or secret-shaped content.
 * A second realpath check also rejects parent directories linked outside the package.
 */
async function visiblePackageFile(required: { root: string; file: { relativePath: string; content: string | null; omitted: string | null } }): Promise<boolean> {
    const path = required.file.relativePath;
    if (/(^|[/\\])(?:\.[^/\\]+|node_modules|data|memory|private|credentials?|secrets?|tokens?|auth|oauth)(?:[/\\.]|$)/i.test(path)) return false;
    if (/(?:secret|credential|password|token|private[-_]?key|\.(?:pem|key|p12|pfx|sqlite3?|db|keystore|jks|kdbx)$)/i.test(path)) return false;
    if (required.file.omitted === 'symlink') return false;
    if (secretContent({ content: required.file.content })) return false;
    try {
        const real = await realpath(resolve(required.root, path));
        const local = relative(required.root, real);
        return local !== '..' && !local.startsWith('..' + sep) && !local.startsWith(sep);
    } catch { return false; }
}

function secretContent(required: { content: string | null }): boolean {
    if (required.content === null) return false;
    return /-----BEGIN [A-Z ]*PRIVATE KEY-----|(?:api[_-]?key|access[_-]?token|refresh[_-]?token|client[_-]?secret|secret|password|authorization)["'\s]*[:=]\s*["']?[^\s"',}]{4,}|(?:sk-|ghp_|github_pat_|xox[baprs]-)[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|https?:\/\/[^\s/:]+:[^\s/@]+@/i.test(required.content);
}

export const addonRoutes = {
    package_files: 'GET /api/addons/v1/package-files',
    packages: 'GET /api/addons/v1/packages',
    install: 'POST /api/addons/v1/install',
    set_enabled: 'POST /api/addons/v1/set-enabled',
    uninstall: 'POST /api/addons/v1/uninstall',
} as const;
