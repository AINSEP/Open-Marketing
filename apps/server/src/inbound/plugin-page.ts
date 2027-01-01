import { callContextSchema } from '@open-marketing/contracts';
import type { CallContext, ObserverPort, Outcome } from '@open-marketing/contracts';
import { addonBoundary, addonFailure } from '../addons.js';
import type { HttpRequest, HttpResponse } from '../ports.js';

/** Host side of a bundled plugin's page. `findVerdict` is the add-on catalog's trusted page lookup
 * (findTrustedPluginPackages with requireActive, scoped to the caller's workspace): undefined unless the
 * bundled plugin is switched on and still carries the shipped digest.
 * `readFragment` and `readAsset` are readAgentPluginHtmlFragment and readAgentPluginAsset from
 * `@jini-ai/agent-plugins/html-fragment`; both throw for a refused entry or an undeclared asset.
 */
export type PluginPageReader = {
    findVerdict(required: { context: CallContext }): Promise<object | undefined>;
    readFragment(required: { plugin: object; entryPath: string }): Promise<{ html: string; assets: readonly string[] }>;
    readAsset(required: { plugin: object; assetPath: string }): Promise<{ body: Uint8Array; contentType: string; headers?: Readonly<Record<string, string>> }>;
};
const headers = { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' };

/** Read each verdict object's fragment once and share that read. The Jini reader admits assets per
 * verdict object and lets only its newest read of an entry succeed, while page files asked for together
 * can share one verdict, so a second read would refuse the first and take its assets away meanwhile.
 * A new verdict reads the fragment again before any asset is served; a failed read is not kept. */
export function createPluginPage(required: { reader: PluginPageReader; entryPath: string; assetPrefix: string }) {
    const reads = new WeakMap<object, ReturnType<PluginPageReader['readFragment']>>();
    const fragment = ({ plugin }: { plugin: object }) => {
        const stored = reads.get(plugin);
        if (stored) return stored;
        const read = required.reader.readFragment({ plugin, entryPath: required.entryPath });
        reads.set(plugin, read);
        read.catch(() => /* Evict failed reads for retry while callers receive the original rejection. */ reads.delete(plugin));
        return read;
    };
    return {
        async page(input: { context: CallContext }): Promise<{ html: string; assets: string[] } | undefined> {
            const plugin = await required.reader.findVerdict(input);
            if (!plugin) return undefined;
            const read = await fragment({ plugin });
            return { html: read.html, assets: read.assets.map(path => required.assetPrefix + path) };
        },
        async asset(input: { context: CallContext; path: string }) {
            const plugin = await required.reader.findVerdict({ context: input.context });
            if (!plugin) return undefined;
            await fragment({ plugin });
            return required.reader.readAsset({ plugin, assetPath: input.path });
        },
    };
}
export type PluginPage = ReturnType<typeof createPluginPage>;

/** Check the caller, then run one owner-authenticated GET for a plugin page or a declared asset.
 * No response is cached and the verdict lookup reads the plugin's switch on every request, so disabling the
 * plugin closes the page and its assets on the next one.
 * @returns The response from `read`, or a bounded error: 403 non-owner, 404 inactive or undeclared.
 */
export async function readPluginPage(required: { request: HttpRequest; context: CallContext; observer: ObserverPort;
    label: string; operation: string; read(input: { context: CallContext }): Promise<HttpResponse | undefined> }): Promise<HttpResponse> {
    const owner = pageOwner(required);
    if (!owner.ok) return pageFailure({ status: owner.error.code === 'forbidden' ? 403 : 400, outcome: owner });
    if (required.request.method !== 'GET' || Object.keys(required.request.query ?? {}).length) {
        return pageFailure({ status: 400, outcome: addonFailure({ code: 'invalid_input', message: required.label + ' page routes accept only GET without a query string' }) });
    }
    const result = await addonBoundary({ context: owner.value, dependencies: required, operation: required.operation, run: async () => {
        try {
            return { ok: true, value: await required.read({ context: owner.value }) ?? pageNotFound(required) };
        } catch {
            // The Jini reader throws one refusal for unsafe fragments and undeclared assets; never echo paths.
            return { ok: true, value: pageNotFound(required) };
        }
    } });
    return result.ok ? result.value : pageFailure({ status: 503, outcome: result });
}

/** Only the workspace owner may use a plugin page. */
export function pageOwner(required: { context: CallContext; label: string }): Outcome<CallContext> {
    const context = callContextSchema.safeParse(required.context);
    if (!context.success) return addonFailure({ code: 'invalid_input' });
    const { principal, scope } = context.data;
    return principal.kind === 'owner' && principal.ownerId === scope.ownerId ? { ok: true, value: context.data }
        : addonFailure({ code: 'forbidden', message: 'Only the workspace owner can open the ' + required.label.toLowerCase() + ' page' });
}

export function pageResponse(required: { value: unknown }): HttpResponse {
    return { status: 200, body: { ok: true, value: required.value }, headers };
}

export function assetResponse({ asset }: { asset: Awaited<ReturnType<PluginPage['asset']>> }): HttpResponse | undefined {
    return asset && { status: 200, body: Buffer.from(asset.body), contentType: asset.contentType, headers: { ...asset.headers, ...headers } };
}

export function pageNotFound(required: { label: string }): HttpResponse {
    return pageFailure({ status: 404, outcome: addonFailure({ code: 'invalid_input', message: 'The ' + required.label + ' plugin is not active, or its page does not declare this asset' }) });
}

export function pageFailure(required: { status: number; outcome: Outcome<unknown> }): HttpResponse {
    return { status: required.status, body: required.outcome, headers: { 'cache-control': 'no-store' } };
}
