import { loadStudioChartProviders, mountChart, type StudioChartHost } from '../../../features/chart-providers/index.js';

export interface SheetChartSource { readonly host: StudioChartHost; readonly siteProvider: string }
type Translate = { readonly current: (key: string) => string };
type SheetChart = { container: HTMLElement; rows: { name: string; value: number }[]; style: string };
type Registry = Extract<Awaited<ReturnType<typeof loadStudioChartProviders>>, { ok: true }>['value'];

/** The sheet's charts use the same chart plugins and table fallback as chat and Reports.
 * Without them the Spreadsheets page lists the numbers as text. */
export async function sheetCharts({ source, signal, translate }: { source: SheetChartSource; signal: AbortSignal; translate: Translate }) {
    const registry = await chartRegistry({ host: source.host, signal }).catch(() => undefined);
    if (!registry) return undefined;
    return (chart: SheetChart) => drawSheetChart({ chart, registry, siteProvider: source.siteProvider, translate });
}

async function chartRegistry({ host, signal }: { host: StudioChartHost; signal: AbortSignal }): Promise<Registry | undefined> {
    const inventory = await host.readInventory({ signal });
    if (!inventory.ok) return undefined;
    const loaded = await loadStudioChartProviders({ descriptors: inventory.value.providers, importModule: host.importModule,
        dependencies: { signal, loadStylesheet: host.loadStylesheet } });
    return loaded.ok ? loaded.value : undefined;
}

/** The plugin's figure already shows the chart title. */
function drawSheetChart({ chart, registry, siteProvider, translate }: { chart: SheetChart; registry: Registry; siteProvider: string; translate: Translate }) {
    const element = chart.container.ownerDocument.createElement('div');
    element.className = 'jini-chart-host';
    chart.container.append(element);
    const name = translate.current('Name');
    const value = translate.current('Value');
    const spec = { kind: chart.style, data: chart.rows.map(row => ({ [name]: row.name, [value]: row.value })),
        categoryKey: name, series: [{ key: value, label: value }] };
    const mounted = mountChart({ element, spec, registry }, { siteProvider });
    void mounted.ready.catch(() => {});
    return () => mounted.destroy({});
}
