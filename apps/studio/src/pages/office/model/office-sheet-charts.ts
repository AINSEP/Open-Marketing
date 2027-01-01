import { loadStudioChartProviders, mountChart, type StudioChartHost } from '../../../features/chart-providers/index.js';
import type { OfficeTranslation } from './office-module.js';

export interface SheetChartSource { readonly host: StudioChartHost; readonly siteProvider: string }
type SheetChart = { container: HTMLElement; rows: { name: string; value: number }[]; style: string };
type Registry = Extract<Awaited<ReturnType<typeof loadStudioChartProviders>>, { ok: true }>['value'];

/** The sheet's charts use the same chart plugins and table fallback as chat and Reports.
 * The plugins load with the first chart, so a sheet opens without waiting for them. Until they arrive,
 * or if they cannot be read, the numbers are listed as text. */
export function sheetCharts({ source, signal, translate }: { source: SheetChartSource; signal: AbortSignal; translate: OfficeTranslation }) {
    let pending: Promise<Registry | undefined> | undefined;
    return (chart: SheetChart) => {
        pending ??= chartRegistry({ host: source.host, signal }).catch(() => { /* The sheet remains readable without optional chart providers. */ return undefined; });
        return drawSheetChart({ chart, registry: pending, siteProvider: source.siteProvider, translate });
    };
}

async function chartRegistry({ host, signal }: { host: StudioChartHost; signal: AbortSignal }): Promise<Registry | undefined> {
    const inventory = await host.readInventory({ signal });
    if (!inventory.ok) return undefined;
    const loaded = await loadStudioChartProviders({ descriptors: inventory.value.providers, importModule: host.importModule,
        dependencies: { signal, loadStylesheet: host.loadStylesheet } });
    return loaded.ok ? loaded.value : undefined;
}

type Drawing = { chart: SheetChart; siteProvider: string; translate: OfficeTranslation };

/** Jini's page removes a chart by calling what this returns, which may happen before the plugins arrive. */
function drawSheetChart({ chart, registry, siteProvider, translate }: Drawing & { registry: Promise<Registry | undefined> }) {
    const numbers = chart.container.ownerDocument.createElement('p');
    numbers.textContent = chart.rows.map(row => `${row.name}: ${row.value}`).join(' · ');
    chart.container.append(numbers);
    let closed = false;
    let destroy: (() => void) | undefined;
    void registry.then(loaded => {
        if (loaded && !closed) destroy = mountSheetChart({ chart, siteProvider, translate, registry: loaded, numbers });
    });
    return () => { closed = true; destroy?.(); };
}

/** The plugin's figure already shows the chart title. It draws its own table until the chart is ready. */
function mountSheetChart({ chart, registry, siteProvider, translate, numbers }: Drawing & { registry: Registry; numbers: HTMLElement }) {
    const element = chart.container.ownerDocument.createElement('div');
    element.className = 'jini-chart-host';
    chart.container.append(element);
    const name = translate.current('Name');
    const value = translate.current('Value');
    const spec = { kind: chart.style, data: chart.rows.map(row => ({ [name]: row.name, [value]: row.value })),
        categoryKey: name, series: [{ key: value, label: value }] };
    try {
        const mounted = mountChart({ element, spec, registry }, { siteProvider });
        void mounted.ready.catch(() => { /* The chart mount owns its error display, so this observer can be discarded. */ });
        numbers.remove();
        return () => mounted.destroy({});
    } catch { /* Keep the numeric table visible if chart mounting fails. */
        element.remove();
        return undefined;
    }
}
