/** Browser effects for the chart hook; composition injects DOM, transport and runtime. */
import { chartProviderPageSchema, parseBoundary } from '@open-marketing/contracts';
import type { ChartProviderList, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import type { StudioChartDependencies } from './charts.js';

export interface StudioChartHost {
    readonly runtime: StudioRuntime;
    readInventory(required: { signal: AbortSignal }): Promise<Outcome<ChartProviderList>>;
    readonly loadStylesheet: StudioChartDependencies['loadStylesheet'];
    importModule(required: { url: string }): Promise<unknown>;
}
/** Catalog inventory and digest-addressed assets, using injected browser effects.
 * @example createBrowserChartHost({ document, api, runtime, importModule });
 */
export function createBrowserChartHost(required: {
    document: Document; api: Pick<StudioApiPort, 'tool'>; runtime: StudioRuntime;
    importModule: StudioChartHost['importModule'];
}): StudioChartHost {
    // Vite dev appends ?import to a variable import("/path"), and the asset route refuses any query, so
    // every dev-served chart fell back to its table. An absolute URL is left untouched by Vite.
    const importModule: StudioChartHost['importModule'] = ({ url }) => required.importModule({ url: new URL(url, required.document.location.origin).href });
    return { runtime: required.runtime, importModule,
        readInventory: input => readInventory({ ...required, signal: input.signal }),
        loadStylesheet: input => stylesheet({ ...required, ...input }),
    };
}
type BrowserInput = Parameters<typeof createBrowserChartHost>[0];
type InventoryPage = ReturnType<typeof chartProviderPageSchema.parse>;

/** Publish only a complete revision, bounded to 100 rows and 256 KiB across all pages. */
async function readInventory({ api, runtime, signal }: BrowserInput & { signal: AbortSignal }): Promise<Outcome<ChartProviderList>> {
    const providers: ChartProviderList['providers'] = [];
    const trace = { correlationId: runtime.ids.next({}), traceId: runtime.ids.next({}) };
    const encoder = new TextEncoder();
    let cursor: NonNullable<InventoryPage['nextCursor']> | undefined;
    let bytes = 15;
    while (!signal.aborted) {
        const parsed = await readPage({ api, runtime, signal, cursor, trace });
        if (!parsed.ok) return parsed;
        const page = parsed.value;
        if (!validPage({ page, offset: providers.length, revision: cursor?.revision })) return inventoryFailure({ code: 'protocol_mismatch' });
        bytes += page.providers.reduce((total, row) => total + encoder.encode(JSON.stringify(row)).length + 1, 0);
        if (bytes > 262144 || providers.length + page.providers.length > 100) return inventoryFailure({ code: 'limit_exceeded' });
        providers.push(...page.providers);
        if (!page.nextCursor) return { ok: true, value: { providers } };
        cursor = page.nextCursor;
    }
    return inventoryFailure({ code: 'cancelled' });
}

async function readPage({ api, runtime, signal, cursor, trace }: Pick<BrowserInput, 'api' | 'runtime'> & {
    signal: AbortSignal; cursor?: NonNullable<InventoryPage['nextCursor']>; trace: { correlationId: string; traceId: string };
}): Promise<Outcome<InventoryPage>> {
    const page: Record<string, NonNullable<InventoryPage['nextCursor']>> = {};
    if (cursor) page.cursor = cursor;
    const result = await api.tool?.({ call: { name: 'om_chart_providers_list', input: { page }, operationId: runtime.ids.next({}) }, trace, signal }).catch(() => { /* The inventory boundary returns a typed unavailable or cancelled result below. */ return undefined; });
    if (signal.aborted) return inventoryFailure({ code: 'cancelled' });
    if (!result) return inventoryFailure({ code: 'unavailable' });
    if (!result.ok) return result.error.code === 'expired' ? inventoryFailure({ code: 'unavailable' }) : result;
    if (result.value.status !== 'completed') return inventoryFailure({ code: 'unavailable' });
    return parseBoundary({ schema: chartProviderPageSchema, input: result.value.output });
}

function validPage({ page, revision, offset }: { page: InventoryPage; revision?: string; offset: number }): boolean {
    if (revision !== undefined && page.revision !== revision) return false;
    const next = page.nextCursor;
    return next === null || (page.providers.length > 0 && next.revision === page.revision && next.offset === offset + page.providers.length);
}

function inventoryFailure({ code }: { code: 'unavailable' | 'protocol_mismatch' | 'limit_exceeded' | 'cancelled' }): Outcome<never> {
    return { ok: false, error: { code, message: 'Chart providers unavailable', retryable: false } };
}

/** DOM event ABI is confined here; the link and all listeners/timers share one cleanup. */
function stylesheet(required: Pick<BrowserInput, 'document' | 'runtime'> & { url: string; signal: AbortSignal }): Promise<() => void> {
    if (required.signal.aborted) return Promise.reject(new Error('Chart snapshot disabled'));
    const link = required.document.createElement('link');
    link.rel = 'stylesheet';
    link.href = required.url;
    return new Promise((resolve, reject) => {
        const release = () => { link.remove(); required.signal.removeEventListener('abort', failed); };
        const finish = () => {
            link.removeEventListener('load', loaded); link.removeEventListener('error', failed);
            required.runtime.timers.cancel({ handle: timer });
        };
        const failed = () => { finish(); release(); reject(new Error('Chart stylesheet unavailable')); };
        const loaded = () => { finish(); resolve(release); };
        const timer = required.runtime.timers.schedule({ delayMs: 15000, callback: failed });
        link.addEventListener('load', loaded, { once: true });
        link.addEventListener('error', failed, { once: true });
        required.signal.addEventListener('abort', failed, { once: true });
        required.document.head.append(link);
    });
}
