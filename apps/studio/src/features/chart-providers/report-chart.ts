import { presentReportTable } from './report-table.js';
import { createElement, useLayoutEffect, useMemo, useRef } from 'react';
import { Skeleton, useT, useUiFailureReporter } from '@jini-ai/ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY, InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { chartCapability, chartCatalogManifests, chartSpecPropsSchema, chartSpecSchema, chartWireManifests,
    CHART_SPEC_COMPONENT_ID, LEGACY_CHART_KINDS, legacyChartSpec, withSeriesLabels } from '@jini-ai/ui/charts';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { mountChart } from '@jini-ai/ui/charts/browser';

type Inventory = { providers: ChartProviderRegistry; siteProvider: string; loading?: boolean };

/** Use Jini's vanilla lifecycle until ChartHost exposes ready and a fallback presentation hook.
 * Keep the same wire aliases, schema validation, provider pins and non-chart components. */
export function reportRegistry(input: Inventory) {
    const providers = input.providers.list().filter(entry => entry.enabled);
    const manifests = chartCatalogManifests({ providers }, { siteProvider: input.siteProvider });
    const entries = manifests.map(manifest => {
        const kind = LEGACY_CHART_KINDS.find(kind => manifest.capabilities.includes(chartCapability({ kind })));
        const generic = manifest.id === CHART_SPEC_COMPONENT_ID || chartWireManifests.some(wire => wire.id === manifest.id);
        function ReportChart(props: Record<string, unknown>) {
            const spec = useMemo(() => {
                if (manifest.id === CHART_SPEC_COMPONENT_ID) return withSeriesLabels(chartSpecPropsSchema.parse(props));
                const parsed = kind ? legacyChartSpec({ kind, props }) : chartSpecSchema.parse(props.spec);
                return withSeriesLabels({ spec: generic ? parsed : { ...parsed, provider: manifest.provider } });
            }, [props]);
            return useReportFrame({ ...input, spec });
        }
        return { ...manifest, Component: ReportChart };
    });
    const others = DEFAULT_INTERACTIVE_UI_REGISTRY.list().filter(entry => !entry.capabilities.includes('chart'));
    return new InteractiveUiRegistry({ entries: [...entries, ...others] });
}

function useReportFrame({ spec, providers, siteProvider, loading }: Inventory & { spec: ChartSpec }) {
    const ref = useRef<HTMLDivElement>(null);
    const t = useT();
    const label = t('Total');
    const reporter = useUiFailureReporter();
    useLayoutEffect(() => {
        const element = ref.current!;
        element.setAttribute('aria-busy', 'true');
        if (loading) return;
        // OM draws its own formatted totals row, so Jini's fallback must not also draw one.
        const { totals: _totals, ...mounted } = spec as ChartSpec & { totals?: unknown };
        const chart = mountChart({ element, spec: mounted as ChartSpec, registry: providers }, { siteProvider, reporter });
        let active = true;
        void chart.ready.then(() => {
            if (!active) return;
            presentReportTable({ element, spec, label });
            element.setAttribute('aria-busy', 'false');
        });
        return () => { active = false; chart.destroy({}); };
    }, [spec, providers, siteProvider, loading, reporter, label]);
    return createElement('div', { className: 'om-report' },
        createElement('div', { ref, className: 'jini-chart-host' }),
        createElement(Skeleton, { className: 'om-chart-loading', height: 'var(--jini-chart-height, 17.5rem)', width: '100%' }));
}
