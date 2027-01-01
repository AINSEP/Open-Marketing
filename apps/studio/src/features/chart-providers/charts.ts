/** Provider snapshots for composition; pages and chat never own plugin admission or loading. */
import { chartProviderListSchema } from '@open-marketing/contracts';
import type { ChartProviderDescriptor, Outcome } from '@open-marketing/contracts';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import { chartKindProblem, type ChartInstance, type ChartProvider, type ChartProviderEntry, type ChartSpec } from '@jini-ai/core/contracts/charts';
import { loadChartProvider } from '@jini-ai/ui/charts/browser';

export interface StudioChartDependencies {
    /** Abort the previous snapshot on disable/replacement/unmount. Host owns any load deadline. */
    readonly signal: AbortSignal;
    /** Installs CSS and returns its removal callback; the document is supplied by composition. */
    readonly loadStylesheet: (required: { url: string; signal: AbortSignal }) => Promise<() => void>;
}
type ProviderInput = { descriptor: ChartProviderDescriptor; importModule: (required: { url: string }) => Promise<unknown>; dependencies: StudioChartDependencies };
type ChartSupport = NonNullable<ChartProviderEntry['supports']>;

/** Validate server inventory before any effect; imports/CSS load lazily through Jini's provider ABI.
 * Abort revokes old mounts and releases their CSS, including loads that finish after disable.
 * Empty inventories and failed providers use Jini's data-table fallback.
 * @example await loadStudioChartProviders({ descriptors, importModule, dependencies: { signal, loadStylesheet } });
 * @returns Immutable Jini registry, or invalid_input; provider load failures reach Jini's fallback.
 * @complexity O(providers), <=100 entries; one module/CSS load per used entry per snapshot.
 */
export async function loadStudioChartProviders(required: { descriptors: unknown; importModule: ProviderInput['importModule']; dependencies: StudioChartDependencies }): Promise<Outcome<ChartProviderRegistry>> {
    const parsed = chartProviderListSchema.safeParse({ providers: required.descriptors });
    if (!parsed.success) return invalidInventory();
    const descriptors = parsed.data.providers;
    if (new Set(descriptors.map(row => row.id)).size !== descriptors.length) return invalidInventory();
    if (descriptors.some(row => !row.javascript.startsWith('/api/addons/v1/chart-assets/' + row.digest + '/'))) return invalidInventory();
    const providers = descriptors.map(descriptor => providerEntry({ ...required, descriptor }));
    return { ok: true, value: createChartProviderRegistry({ providers }) };
}

/** Jini selects synchronously, so module admission becomes available after the first lazy load. */
function providerEntry(required: ProviderInput): ChartProviderEntry<HTMLElement> {
    const { id, kinds } = required.descriptor;
    let pending: Promise<ChartProvider<HTMLElement>> | undefined;
    let predicate: ChartSupport | undefined;
    const supports: ChartSupport = input => {
        try { return predicate?.(input) !== false; }
        catch { /* A broken support probe cannot claim this chart. */ return false; }
    };
    return { id, kinds, enabled: true, supports,
        load: () => pending ??= loadProvider(required).then(provider => {
            predicate = moduleSupport({ provider });
            return revocableProvider({ provider, signal: required.dependencies.signal, id, supports });
        }) };
}

function moduleSupport({ provider }: { provider: ChartProvider<HTMLElement> }): ChartSupport | undefined {
    // The shipped Recharts ABI predates the generic export name.
    const module = provider as ChartProvider<HTMLElement> & { supports?: unknown; supportsRechartsSpec?: unknown };
    const candidate = module.supports ?? module.supportsRechartsSpec;
    return typeof candidate === 'function' ? candidate as ChartSupport : undefined;
}

/** A stylesheet is released on load failure or snapshot abort; late completions cannot mount. */
async function loadProvider(required: ProviderInput): Promise<ChartProvider<HTMLElement>> {
    const { signal } = required.dependencies;
    assertActive({ signal });
    let release: (() => void) | undefined;
    const cleanup = () => { const previous = release; release = undefined; previous?.(); };
    signal.addEventListener('abort', cleanup, { once: true });
    try {
        if (required.descriptor.stylesheet) release = await required.dependencies.loadStylesheet({ url: required.descriptor.stylesheet, signal });
        assertActive({ signal });
        const provider = await loadChartProvider({ url: required.descriptor.javascript }, { importModule: required.importModule });
        assertActive({ signal });
        return provider;
    } catch (error) {
        signal.removeEventListener('abort', cleanup);
        cleanup();
        throw error;
    }
}

/** Foreign mount/update/destroy ABI is wrapped once. Revocation reports through Jini's onError
 * so mounted charts reveal the table immediately; a disabled snapshot cannot mount again.
 */
function revocableProvider(required: { provider: ChartProvider<HTMLElement>; signal: AbortSignal; id: string; supports: ChartSupport }): ChartProvider<HTMLElement> {
    return { mount(input, options) {
        assertActive(required);
        input = { ...input, spec: providerSpec({ spec: input.spec }) };
        if (!required.supports({ spec: input.spec })) throw new Error(unsupportedChartMessage({ id: required.id, spec: input.spec }));
        input.element.dataset.omChartProvider = required.id;
        const instance = mountReported({ ...required, input, options });
        let destroyed = false;
        const destroy = () => {
            if (destroyed) return;
            destroyed = true;
            required.signal.removeEventListener('abort', revoke);
            instance.destroy({});
        };
        const revoke = () => {
            try { destroy(); } catch { /* The same error channel below restores Jini's table. */ }
            options?.onError?.(new Error('Chart provider disabled'));
        };
        required.signal.addEventListener('abort', revoke, { once: true });
        if (required.signal.aborted) revoke();
        const wrapped: ChartInstance = { ready: instance.ready,
            update(next) { if (destroyed) return; assertActive(required); return instance.update(next); }, destroy };
        return wrapped;
    } };
}

export function unsupportedChartMessage({ id, spec }: { id: string; spec: ChartSpec }): string {
    const problem = chartKindProblem({ spec });
    if (problem !== undefined) return problem.charAt(0).toUpperCase() + problem.slice(1) + '.';
    const details = [spec.series.length + ' series'];
    if (spec.axes) details.push('axis settings');
    if (spec.format) details.push('number formatting');
    return `${id} does not support this ${spec.kind} chart with ${new Intl.ListFormat('en-US').format(details)}.`;
}

/** Providers built against an older Jini schema reject newer keys (strict objects), so hand them only
 * accepted fields. `totals` is the one OM draws itself; axes, format and the rest are accepted. */
export function providerSpec<S extends object>({ spec }: { spec: S }): S {
    const { totals: _totals, ...accepted } = spec as S & { totals?: unknown };
    return accepted as S;
}

/** Jini swallows a provider's mount error into its table fallback; name the rejected keys in the console. */
function mountReported(required: { provider: ChartProvider<HTMLElement>; id: string; input: Parameters<ChartProvider<HTMLElement>['mount']>[0]; options: Parameters<ChartProvider<HTMLElement>['mount']>[1] }): ChartInstance {
    try { return required.provider.mount(required.input, required.options); }
    catch (error) {
        const issues = ((error as { details?: { cause?: { issues?: { keys?: string[]; path?: unknown[] }[] } } }).details?.cause?.issues ?? []);
        const keys = issues.flatMap(issue => issue.keys ?? [issue.path?.join('.') ?? '']).filter(Boolean);
        console.warn(`Chart provider ${required.id} rejected the spec${keys.length ? ' (keys: ' + keys.join(', ') + ')' : ''}; showing the table.`, error);
        throw error;
    }
}

function assertActive(required: { signal: AbortSignal }): void {
    if (required.signal.aborted) throw new Error('Chart provider disabled');
}
function invalidInventory(): Outcome<never> {
    return { ok: false, error: { code: 'invalid_input', message: 'Invalid chart provider inventory', retryable: false } };
}
