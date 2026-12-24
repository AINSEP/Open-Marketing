/** Standalone ECharts adapter for Jini's neutral chart ABI; no OM runtime imports. */
import { getInstanceByDom, init, use } from 'echarts/core';
import type { ECharts } from 'echarts';
import { LineChart, BarChart, FunnelChart, HeatmapChart, PieChart } from 'echarts/charts';
import { GridComponent, TooltipComponent, LegendComponent, VisualMapComponent, GraphicComponent } from 'echarts/components';
import { LabelLayout, LegacyGridContainLabel } from 'echarts/features';
import { CanvasRenderer } from 'echarts/renderers';
import { chartSpecSchema } from '@jini-ai/ui/charts';
import { chartColumnValue, chartPlotSpec, formatChartColumn, type ChartInstance, type ChartMountOptions, type ChartRenderInput, type ChartSpec } from '@jini-ai/core/contracts/charts';
import { renderHeading } from './heading.js';
import { appearanceAttributes, appearanceKey, chartOption } from './options.js';
import { applyChartTheme } from '@jini-ai/ui/charts/browser';

use([LineChart, BarChart, FunnelChart, HeatmapChart, PieChart, GridComponent, TooltipComponent, LegendComponent, VisualMapComponent, GraphicComponent, LabelLayout, LegacyGridContainLabel, CanvasRenderer]);

/** Boundary failure: the host retains its existing data table when a provider fails. */
export class ChartProviderError extends Error {
  constructor(readonly details: { code: 'invalid_spec' | 'render_failed'; cause?: unknown; message?: string }) {
    super(details.message ?? `ECharts provider: ${details.code}`, { cause: details.cause });
    this.name = 'ChartProviderError';
  }
}

const kinds = ['line', 'bar', 'funnel', 'heatmap', 'pie', 'combo'];
type RenderInput = { spec: ChartSpec; theme: ChartRenderInput['theme'] };

/** Validate the published schema and plotted cells before invoking vendor code.
 * O(input size + plotted values) time/space; plots are capped at 5,000 values/16 series.
 */
function validate({ spec }: { spec: ChartSpec }): ChartSpec {
  if (spec?.data?.length > 5000 || spec?.series?.length > 16) throw new ChartProviderError({ code: 'invalid_spec' });
  const parsed = chartSpecSchema.safeParse(spec);
  if (!parsed.success) throw new ChartProviderError({ code: 'invalid_spec', cause: parsed.error });
  const next = chartPlotSpec({ spec: parsed.data });
  if (!kinds.includes(next.kind) || !next.categoryKey) throw new ChartProviderError({ code: 'invalid_spec' });
  if (!validSeriesCount({ spec: next }) || next.data.length * next.series.length > 5000) throw new ChartProviderError({ code: 'invalid_spec' });
  if (next.kind === 'heatmap' && next.data.length === 0) throw missingHeatmapValue({ key: next.series[0]!.key });
  requireColumns({ spec: next });
  for (const [index, row] of next.data.entries()) validateRow({ row, spec: next, rowNumber: index + 1 });
  return next;
}

function validSeriesCount({ spec }: { spec: ChartSpec }): boolean {
  if (spec.kind === 'combo') return spec.series.length === 2;
  if (isSingleSeries({ kind: spec.kind })) return spec.series.length === 1;
  return spec.series.length > 0;
}

/** One row may lack a value; a column that no row has is a wrong key. */
function requireColumns({ spec }: { spec: ChartSpec }): void {
  if (spec.data.length === 0) return;
  for (const { key } of spec.series)
    if (!spec.data.some(({ [key]: value }) => value !== undefined)) throw invalidCell({ rowNumber: 1, key, expected: 'a number' });
}

function validateRow({ row, spec, rowNumber }: { row: ChartSpec['data'][number]; spec: ChartSpec; rowNumber: number }): void {
  const categoryKey = spec.categoryKey!;
  const category = row[categoryKey] = categoryCell({ spec, key: categoryKey, row });
  if (typeof category !== 'string' && typeof category !== 'number')
    throw invalidCell({ rowNumber, key: categoryKey, expected: 'a category name or number' });
  const nonnegative = isSingleSeries({ kind: spec.kind });
  for (const { key } of spec.series)
    row[key] = numericCell({ value: chartColumnValue({ spec, key, value: row[key] }), rowNumber, key, nonnegative });
}

/** A declared date becomes its ISO day, so the axis can shorten it. Other declared cells use their own format. */
function categoryCell({ spec, key, row }: { spec: ChartSpec; key: string; row: ChartSpec['data'][number] }) {
  const value = chartColumnValue({ spec, key, value: row[key] });
  const isDate = spec.columns && Object.hasOwn(spec.columns, key) && spec.columns[key]!.meaning?.kind === 'date';
  if (isDate && typeof value === 'number') return new Date(value).toISOString().slice(0, 10);
  return formatChartColumn({ spec, key, value: row[key] }) ?? row[key] ?? null;
}

/** A missing, null or blank value is a gap in the chart, never a reason to drop it. */
function numericCell({ value, rowNumber, key, nonnegative }: {
  value: ChartSpec['data'][number][string] | undefined; rowNumber: number; key: string; nonnegative: boolean;
}): number | null {
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return null;
  if (typeof value !== 'number' || !Number.isFinite(value)) throw invalidCell({ rowNumber, key, expected: 'a number' });
  if (nonnegative && value < 0) throw invalidCell({ rowNumber, key, expected: 'a nonnegative number' });
  return value;
}

function invalidCell({ rowNumber, key, expected }: { rowNumber: number; key: string; expected: string }): ChartProviderError {
  return new ChartProviderError({ code: 'invalid_spec', message: `Row ${rowNumber}, column "${key}" must contain ${expected}.` });
}

function missingHeatmapValue({ key }: { key: string }): ChartProviderError {
  return new ChartProviderError({ code: 'invalid_spec', message: `Heatmap column "${key}" must contain numeric values.` });
}

function isSingleSeries({ kind }: { kind: ChartSpec['kind'] }): boolean {
  return kind === 'funnel' || kind === 'pie';
}

/** Mount owns a single renderer and resize subscription; synchronous errors retain host fallback.
 * @param input Host-owned element, neutral spec and theme. No global document is used.
 * @param options Receives asynchronous resize failures.
 * @returns Idempotently disposable Jini chart instance.
 * @throws {ChartProviderError} Invalid specs or vendor rendering failures.
 * @example mount({ element, spec, theme }, { onError: reportProviderFailure })
 */
export function mount({ element, ...input }: RenderInput & { element: HTMLElement }, options: { onError?: ChartMountOptions['onError'] } = {}): ChartInstance {
  const spec = validate({ spec: input.spec });
  const frame = element.ownerDocument.createElement('div');
  frame.className = 'jini-chart'; frame.dataset.chartProvider = 'plugin.echarts';
  const heading = element.ownerDocument.createElement('div');
  const plot = element.ownerDocument.createElement('div');
  plot.className = 'om-plot';
  frame.append(heading, plot);
  element.append(frame);
  let chart: ECharts | undefined;
  let observer: ResizeObserver | undefined;
  let destroyed = false;
  let current: RenderInput | undefined;
  let themeSignature: string | undefined;
  let width = 0;
  let height = 0;
  const view = element.ownerDocument.defaultView!;
  const scheme = view.matchMedia?.('(prefers-color-scheme: dark)');
  const appearanceObserver = new view.MutationObserver(refreshAppearance);
  const lineY = ({ value }: { value: number }) => chart!.convertToPixel({ yAxisIndex: 1 }, value);
  /** Disconnect callbacks before disposing the renderer; always remove the owned frame. */
  function destroy(_input = {}, _options = {}): void {
    if (destroyed) return;
    destroyed = true;
    observer?.disconnect(); view.removeEventListener('resize', resize);
    appearanceObserver.disconnect();
    scheme?.removeEventListener?.('change', refreshAppearance);
    try { chart?.dispose(); }
    catch (cause) { throw new ChartProviderError({ code: 'render_failed', cause }); }
    finally { frame.remove(); }
  }
  /** Validate before vendor effects; replace options so kind changes leave no stale series. */
  function update(next: RenderInput, _options = {}): void {
    if (destroyed) return;
    const nextSpec = validate({ spec: next.spec });
    try {
      applyChartTheme({ element: frame, theme: next.theme });
      renderHeading({ heading, spec: nextSpec });
      const render = { ...next, spec: nextSpec };
      const nextOption = chartOption({ ...render, element: plot, lineY, initial: !current });
      frame.setAttribute('role', 'img'); frame.setAttribute('aria-label', nextSpec.description ?? nextSpec.title ?? 'Chart');
      // The heading changes plot height. Measure it before initializing or updating the canvas.
      if (!chart) chart = init(plot, undefined, { renderer: 'canvas' });
      else if (width !== plot.clientWidth || height !== plot.clientHeight) chart.resize();
      chart.setOption(nextOption, { notMerge: true });
      current = render;
      themeSignature = appearanceKey({ element: plot, theme: next.theme }).signature;
      width = plot.clientWidth;
      height = plot.clientHeight;
    } catch (cause) { throw new ChartProviderError({ code: 'render_failed', cause }); }
  }
  /** ResizeObserver/window callback ABIs supply no chart input. */
  function resize(): void {
    if (destroyed) return;
    try {
      if (!current || (width === plot.clientWidth && height === plot.clientHeight)) return;
      chart!.resize();
      chart!.setOption(chartOption({ ...current, element: plot, lineY, initial: false }), { notMerge: true });
      width = plot.clientWidth;
      height = plot.clientHeight;
    } catch (cause) { options.onError?.(new ChartProviderError({ code: 'render_failed', cause })); }
  }
  function refreshAppearance(): void {
    if (destroyed || !current) return;
    const { signature } = appearanceKey({ element: plot, theme: current.theme });
    if (signature === themeSignature) return;
    try {
      chart!.setOption(chartOption({ ...current, element: plot, lineY, initial: false }), { notMerge: true });
      themeSignature = signature;
    }
    catch (cause) { options.onError?.(new ChartProviderError({ code: 'render_failed', cause })); }
  }
  try {
    update({ ...input, spec });
    const root = element.ownerDocument.documentElement;
    const { scope } = appearanceKey({ element: plot, theme: input.theme });
    const attributeOptions = { attributeFilter: appearanceAttributes };
    appearanceObserver.observe(root, attributeOptions);
    if (scope !== root) appearanceObserver.observe(scope, attributeOptions);
    scheme?.addEventListener?.('change', refreshAppearance);
    const Observer = (view as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (Observer) { observer = new Observer(resize); observer.observe(plot); }
    else view.addEventListener('resize', resize);
  } catch (cause) {
    chart ??= getInstanceByDom(plot);
    destroy();
    throw new ChartProviderError({ code: 'render_failed', cause });
  }
  return { update, destroy };
}
