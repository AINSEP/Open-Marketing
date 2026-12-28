import { axisFormat, formatter, metricFormat } from './metrics.js';
import { categoryLabels, dateLabels } from './category-labels.js';
import { axisNames } from './axis-names.js';
import { format as echartsFormat } from 'echarts/core';
import type { EChartsOption, TooltipComponentOption } from 'echarts';
import type { BarSeriesOption, LineSeriesOption } from 'echarts/charts';
import { chartValueAxisKey, type ChartRenderInput, type ChartSpec, type ChartValue } from '@jini-ai/core/contracts/charts';

// Separate hue and lightness under protanopia, deuteranopia and tritanopia.
// Keep the accent first and at least 3:1 contrast on the corresponding base surface.
const lightPalette = [
  '#007A52', '#284971', '#A28B15', '#9132AF', '#74351B', '#3394C1',
  '#8A254F', '#556B2F', '#684CA0', '#B35800', '#13665D', '#A83623',
  '#586274', '#A04C89', '#196BA5', '#755E27',
];
const darkPalette = [
  '#35D29C', '#909AEA', '#E2AA1D', '#EABEF4', '#EA643D', '#328F8F',
  '#EF729E', '#AED36E', '#B99AFC', '#FFA15F', '#6CD0EA', '#FFAE9B',
  '#C6D4E0', '#D284C1', '#6EACFF', '#D3C87B',
];
const linePatterns = ['solid', 'dashed', 'dotted'] as const;

/** Rows and series are spelled out so repository lint, which runs without this plugin's packages, still sees them as arrays. */
type Spec = Pick<ChartSpec, 'kind' | 'categoryKey' | 'title' | 'axes' | 'format' | 'columns'> & {
  data: Record<string, ChartValue>[]; series: { key: string; label?: string | undefined; color?: string | undefined }[];
};
type OptionsInput = { spec: Spec; theme: ChartRenderInput['theme']; element: HTMLElement; initial: boolean; lineY: (input: { value: number }) => number };
type ValueFormatter = ReturnType<typeof formatter>;

function chartMode({ element, theme }: Pick<OptionsInput, 'element' | 'theme'>) {
  if (theme.mode !== 'auto') return theme.mode;
  const scheme = element.closest('[data-color-scheme]')?.getAttribute('data-color-scheme');
  if (scheme === 'light' || scheme === 'dark') return scheme;
  return element.ownerDocument.defaultView?.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

/** Resolve CSS variables through the supplied document because canvas needs concrete colors. */
function color({ element, value }: { element: HTMLElement; value: string }): string {
  const swatch = element.ownerDocument.createElement('span');
  swatch.style.color = value;
  element.append(swatch);
  const resolved = element.ownerDocument.defaultView!.getComputedStyle(swatch).color;
  swatch.remove();
  return resolved;
}

const schemeAttributes = ['data-color-scheme', 'data-admin-theme', 'data-accent'];
export const appearanceAttributes = [...schemeAttributes, 'style'];

const appearances = new WeakMap<Element, Map<string, ReturnType<typeof resolveAppearance>>>();

function inlineTokens({ element }: { element: Element }) {
  const style = (element as HTMLElement).style;
  if (!style) return [];
  return Array.from(style).filter(name => name.startsWith('--')).sort().map(name => [name, style.getPropertyValue(name)]);
}

export function appearanceKey({ element, theme }: Pick<OptionsInput, 'element' | 'theme'>) {
  const root = element.ownerDocument.documentElement;
  const scope = element.closest('[data-color-scheme], [data-admin-theme], [data-accent]') ?? root;
  const mode = chartMode({ element, theme });
  const scopes = scope === root ? [root] : [root, scope];
  const attributes = scopes.map(node => [schemeAttributes.map(name => node.getAttribute(name)), inlineTokens({ element: node })]);
  return { scope, dark: mode === 'dark', signature: JSON.stringify([mode, attributes, theme.tokens]) };
}

function appearance(input: OptionsInput) {
  const { element } = input;
  const { scope, dark, signature } = appearanceKey(input);
  const cache = appearances.get(scope) ?? new Map<string, ReturnType<typeof resolveAppearance>>();
  appearances.set(scope, cache);
  const existing = cache.get(signature);
  if (existing) return existing;
  const resolved = resolveAppearance({ element, dark });
  if (cache.size >= 24) cache.delete(cache.keys().next().value!);
  cache.set(signature, resolved);
  return resolved;
}

function resolveAppearance({ element, dark }: { element: HTMLElement; dark: boolean }) {
  const defaults = dark ? darkPalette : lightPalette;
  const palette = defaults.map((fallback, index) => color({ element,
    value: `var(--jini-chart-${index + 1}, var(--jini-chart-default-${index + 1}, ${index === 0
      ? `var(--om-accent-text, ${fallback})` : fallback}))`,
  }));
  const customColors = new Map<string, string>();
  function seriesColor({ value, element }: { value: string; element: HTMLElement }): string {
    const existing = customColors.get(value);
    if (existing) return existing;
    const resolved = color({ element, value });
    if (customColors.size < 64) customColors.set(value, resolved);
    return resolved;
  }
  return {
    palette, seriesColor,
    fontFamily: element.ownerDocument.defaultView!.getComputedStyle(element).fontFamily || 'sans-serif',
    text: color({ element, value: `var(--jini-chart-text, var(--om-text, ${dark ? '#E2E8F0' : '#172033'}))` }),
    axis: color({ element, value: `var(--jini-chart-axis, var(--om-text-muted, ${dark ? '#A2B1C4' : '#526278'}))` }),
    grid: color({ element, value: `var(--jini-chart-grid, var(--om-border, ${dark ? '#334155' : '#DEE6EC'}))` }),
    surface: color({ element, value: `var(--jini-chart-surface, var(--om-surface, ${dark ? '#172033' : '#FFFFFF'}))` }),
  };
}

function baseOption({ input, theme, formatValue }: { input: OptionsInput; theme: ReturnType<typeof appearance>; formatValue: ValueFormatter }): EChartsOption {
  const { element, initial } = input;
  const animation = initial && !element.ownerDocument.defaultView?.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return {
    animation, animationDuration: 260, animationEasing: 'cubicOut', animationDurationUpdate: 0,
    color: theme.palette,
    textStyle: { color: theme.text, fontFamily: theme.fontFamily, fontSize: 12 },
    tooltip: {
      renderMode: 'html', confine: true, padding: [10, 14], className: 'jini-echarts-tooltip',
      backgroundColor: theme.surface, borderColor: theme.grid, textStyle: { color: theme.text, fontSize: 12 },
      extraCssText: 'font-variant-numeric:tabular-nums;line-height:1.5;border-color:var(--jini-chart-tooltip-border, var(--jini-chart-grid, var(--om-border, #dee6ec)));'
        + 'border-radius:var(--jini-chart-tooltip-radius, var(--jini-radius-md, 8px));'
        + 'box-shadow:var(--jini-chart-tooltip-shadow, var(--jini-shadow-md, 0 4px 16px #0002));',
      // ECharts supplies the value as the first positional argument to this callback.
      valueFormatter: function () { return formatValue({ value: arguments[0] }); },
    },
  };
}

function legend({ theme }: { theme: ReturnType<typeof appearance> }): EChartsOption['legend'] {
  return { type: 'scroll', icon: 'circle', itemWidth: 8, itemHeight: 8, itemGap: 12, bottom: 4,
    left: 'center', width: '90%', textStyle: { color: theme.text, fontSize: 11 },
    pageIconColor: theme.text, pageIconInactiveColor: theme.grid, pageTextStyle: { color: theme.text } };
}

/** One format for a chart whose series all declare the same unit, else plain numbers. */
function sharedFormat({ spec }: { spec: Spec }): ValueFormatter {
  return chartValueAxisKey({ spec }) ? metricFormat({ spec, index: 0 }) : formatter({ format: spec.format });
}

/** Translate a validated spec. The chart title is optional and the description labels the host image. */
export function chartOption(input: OptionsInput): EChartsOption {
  const { spec, element } = input;
  const theme = appearance(input);
  const xFormat = formatter({ format: spec.axes?.x?.format });
  const formatValue = sharedFormat({ spec });
  const categories = spec.data.map(row => xFormat({ value: row[spec.categoryKey!] }));
  const top = 12;
  const base = baseOption({ input, theme, formatValue });
  if (spec.kind === 'pie') return pie({ input, base, theme, categories, top });
  if (spec.kind === 'funnel') return { ...base, series: [{
    type: 'funnel', sort: 'none', top, bottom: 12, name: spec.series[0]!.label ?? spec.series[0]!.key,
    left: 12, right: 132, minSize: '20%', gap: 2,
    data: funnelStages({ spec, categories, element }),
    label: { show: true, position: 'right', color: theme.text,
      formatter: ({ name, value }) => name + ': ' + formatValue({ value }) },
  }] };
  const showLegend = spec.series.length > (spec.kind === 'combo' ? 2 : 1);
  if (spec.kind === 'heatmap') return heatmap({ input, base, theme, categories, top });
  const axes = cartesian({ input, theme, categories, top, bottom: showLegend ? 37 : 7 });
  const labelDecimals = spec.kind === 'line' ? 0 : barFractionDigits({ spec });
  return { ...base, ...axes, legend: { ...legend({ theme }), show: showLegend },
    tooltip: { ...base.tooltip, trigger: 'axis', axisPointer: { type: 'shadow', shadowStyle: { color: theme.palette[0], opacity: 0.06 } } },
    series: spec.series.map((item, index) => cartesianSeries({
      spec, index, theme, labelDecimals, lineY: input.lineY, width: element.clientWidth || 360, color: item.color ? theme.seriesColor({ element, value: item.color }) : theme.palette[index % theme.palette.length]!,
    })),
  };
}

const funnelLeader = 20;

/** The stages to draw. A stage name starts beside the middle of its slanted edge, so on a wide, short stage
 * that edge runs through the text. Those stages alone get a leader long enough to clear it. */
function funnelStages({ spec, categories, element }: { spec: Spec; categories: string[]; element: HTMLElement }) {
  const stages = slices({ spec, categories }).filter(({ value }) => value !== null);
  // The series box below: 12px on the left, top and bottom, 132px for names on the right, 2px between stages.
  const plotWidth = (element.clientWidth || 360) - 144;
  const stageHeight = ((element.clientHeight || 280) - 24 - 2 * (stages.length - 1)) / stages.length;
  const low = Math.min(0, ...stages.map(stage => stage.value));
  const range = Math.max(...stages.map(stage => stage.value)) - low;
  // ECharts' own sizing: 20% to 100% of the box by value, and the last stage narrows to the 20% end.
  const edge = ({ value }: { value: number }) => plotWidth * (0.2 + 0.8 * (range ? (value - low) / range : 0.5));
  return stages.map((stage, index) => {
    const slope = Math.abs(edge(stage) - edge({ value: stages[index + 1]?.value ?? 0 })) / 2 / stageHeight;
    // 8px of leader per pixel of slope clears half a line of 12px text.
    const length = Math.ceil(slope * 8);
    return length > funnelLeader ? { ...stage, labelLine: { length } } : stage;
  });
}

/** Tilt date ticks just enough that neighbours clear each other, so ECharts does not drop every other one.
 * Past upright there is no more room, and it thins them evenly. */
function dateTilt({ slot, longest }: { slot: number; longest: number }): number {
  if (slot >= Math.max(44, longest * 6 + 8)) return 0;
  const lineHeight = 14;
  return Math.max(35, Math.ceil(Math.asin(Math.min(1, lineHeight / Math.max(1, slot))) * 180 / Math.PI));
}

function tickRotation({ categories, formatDate, width, combo, slot }: {
  categories: string[]; formatDate: ReturnType<typeof dateLabels>; width: number; combo: boolean; slot: number;
}): number {
  if (categories.length < 2) return 0;
  if (!formatDate) return slot < 44 ? 35 : 0;
  // The value labels and axis name take about 80px; a date tick has to be measured against what is left.
  return dateTilt({ slot: (width - (combo ? 130 : 80)) / categories.length,
    longest: Math.max(...categories.map(value => formatDate({ value }).length)) });
}

const nameFont = { fontSize: 11, fontWeight: 500 as const };

type Theme = ReturnType<typeof appearance>;

/** An axis name centered on its axis. ECharts measures it and moves it clear of the tick labels. */
function axisTitle({ name, theme, limit }: { name?: string; theme: Theme; limit: number }) {
  if (!name) return {};
  return { name, nameLocation: 'middle' as const, nameGap: 10, nameMoveOverlap: true,
    nameTextStyle: { color: theme.axis, ...nameFont, width: Math.max(40, limit), overflow: 'truncate' as const } };
}

function cartesian({ input, theme, categories, top, bottom }: {
  input: OptionsInput; theme: Theme; categories: string[]; top: number; bottom: number;
}): Pick<EChartsOption, 'grid' | 'xAxis' | 'yAxis'> {
  const { spec, element } = input;
  const combo = spec.kind === 'combo';
  const width = element.clientWidth || 360;
  const height = element.clientHeight || 280;
  const names = axisNames({ spec });
  const slot = Math.floor((width - (combo ? 110 : 60)) / Math.max(1, categories.length));
  const formatDate = dateLabels({ categories, locale: spec.axes?.x?.format?.locale ?? spec.format?.locale });
  const labelWidth = Math.max(36, Math.floor(slot * 0.82));
  const formatLabel = formatDate ?? categoryLabels({ categories, width: labelWidth });
  const ticks = formatDate ? { interval: 'auto' as const }
    : { interval: slot < 24 ? 'auto' as const : 0, width: labelWidth, overflow: 'truncate' as const };
  const rotate = tickRotation({ categories, formatDate, width, combo, slot });
  const yLimit = height - 110;
  const primary = { ...valueAxis({ spec, theme, index: 0 }), ...axisTitle({ name: names.y, theme, limit: yLimit }) };
  const secondary = combo ? { ...valueAxis({ spec, theme, index: 1 }), ...axisTitle({ name: names.y2, theme, limit: yLimit }) } : undefined;
  return {
    // 'all' keeps tick labels and axis names inside the card, measured by ECharts rather than estimated.
    grid: { top: top + 12, bottom: bottom + 4, left: 4, right: 6, outerBoundsMode: 'same', outerBoundsContain: 'all' },
    xAxis: { type: 'category', data: categories, ...axisTitle({ name: names.x, theme, limit: width - 60 }),
      axisTick: { show: false }, axisLine: { lineStyle: { color: theme.grid } },
      axisLabel: { color: theme.axis, fontSize: 10, fontWeight: 500, margin: 12,
        ...ticks, formatter: function () { return formatLabel({ value: arguments[0] }); }, hideOverlap: true, rotate, lineHeight: 13 } },
    yAxis: secondary ? [primary, secondary] : primary,
  };
}

type SeriesInput = { spec: Spec; index: number; theme: ReturnType<typeof appearance> };

/** Whole-number data gets whole-number ticks: half a click is not a thing. */
function countsOnly({ spec, index }: Pick<SeriesInput, 'spec' | 'index'>): boolean {
  const plotted = spec.kind === 'combo' ? (index === 0 ? spec.series.slice(0, 1) : spec.series.slice(1)) : spec.series;
  return spec.data.every(row => plotted.every(({ key }) => typeof row[key] !== 'number' || Number.isInteger(row[key])));
}

function valueAxis({ spec, theme, index }: SeriesInput) {
  const format = axisFormat({ spec, index });
  return {
    type: 'value' as const, splitNumber: 4, alignTicks: index === 1, ...(countsOnly({ spec, index }) && { minInterval: 1 }),
    axisLine: { show: false }, axisTick: { show: false },
    axisLabel: { color: theme.axis, fontSize: 10, fontWeight: 500, margin: 10,
      formatter: function () { return format({ value: arguments[0] }); } },
    splitLine: { show: !index, lineStyle: { color: theme.grid, width: 1, type: [4, 4] } },
  };
}

const barMaxWidth = 26;
const barCategoryGap = 54;
const barLabelFont = { fontSize: 11, fontWeight: 600 };

function barFractionDigits({ spec }: { spec: Spec }): number {
  const bars = spec.kind === 'combo' ? spec.series.slice(0, 1) : spec.series;
  return bars.some(({ key }) => spec.data.some(row => typeof row[key] === 'number' && !Number.isInteger(row[key]))) ? 2 : 0;
}

function barLabel({ spec, index, theme, width, decimals }: SeriesInput & { width: number; decimals: number }): BarSeriesOption['label'] {
  const count = spec.kind === 'combo' ? 1 : spec.series.length;
  const slot = (width - 110) / Math.max(1, spec.data.length);
  const groupWidth = slot * (1 - barCategoryGap / 100);
  const available = count > 1 ? Math.min(groupWidth / count, barMaxWidth * 1.3) : slot;
  const font = `${barLabelFont.fontWeight} ${barLabelFont.fontSize}px ${theme.fontFamily}`;
  const format = metricFormat({ spec, index, overrides: { minimumFractionDigits: decimals, maximumFractionDigits: decimals } });
  return {
    show: available > 12, position: 'top', distance: 7, ...barLabelFont, color: theme.text,
    formatter: ({ value }) => {
      if (typeof value !== 'number') return '';
      const label = format({ value });
      return echartsFormat.getTextRect(label, font).width + 6 <= available ? label : '';
    },
  };
}

function cartesianSeries({ spec, index, theme, color, width, lineY, labelDecimals }: SeriesInput & Pick<OptionsInput, 'lineY'> & { color: string; width: number; labelDecimals: number }): BarSeriesOption | LineSeriesOption {
  const item = spec.series[index];
  const name = item.label ?? item.key;
  const format = metricFormat({ spec, index });
  const tooltip = { valueFormatter: function () { return format({ value: arguments[0] }); } };
  const combo = spec.kind === 'combo';
  if (spec.kind === 'bar' || (combo && !index)) return {
    type: 'bar', name, tooltip, barMaxWidth, barCategoryGap: `${barCategoryGap}%`, itemStyle: { color },
    emphasis: { itemStyle: { opacity: 0.85 } },
    label: barLabel({ spec, index, theme, width, decimals: labelDecimals }),
    // Lift a label only when its own secondary marker would cross it.
    labelLayout: ({ dataIndex, labelRect }) => {
      if (!combo || dataIndex === undefined) return { hideOverlap: true };
      const value = spec.data[dataIndex][spec.series[1].key];
      if (typeof value !== 'number') return { hideOverlap: true };
      const point = lineY({ value });
      const offset = point - (labelRect.y + labelRect.height / 2);
      return { hideOverlap: true, dy: Math.abs(offset) < 16 ? offset - 16 : 0 };
    },
    data: spec.data.map(row => {
      const value = row[item.key] as number | null;
      if (value === null) return { value };
      return { value, label: { position: value < 0 ? 'bottom' : 'top' },
        itemStyle: { borderRadius: value < 0 ? [0, 0, 6, 6] : [6, 6, 0, 0] } };
    }),
  };
  return { type: 'line', name, tooltip, yAxisIndex: combo ? 1 : 0, smooth: 0.24, symbol: 'circle', symbolSize: 7,
    lineStyle: { width: 2.5, type: linePatterns[Math.floor(index / 6)] }, itemStyle: { color, borderWidth: 2, borderColor: theme.surface },
    areaStyle: spec.series.length === 1 ? { color, opacity: 0.09 } : undefined,
    data: spec.data.map(row => row[item.key] as number | null),
  };
}

function slices({ spec, categories }: { spec: Spec; categories: string[] }) {
  const key = spec.series[0]!.key;
  return spec.data.map((row, index) => ({ name: categories[index]!, value: row[key] as number }));
}

function pie({ input, base, theme, categories, top }: {
  input: OptionsInput; base: EChartsOption; theme: ReturnType<typeof appearance>; categories: string[]; top: number;
}): EChartsOption {
  const { spec, element } = input;
  const data = slices({ spec, categories });
  const total = data.reduce((sum, row) => sum + row.value, 0);
  const formatValue = metricFormat({ spec, index: 0 });
  const totalFormat = metricFormat({ spec, index: 0, overrides: { notation: 'compact', maximumFractionDigits: 2 } });
  const percent = new Intl.NumberFormat(spec.format?.locale ?? 'en-US', { style: 'percent', maximumFractionDigits: 1 });
  const bottom = 32;
  const center = ((element.clientHeight || 280) + top - bottom) / 2;
  const firstColor = spec.series[0]!.color;
  const palette = firstColor ? [theme.seriesColor({ element, value: firstColor }), ...theme.palette.slice(1)] : theme.palette;
  return { ...base, color: palette, legend: legend({ theme }),
    tooltip: { ...base.tooltip, trigger: 'item', formatter: donutTooltip({ element, formatValue, percent }) },
    graphic: { elements: [{ type: 'group', silent: true, left: 'center', top: center - 19, children: [
      { type: 'text', style: { text: total ? totalFormat({ value: total }) : 'All values are zero', align: 'center', fill: theme.text,
        fontFamily: theme.fontFamily, fontSize: total ? 22 : 14, fontWeight: 600 } },
      { type: 'text', y: 25, style: { text: total ? 'Total' : '', align: 'center', fill: theme.axis, fontFamily: theme.fontFamily, fontSize: 11 } },
    ] }] },
    series: [{ type: 'pie', top, bottom, radius: ['55%', '84%'], padAngle: 2, stillShowZeroSum: false,
      itemStyle: { borderRadius: 3 }, label: { show: total > 0, position: 'outside', alignTo: 'edge', edgeDistance: 4, fontSize: 11, lineHeight: 13,
        color: theme.text, formatter: ({ value }) => typeof value === 'number' && value > 0
          ? `${formatValue({ value })}\n${percent.format(value / total)}` : '' }, data }],
  };
}

/** ECharts supplies one item for an item-triggered tooltip. Use DOM text for untrusted labels. */
type TooltipFormatter = Exclude<TooltipComponentOption['formatter'], string | undefined>;
function donutTooltip({ element, formatValue, percent }: { element: HTMLElement; formatValue: ValueFormatter; percent: Intl.NumberFormat }): TooltipFormatter {
  return function () {
    const params: Parameters<TooltipFormatter>[0] = arguments[0];
    const item = Array.isArray(params) ? params[0] : params;
    const content = element.ownerDocument.createElement('div');
    if (!item || !('percent' in item) || typeof item.percent !== 'number') return content;
    const label = element.ownerDocument.createElement('div');
    label.textContent = item.name;
    const value = element.ownerDocument.createElement('strong');
    value.textContent = `${formatValue({ value: item.value })} (${percent.format(item.percent / 100)})`;
    content.append(label, value);
    return content;
  };
}

function longHeatmapKey({ spec }: { spec: Spec }): string | undefined {
  if (spec.series.length !== 1) return;
  const metric = spec.series[0]!.key;
  const keys = Object.keys(spec.data[0] ?? {}).filter(key => key !== spec.categoryKey && key !== metric);
  const categorical = keys.filter(key => spec.data.every(row => typeof row[key] === 'string'));
  if (categorical.length === 1) return categorical[0];
  return categorical.find(key => key.toLowerCase() === spec.axes?.y?.label?.toLowerCase());
}

type HeatCell = [x: number, y: number, value: number | null];

function heatmapCells({ spec, categories }: { spec: Spec; categories: string[] }) {
  const key = longHeatmapKey({ spec });
  if (!key) return {
    categories,
    labels: spec.series.map(item => item.label ?? item.key),
    data: spec.series.flatMap((item, y) => spec.data.map((row, x): HeatCell => [x, y, row[item.key] as number | null])),
  };
  const ys = spec.data.map(row => row[key] as string);
  const x = new Map([...new Set(categories)].map((label, index) => [label, index]));
  const y = new Map([...new Set(ys)].map((label, index) => [label, index]));
  const metric = spec.series[0]!.key;
  return {
    categories: [...x.keys()], labels: [...y.keys()],
    data: spec.data.map((row, index): HeatCell => [x.get(categories[index]!)!, y.get(ys[index]!)!, row[metric] as number | null]),
  };
}

function heatScale({ data, theme, formatValue }: { data: HeatCell[]; theme: Theme; formatValue: ValueFormatter }) {
  const present = data.filter((cell): cell is [number, number, number] => cell[2] !== null);
  const values = present.map(cell => cell[2]);
  const low = values.length ? Math.min(...values) : 0;
  const high = values.length ? Math.max(...values) : 0;
  const negative = theme.palette[9]!;
  const positive = theme.palette[14]!;
  const neutral = theme.grid;
  const text = [formatValue({ value: high }), formatValue({ value: low })];
  const scale = { text, bottom: 0, orient: 'horizontal' as const,
    calculable: false, textStyle: { color: theme.text } };
  if (low < 0 && high > 0) {
    // Normalize each side independently to place zero at the neutral color.
    // The original value stays in dimension 2 for the tooltip.
    const points = present.map(([x, y, value]) => [x, y, value, value / (value < 0 ? -low : high)]);
    return { points, visualMap: { ...scale, dimension: 3, min: -1, max: 1, inRange: { color: [negative, neutral, positive] } } };
  }
  const color = low < 0 ? [negative, neutral] : [neutral, positive];
  return { points: present, visualMap: { ...scale, dimension: 2, min: low, max: high === low ? low + 1 : high, inRange: { color } } };
}

/** Leave missing squares empty and give zero its own neutral color. */
function heatmap({ input, base, theme, categories, top }: {
  input: OptionsInput; base: EChartsOption; theme: Theme; categories: string[]; top: number;
}): EChartsOption {
  const { spec } = input;
  const cells = heatmapCells({ spec, categories });
  const axes = cartesian({ input, theme, categories: cells.categories, top, bottom: 37 });
  const scale = heatScale({ data: cells.data, theme, formatValue: sharedFormat({ spec }) });
  const name = axisNames({ spec }).y;
  return { ...base, ...axes,
    yAxis: { type: 'category', data: cells.labels, axisLabel: { color: theme.axis },
      ...axisTitle({ name, theme, limit: 200 }) },
    visualMap: scale.visualMap,
    series: [{ type: 'heatmap', data: scale.points, encode: { x: 0, y: 1, tooltip: [2] } }],
  };
}
