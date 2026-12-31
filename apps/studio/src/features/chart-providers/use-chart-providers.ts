/** One chart snapshot per mounted consumer; no module registry or browser singleton. */
import { useEffect, useState } from 'react';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import type { AppError, Outcome } from '@open-marketing/contracts';
import { loadStudioChartProviders } from './charts.js';
import type { StudioChartHost } from './browser.js';

/** Load authenticated inventory, then register lazy provider effects in Jini's neutral registry.
 * Increment revision after plugin enable/disable/install; cleanup revokes previous charts/CSS.
 * The A2UI renderer consumes providers through Jini's chart manifests.
 * @example const { providers } = useStudioChartProviders({ host, revision });
 * @returns A table-fallback registry while loading/failed/empty, plus an explicit load error.
 * @complexity O(providers), <=100 per snapshot; late responses never replace current state.
 */
export function useStudioChartProviders(required: { host: StudioChartHost; revision: string | number }): {
    providers: ChartProviderRegistry; error: AppError | null; loading: boolean;
} {
    const [empty] = useState(() => createChartProviderRegistry({ providers: [] }));
    const [snapshot, setSnapshot] = useState<{ providers: ChartProviderRegistry; error: AppError | null; revision?: string | number }>(
        () => ({ providers: empty, error: null }));
    useEffect(() => {
        const controller = required.host.runtime.abort();
        const load = async () => {
            const inventory = await required.host.readInventory({ signal: controller.signal });
            if (controller.signal.aborted) return;
            let result: Outcome<ChartProviderRegistry>;
            if (inventory.ok) result = await loadStudioChartProviders({ descriptors: inventory.value.providers,
                importModule: required.host.importModule,
                dependencies: { signal: controller.signal, loadStylesheet: required.host.loadStylesheet } });
            else result = inventory;
            if (controller.signal.aborted) return;
            setSnapshot(result.ok ? { providers: result.value, error: null, revision: required.revision }
                : { providers: createChartProviderRegistry({ providers: [] }), error: result.error, revision: required.revision });
        };
        void load().catch(() => { /* Report provider failure only while this request owns the registry. */
            if (controller.signal.aborted) return;
            setSnapshot({ providers: createChartProviderRegistry({ providers: [] }),
                revision: required.revision, error: { code: 'unavailable', message: 'Chart providers unavailable', retryable: false } });
        });
        return () => controller.abort();
    }, [required.host, required.revision]);
    if (snapshot.revision !== required.revision) return { providers: empty, error: null, loading: true };
    return { ...snapshot, loading: false };
}
