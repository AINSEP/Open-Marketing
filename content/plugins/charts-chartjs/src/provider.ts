/** Standalone Chart.js adapter: category-spaced lines and bars, with no date adapter. */
import { Chart, LineController, BarController, LineElement, PointElement, BarElement, CategoryScale, LinearScale, Title, SubTitle, Legend, Tooltip } from 'chart.js';
import type { ChartConfiguration, ChartType, TickOptions } from 'chart.js';
import { chartSpecSchema } from '@jini-ai/ui/charts';
import { chartColumnValue, chartPlotSpec, chartValueAxisKey, formatChartColumn, type ChartInstance, type ChartMountOptions, type ChartRenderInput, type ChartSpec, type ChartValue } from '@jini-ai/core/contracts/charts';
import { applyChartTheme } from '@jini-ai/ui/charts/browser';

Chart.register(LineController, BarController, LineElement, PointElement, BarElement, CategoryScale, LinearScale, Title, SubTitle, Legend, Tooltip);

/** Boundary failure: Jini's host keeps the data table available. */
export class ChartProviderError extends Error {
  constructor(readonly details: { code: 'invalid_spec' | 'render_failed'; cause?: unknown; message?: string }) {
    super(details.message ?? `Chart.js provider: ${details.code}`, { cause: details.cause });
    this.name = 'ChartProviderError';
  }
}

const lightPalette = [
  '#007A52', '#B7791F', '#D14343', '#64748B', '#8B5CF6', '#0891B2',
  '#8A254F', '#556B2F', '#684CA0', '#B35800', '#13665D', '#A83623',
  '#284971', '#A04C89', '#196BA5', '#755E27',
];
const darkPalette = [
  '#35D29C', '#E2AA1D', '#EA643D', '#C6D4E0', '#B99AFC', '#6CD0EA',
  '#EF729E', '#AED36E', '#EABEF4', '#FFA15F', '#328F8F', '#FFAE9B',
  '#909AEA', '#D284C1', '#6EACFF', '#D3C87B',
];
const linePatterns = [[], [7, 4], [2, 3]];
type Kind = Extract<ChartType, 'line' | 'bar'>;
type RenderInput = { spec: ChartSpec; theme: ChartRenderInput['theme'] };

/** Published schema plus numeric admission. O(input size + plotted values); plots capped at 5,000/16. */
function validate({ spec }: { spec: ChartSpec }): ChartSpec & { kind: Kind } {
  if (spec?.data?.length > 5000 || spec?.series?.length > 16) throw new ChartProviderError({ code: 'invalid_spec' });
  const parsed = chartSpecSchema.safeParse(spec);
  if (!parsed.success) throw new ChartProviderError({ code: 'invalid_spec', cause: parsed.error });
  const next = chartPlotSpec({ spec: parsed.data });
  // The contract type stays open for new kinds, so compare it as plain text to narrow it.
  const kind: string = next.kind;
  if (kind !== 'line' && kind !== 'bar') throw new ChartProviderError({ code: 'invalid_spec' });
  if (!next.categoryKey || next.series.length === 0 || next.data.length * next.series.length > 5000) throw new ChartProviderError({ code: 'invalid_spec' });
  for (const [index, row] of next.data.entries()) validateRow({ row, spec: next, rowNumber: index + 1 });
  return { ...next, kind };
}

function validateRow({ row, spec, rowNumber }: { row: ChartSpec['data'][number]; spec: ChartSpec; rowNumber: number }): void {
  const categoryKey = spec.categoryKey!;
  const category = row[categoryKey];
  if (typeof category !== 'string' && typeof category !== 'number')
    throw invalidCell({ rowNumber, key: categoryKey, expected: 'a category name or number' });
  for (const { key } of spec.series) {
    const value = chartColumnValue({ spec, key, value: row[key] });
    if ((value === null || (typeof value === 'string' && !value.trim()))) {
      row[key] = null;
      continue;
    }
    if (typeof value !== 'number' || !Number.isFinite(value)) throw invalidCell({ rowNumber, key, expected: 'a number' });
    row[key] = value;
  }
}

function invalidCell({ rowNumber, key, expected }: { rowNumber: number; key: string; expected: string }): ChartProviderError {
  return new ChartProviderError({ code: 'invalid_spec', message: `Row ${rowNumber}, column "${key}" must contain ${expected}.` });
}

/** Resolve host/theme CSS variables to actual canvas paint colors in the supplied document. */
function color({ element, value }: { element: HTMLElement; value: string }): string {
  const swatch = element.ownerDocument.createElement('span');
  swatch.style.color = value; element.append(swatch);
  const resolved = element.ownerDocument.defaultView!.getComputedStyle(swatch).color;
  swatch.remove();
  return resolved;
}

/** Refresh tokens before resolving colors; keep this plugin independent of other providers. */
function appearance({ element, input }: { element: HTMLElement; input: ChartRenderInput }) {
  applyChartTheme({ element, theme: input.theme });
  const scheme = element.closest('[data-color-scheme]')?.getAttribute('data-color-scheme');
  const mode = input.theme.mode === 'auto' ? scheme ?? (element.ownerDocument.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : input.theme.mode;
  const dark = mode === 'dark';
  const defaults = dark ? darkPalette : lightPalette;
  return {
    palette: defaults.map((fallback, index) => color({ element, value: `var(--jini-chart-${index + 1}, var(--jini-chart-default-${index + 1}, ${fallback}))` })),
    text: color({ element, value: `var(--jini-chart-text, ${dark ? '#E2E8F0' : '#172033'})` }),
    axis: color({ element, value: `var(--jini-chart-axis, ${dark ? '#94A3B8' : '#64748B'})` }),
    grid: color({ element, value: `var(--jini-chart-grid, ${dark ? '#334155' : '#E2E8F0'})` }),
    surface: color({ element, value: `var(--jini-chart-surface, ${dark ? '#172033' : '#FFFFFF'})` }),
  };
}

function formatter({ format }: { format: ChartSpec['format'] }) {
  const number = new Intl.NumberFormat(format?.locale ?? 'en-US', { notation: format?.notation ?? 'standard', maximumFractionDigits: 20 });
  return ({ value }: { value: unknown }): string => typeof value === 'number' ? number.format(value) : String(value);
}

/** Whole-number data gets whole-number ticks: half a click is not a thing. O(plotted values). */
function countsOnly({ spec }: { spec: ChartSpec }): boolean {
  const rows: Record<string, unknown>[] = spec.data;
  return rows.every(row => spec.series.every(({ key }) => typeof row[key] !== 'number' || Number.isInteger(row[key])));
}

/** Translate only admitted numeric series; no mutation of host data. O(plotted values) space/time. */
function configuration({ spec, element, input }: { spec: ChartSpec & { kind: Kind }; element: HTMLElement; input: ChartRenderInput }): ChartConfiguration<Kind, (number | null)[], string> {
  const theme = appearance({ element, input });
  const xFormat = formatter({ format: spec.axes?.x?.format });
  const yFormat = formatter({ format: spec.axes?.y?.format ?? spec.format });
  const valueFormat = formatter({ format: spec.format });
  const rows: Record<string, unknown>[] = spec.data;
  const axisKey = chartValueAxisKey({ spec });
  const declared = ({ key, value }: { key?: string; value: unknown }) => key === undefined ? undefined : formatChartColumn({ spec, key, value: value as ChartValue });
  const series: { key: string; label?: string; color?: string }[] = spec.series;
  // Chart.js supplies the tick value as the first positional argument.
  const tick = (function () { return declared({ key: axisKey, value: arguments[0] }) ?? yFormat({ value: arguments[0] }); }) satisfies TickOptions['callback'];
  return {
    type: spec.kind,
    data: {
      labels: rows.map(row => declared({ key: spec.categoryKey, value: row[spec.categoryKey!] }) ?? xFormat({ value: row[spec.categoryKey!] })),
      datasets: series.map((item, index) => {
        const ink = item.color ? color({ element, value: item.color }) : theme.palette[index]!;
        return { label: item.label ?? item.key, data: rows.map(row => row[item.key] as number | null), backgroundColor: ink, borderColor: ink, borderDash: linePatterns[Math.floor(index / 6)] };
      }),
    },
    options: {
      animation: false, responsive: true, maintainAspectRatio: false, color: theme.text,
      plugins: {
        title: { display: Boolean(spec.title), text: spec.title ?? '', color: theme.text },
        subtitle: { display: Boolean(spec.description), text: spec.description ?? '', color: theme.axis },
        legend: { labels: { color: theme.text } },
        tooltip: { backgroundColor: theme.surface, titleColor: theme.text, bodyColor: theme.text,
          callbacks: { label: (context: { datasetIndex: number; dataset: { label?: string }; parsed: { y: unknown } }) =>
            `${context.dataset.label ?? ''}: ${declared({ key: series[context.datasetIndex]?.key, value: context.parsed.y }) ?? valueFormat({ value: context.parsed.y })}` } },
      },
      scales: {
        x: { type: 'category', title: { display: Boolean(spec.axes?.x?.label), text: spec.axes?.x?.label ?? '', color: theme.axis }, ticks: { color: theme.axis }, grid: { color: theme.grid } },
        y: { type: 'linear', beginAtZero: true, title: { display: Boolean(spec.axes?.y?.label), text: spec.axes?.y?.label ?? '', color: theme.axis }, ticks: { color: theme.axis, callback: tick, ...(countsOnly({ spec }) && { precision: 0 }) }, grid: { color: theme.grid } },
      },
    },
  };
}

/** Mount one canvas; Chart.js owns its responsive observer and releases it on destroy.
 * @param input Supplied element, neutral numeric spec and chart theme.
 * @param _options Reserved Jini lifecycle options; rendering here is synchronous.
 * @returns Instance whose update can change kind, data and theme; destruction is idempotent.
 * @throws {ChartProviderError} Invalid specs or vendor failures; the host owns table fallback.
 * @example mount({ element, spec, theme })
 */
export function mount({ element, ...input }: RenderInput & { element: HTMLElement }, _options: { onError?: ChartMountOptions['onError'] } = {}): ChartInstance {
  const spec = validate({ spec: input.spec });
  const frame = element.ownerDocument.createElement('div');
  frame.className = 'jini-chart'; frame.dataset.chartProvider = 'plugin.chartjs';
  const canvas = element.ownerDocument.createElement('canvas');
  frame.append(canvas); element.append(frame);
  let chart: Chart<Kind, (number | null)[], string> | undefined;
  let destroyed = false;
  /** Chart.js releases its listeners/observers; always remove only the owned frame. */
  function destroy(_input = {}, _options = {}): void {
    if (destroyed) return;
    destroyed = true;
    try { chart?.destroy(); }
    catch (cause) { throw new ChartProviderError({ code: 'render_failed', cause }); }
    finally { frame.remove(); }
  }
  /** Validate before mutating the vendor instance; replace datasets, options and kind together. */
  function update(next: RenderInput, _options = {}): void {
    if (destroyed) return;
    const nextSpec = validate({ spec: next.spec });
    try {
      const config = configuration({ spec: nextSpec, element: frame, input: next });
      canvas.setAttribute('role', 'img'); canvas.setAttribute('aria-label', nextSpec.description ?? nextSpec.title ?? 'Chart');
      if (!chart) {
        chart = new Chart(canvas, config);
        if (!chart.ctx) throw new ChartProviderError({ code: 'render_failed' });
        return;
      }
      Object.assign(chart.config, { type: config.type }); chart.data = config.data; chart.options = config.options!;
      chart.update('none');
    } catch (cause) { throw new ChartProviderError({ code: 'render_failed', cause }); }
  }
  try { update({ ...input, spec }); }
  catch (cause) {
    chart ??= Chart.getChart(canvas) as Chart<Kind, (number | null)[], string> | undefined;
    destroy();
    throw new ChartProviderError({ code: 'render_failed', cause });
  }
  return { update, destroy };
}
