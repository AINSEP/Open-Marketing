import { presentReportTable } from './report-table.js';
import { createElement, useLayoutEffect, useMemo, useRef } from 'react';
import { Skeleton, useT, useUiFailureReporter } from '@jini-ai/ui';
import { DEFAULT_INTERACTIVE_UI_REGISTRY, InteractiveUiRegistry } from '@jini-ai/ui/interactive-ui';
import { chartCapability, chartCatalogManifests, chartSpecPropsSchema, chartSpecSchema, chartWireManifests,
    CHART_SPEC_COMPONENT_ID, LEGACY_CHART_KINDS, legacyChartSpec, withSeriesLabels } from '@jini-ai/ui/charts';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { providerSpec, unsupportedChartMessage } from './charts.js';
import { mountChart, type MountedChart } from '@jini-ai/ui/charts/browser';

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
            return createElement(ReportFrame, { ...input, spec });
        }
        return { ...manifest, Component: ReportChart };
    });
    const others = DEFAULT_INTERACTIVE_UI_REGISTRY.list().filter(entry => !entry.capabilities.includes('chart'));
    return new InteractiveUiRegistry({ entries: [...entries, ...others] });
}

/** One saved chart drawn outside chat with the same frame, provider choice and table fallback. */
export function SavedReportChart(props: Inventory & { spec: ChartSpec }) {
    return createElement(ReportFrame, props);
}

function ReportFrame(props: Inventory & { spec: ChartSpec }) {
    const t = useT();
    if (props.spec.data.length) return createElement(MountedReportFrame, props);
    return createElement('div', { className: 'om-report' },
        createElement('div', { className: 'jini-chart-host', 'data-om-chart-empty': '' },
            createElement('p', { role: 'status' }, t('No data for this period'))));
}

function MountedReportFrame({ spec, providers, siteProvider, loading }: Inventory & { spec: ChartSpec }) {
    const ref = useRef<HTMLDivElement>(null);
    const mounted = useRef<{ chart: MountedChart; signature: string } | null>(null);
    const failures = useRef(new Map<string, string>());
    const t = useT();
    const label = t('Total');
    const drawFailed = t('This chart could not be drawn.');
    const reporter = useUiFailureReporter();
    const signature = JSON.stringify(spec);
    useLayoutEffect(() => () => {
        mounted.current?.chart.destroy({});
        mounted.current = null;
    }, [providers, siteProvider, loading, reporter]);
    useLayoutEffect(() => {
        const element = ref.current!;
        if (mounted.current?.signature === signature) return;
        element.setAttribute('aria-busy', 'true');
        if (loading) return;
        // Renderers draw the description as one canvas line and squeeze a long one until it cannot be read.
        const { description: _description, ...drawn } = spec;
        const model = providerSpec({ spec: drawn as ChartSpec });
        const previous = mounted.current;
        failures.current.clear();
        // OM formats totals after Jini presents the provider or its fallback.
        const chart = previous?.chart ?? mountChart({ element, spec: model, registry: providers }, {
            siteProvider, reporter, onProviderError: ({ provider, error }) => { failures.current.set(provider, error instanceof Error ? error.message : String(error)); },
        });
        const revision = { chart, signature };
        mounted.current = revision;
        const ready = previous ? chart.update({ spec: model }) : chart.ready;
        void ready.then(() => {
            if (mounted.current !== revision) return;
            presentReportTable({ element, spec, label });
            presentRendererOutcome({ element, spec: model, providers, preference: spec.provider ?? siteProvider, failures: failures.current, drawFailed });
            element.setAttribute('aria-busy', 'false');
        });
    });
    return createElement('div', { className: 'om-report' },
        createElement('div', { ref, className: 'jini-chart-host' }),
        createElement(Skeleton, { className: 'om-chart-loading', height: 'var(--jini-chart-height, 17.5rem)', width: '100%' }),
        spec.description ? createElement('p', { className: 'om-chart-description' }, spec.description) : null);
}

type FailureScope = { spec: ChartSpec; providers: ChartProviderRegistry; preference: string; failures: ReadonlyMap<string, string>; drawFailed: string };

function failureReason({ spec, providers, preference, failures, drawFailed }: FailureScope): string | undefined {
    if (providers.resolveById({ id: preference })?.supports?.({ spec }) === false) return unsupportedChartMessage({ id: preference, spec });
    return failures.has(preference) ? drawFailed : undefined;
}

/** The screen gets a plain sentence. The provider's own text goes in the attribute, where the assistant reads what to correct. */
function presentRendererOutcome({ element, ...scope }: FailureScope & { element: HTMLElement }) {
    const { spec, preference, failures, drawFailed } = scope;
    const fallback = element.querySelector<HTMLElement>('[data-chart-fallback]');
    if (!fallback) return;
    element.querySelector('[data-chart-provider-notice]')?.remove();
    if (spec.kind === 'table') return;
    const actual = element.querySelector<HTMLElement>('[data-om-chart-provider]')?.dataset.omChartProvider;
    if (fallback.hidden && actual === preference) return;
    const reason = failureReason(scope);
    if (fallback.hidden) {
        if (actual && reason) {
            const notice = element.ownerDocument.createElement('p');
            notice.setAttribute('role', 'status');
            notice.dataset.chartProviderNotice = '';
            notice.textContent = `${reason} Rendered with ${actual}.`;
            element.prepend(notice);
        }
        return;
    }
    const message = reason ?? (failures.size ? drawFailed : undefined);
    if (!message) return;
    const notice = fallback.querySelector('[data-chart-failure]') ?? element.ownerDocument.createElement('p');
    notice.setAttribute('role', 'status');
    notice.setAttribute('data-chart-failure', failures.get(preference) ?? failures.values().next().value ?? message);
    notice.textContent = message;
    fallback.prepend(notice);
}
