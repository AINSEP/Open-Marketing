// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartSpec } from '@jini-ai/core/contracts/charts';
import { mountChart } from '@jini-ai/ui/charts/browser';
import { ChartProviderError, mount } from '../src/provider.js';

const vendor = vi.hoisted(() => ({ use: vi.fn(), init: vi.fn(), getInstanceByDom: vi.fn(), setOption: vi.fn(), dispose: vi.fn(), resize: vi.fn(), observe: vi.fn(), disconnect: vi.fn(), resized: undefined as (() => void) | undefined }));
vi.mock('echarts/core', () => ({ use: vendor.use, init: vendor.init, getInstanceByDom: vendor.getInstanceByDom,
  format: { getTextRect: function () { return { width: String(arguments[0]).length * 6 }; } },
}));
vi.mock('echarts/charts', () => ({ LineChart: 'line', BarChart: 'bar', FunnelChart: 'funnel', HeatmapChart: 'heatmap', PieChart: 'pie' }));
vi.mock('echarts/components', () => ({ GridComponent: 'grid', TooltipComponent: 'tooltip', LegendComponent: 'legend', VisualMapComponent: 'visualMap', GraphicComponent: 'graphic' }));
vi.mock('echarts/features', () => ({ LabelLayout: 'labelLayout', LegacyGridContainLabel: 'containLabel' }));
vi.mock('echarts/renderers', () => ({ CanvasRenderer: 'canvas' }));
const spec = ({ overrides = {} }: { overrides?: Partial<ChartSpec> } = {}): ChartSpec => ({ kind: 'line', categoryKey: 'date', series: [{ key: 'a', label: 'Visits' }, { key: 'b' }], data: [{ date: '2026-10-25', a: 0, b: 2 }, { date: '2026-10-01', a: 3, b: -1 }], ...overrides });
const theme = { mode: 'light' as const };
const element = (): HTMLDivElement => { const host = document.createElement('div'); document.body.append(host); return host; };
beforeEach(() => {
  vi.resetAllMocks(); vendor.init.mockReturnValue(vendor); document.body.replaceChildren();
  vi.stubGlobal('ResizeObserver', new Proxy(class {
    observe = vendor.observe; disconnect = vendor.disconnect;
  }, {
    construct(target, [callback]) { vendor.resized = callback; return new target(); },
  }));
});
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('registers the supported series, used components and canvas renderer', async () => {
  vi.resetModules();
  await import('../src/provider.js');
  expect(vendor.use).toHaveBeenCalledExactlyOnceWith(['line', 'bar', 'funnel', 'heatmap', 'pie', 'grid', 'tooltip', 'legend', 'visualMap', 'graphic', 'labelLayout', 'containLabel', 'canvas']);
});

it.each(['line', 'bar'])('maps %s series, zero and date order without coercion', kind => {
  const input = spec({ overrides: { kind } }); const original = JSON.stringify(input);
  const instance = mount({ element: element(), spec: input, theme });
  expect(vendor.setOption).toHaveBeenLastCalledWith(expect.objectContaining({
    animationDuration: 260, xAxis: expect.objectContaining({ type: 'category', data: ['2026-10-25', '2026-10-01'], axisLabel: expect.objectContaining({ interval: 'auto' }) }),
    series: [expect.objectContaining({ type: kind, name: 'Visits' }), expect.objectContaining({ type: kind, name: 'b' })],
    tooltip: expect.objectContaining({ renderMode: 'html' }),
  }), { notMerge: true });
  const values = vendor.setOption.mock.lastCall![0].series.map(({ data }: { data: (number | { value: number })[] }) =>
    data.map(point => typeof point === 'number' ? point : point.value));
  expect(values).toEqual([[0, 3], [2, -1]]);
  expect(JSON.stringify(input)).toBe(original); instance.destroy({});
});
it('keeps funnel stage order and zeros', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { kind: 'funnel', series: [{ key: 'a' }] } }) });
  expect(vendor.setOption.mock.lastCall![0].series).toEqual([expect.objectContaining({ type: 'funnel', sort: 'none', data: [{ name: '2026-10-25', value: 0 }, { name: '2026-10-01', value: 3 }] })]);
  instance.destroy({});
});
it('makes small funnel stages visible and labels them with their actual values', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'funnel', categoryKey: 'stage', format: { locale: 'en-US' }, series: [{ key: 'count' }],
    data: [{ stage: 'Impressions', count: 316000 }, { stage: 'Clicks', count: 9900 }, { stage: 'Orders', count: 424 }],
  } }) });
  const [funnel] = vendor.setOption.mock.lastCall![0].series;
  expect(funnel.minSize).toBe('20%');
  expect(funnel.data).toEqual([
    { name: 'Impressions', value: 316000 }, { name: 'Clicks', value: 9900 }, { name: 'Orders', value: 424 },
  ]);
  expect(funnel.label.formatter(funnel.data[0])).toBe('Impressions: 316,000');
  expect(funnel.label.formatter(funnel.data[1])).toBe('Clicks: 9,900');
  expect(funnel.label.formatter(funnel.data[2])).toBe('Orders: 424');
  instance.destroy({});
});
it('draws one nonnegative series as a donut with category labels and a total', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { kind: 'pie', series: [{ key: 'a' }] } }) });
  expect(vendor.setOption.mock.lastCall![0]).toMatchObject({
    legend: { icon: 'circle' },
    series: [{ type: 'pie', radius: ['55%', '84%'], label: { show: true },
      data: [{ name: '2026-10-25', value: 0 }, { name: '2026-10-01', value: 3 }] }],
  });
  expect(vendor.setOption.mock.lastCall![0].graphic.elements[0].children[0].style.text).toBe('3');
  const tooltip = vendor.setOption.mock.lastCall![0].tooltip.formatter({ name: '<em>Meta</em>', value: 3, percent: 100 });
  expect(tooltip.textContent).toBe('<em>Meta</em>3 (100%)');
  expect(tooltip.querySelector('em')).toBeNull();
  instance.destroy({});
});
it('maps every heatmap cell with stable row and column indices', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { kind: 'heatmap' } }) });
  expect(vendor.setOption.mock.lastCall![0]).toMatchObject({
    yAxis: { type: 'category', data: ['Visits', 'b'] },
    series: [{ type: 'heatmap', data: [[0, 0, 0, 0], [1, 0, 3, 1], [0, 1, 2, 2 / 3], [1, 1, -1, -1]] }],
    visualMap: { min: -1, max: 1, text: ['3', '-1'] },
  }); instance.destroy({});
});
const revenueHeatmap: Partial<ChartSpec> = {
  kind: 'heatmap', categoryKey: 'day', series: [{ key: 'revenue', label: 'Revenue' }],
  axes: { y: { label: 'Channel' } },
  data: [
    { day: '2026-12-19', channel: 'Search', revenue: 125 },
    { day: '2026-12-19', channel: 'Social', revenue: 0 },
    { day: '2026-12-20', channel: 'Search', revenue: 75 },
  ],
};

it('plots long heatmap rows at unique day and channel coordinates', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: revenueHeatmap }) });
  expect(vendor.setOption.mock.lastCall![0]).toMatchObject({
    xAxis: { data: ['2026-12-19', '2026-12-20'] },
    yAxis: { data: ['Search', 'Social'], name: 'Channel' },
    series: [{ data: [[0, 0, 125], [0, 1, 0], [1, 0, 75]] }],
  });
  instance.destroy({});
});

it('reports the shared refusal when a heatmap has no value to draw', () => {
  const input = spec({ overrides: { ...revenueHeatmap, data: [{ day: '2026-12-19', channel: 'Search' }] } });
  expect(() => mount({ element: element(), theme, spec: input })).toThrow('a heatmap chart needs at least one number to draw');
  expect(vendor.init).not.toHaveBeenCalled();
});
it.each<Partial<ChartSpec>>([
  { kind: 'pie' }, { kind: 'pie', series: [{ key: 'b' }] }, { series: [] }, { categoryKey: undefined }, { series: Array.from({ length: 17 }, () => ({ key: 'a' })) },
  { kind: 'line', data: [{ date: 'x', a: 1, b: false }] }, { data: [{ date: 'x', a: 1, b: '2' }] },
  { data: [{ date: 'x', a: 1, b: Infinity }] }, { data: [{ date: 'x', a: 1 }] },
  { data: [{ date: true, a: 1, b: 2 }] },
  { data: Array.from({ length: 5001 }, () => ({ date: 'x', a: 1 })), series: [{ key: 'a' }] },
  { data: Array.from({ length: 2501 }, () => ({ date: 'x', a: 1, b: 2 })) },
  { kind: 'funnel', series: [{ key: 'b' }, { key: 'a' }] }, { kind: 'funnel', series: [{ key: 'b' }] }, { kind: 'combo', series: [{ key: 'a' }] },
])('rejects unsupported or partially invalid data before vendor effects: %j', overrides => {
  expect(() => mount({ element: element(), theme, spec: spec({ overrides: overrides }) })).toThrow(ChartProviderError);
  expect(vendor.init).not.toHaveBeenCalled();
});
it('uses only the first funnel series and leaves declared gaps out of the stages', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'funnel', categoryKey: 'stage', series: [{ key: 'count' }, { key: 'other' }],
    columns: { count: { missing: 'gap' } },
    data: [{ stage: 'Visits', count: 10, other: 'unused' }, { stage: 'Trials', count: null }, { stage: 'Sales', count: 0 }],
  } }) });
  expect(vendor.setOption.mock.lastCall![0].series).toEqual([expect.objectContaining({
    type: 'funnel', data: [{ name: 'Visits', value: 10 }, { name: 'Sales', value: 0 }],
  })]);
  instance.destroy({});
});

it('retains a heatmap category with only gaps and applies a declared zero', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'heatmap', series: [{ key: 'a' }, { key: 'b' }, { key: 'c' }],
    columns: { b: { missing: 'zero' } }, data: [{ date: 'Mon', a: 3, c: null }, { date: 'Tue', a: null }],
  } }) });
  expect(vendor.setOption.mock.lastCall![0]).toMatchObject({
    yAxis: { data: ['a', 'b', 'c'] }, series: [{ type: 'heatmap', data: [[0, 0, 3], [0, 1, 0], [1, 1, 0]] }],
  });
  instance.destroy({});
});

it('maps every subsequent combo series to the right axis and formats that axis independently', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'combo', series: [{ key: 'a' }, { key: 'b' }, { key: 'c' }],
    columns: { b: { meaning: { kind: 'percent', scale: 'fraction' } }, c: { meaning: { kind: 'percent', scale: 'fraction' } } },
    axes: { y: { label: 'Count', format: { precision: 0 } }, y2: { label: 'Rate', format: { precision: 2 } } },
    data: [{ date: 'Mon', a: 100, b: 0.1234, c: 0.5 }, { date: 'Tue', a: 90, b: null, c: 0.4 }],
  } }) });
  const options = vendor.setOption.mock.lastCall![0];
  expect(options).toMatchObject({ legend: { show: true }, yAxis: [{ name: 'Count' }, { name: 'Rate' }],
    series: [{ type: 'bar' }, { type: 'line', yAxisIndex: 1, data: [0.1234, null] }, { type: 'line', yAxisIndex: 1, data: [0.5, 0.4] }] });
  expect(options.yAxis[1].axisLabel.formatter(0.1234)).toBe('12.34%');
  expect(options.yAxis[1].minInterval).toBeUndefined();
  instance.destroy({});
});

it.each([
  { kind: 'funnel', series: [{ key: 'a' }], data: [{ date: 'Mon', a: 0 }], reason: 'a funnel chart needs a value above zero in column "a"' },
  { kind: 'heatmap', series: [{ key: 'a' }], data: [{ date: 'Mon', a: 'bad' }], reason: 'data row 1, column "a" must be a finite number or null' },
  { kind: 'combo', series: [{ key: 'a' }], data: [{ date: 'Mon', a: 1 }], reason: 'a combo chart needs at least two series: the first is drawn as bars, the second as a line' },
])('refuses $kind with the Jini reason before vendor effects', ({ reason, ...overrides }) => {
  expect(() => mount({ element: element(), theme, spec: spec({ overrides }) })).toThrow(reason);
  expect(vendor.init).not.toHaveBeenCalled();
});

it('accepts exactly 5,000 plotted values and 16 series', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { data: Array.from({ length: 2500 }, () => ({ date: 'x', a: 0, b: 2 })) } }) });
  expect(vendor.setOption.mock.lastCall![0].series[1].data).toHaveLength(2500);
  instance.update({ theme, spec: spec({ overrides: { series: Array.from({ length: 16 }, () => ({ key: 'a' })) } }) });
  expect(vendor.setOption.mock.lastCall![0].series).toHaveLength(16); instance.destroy({});
});
it('updates kind, labels, format and theme; replaces old tokens', () => {
  const host = element(); const instance = mount({ element: host, theme, spec: spec() });
  vi.spyOn(window, 'getComputedStyle').mockReturnValue({ color: 'rgb(1, 2, 3)' } as CSSStyleDeclaration);
  instance.update({ spec: spec({ overrides: { kind: 'bar', title: 'New', format: { locale: 'de-DE' }, axes: { y: { label: 'Count' } } } }), theme: { mode: 'dark', tokens: { '--jini-chart-1': '#123456' } } });
  const options = vendor.setOption.mock.lastCall![0];
  expect(host.querySelector('.om-plot-caption')?.textContent).toBe('New');
  expect(options.yAxis.name).toBe('Count');
  expect(options).toMatchObject({ textStyle: { color: 'rgb(1, 2, 3)' },
    series: [expect.objectContaining({ itemStyle: { color: 'rgb(1, 2, 3)' } }), expect.objectContaining({ itemStyle: { color: 'rgb(1, 2, 3)' } })] });
  expect(options.yAxis.axisLabel.formatter(1234.5)).toBe('1.234,5');
  expect(host.firstElementChild!.getAttribute('data-chart-theme')).toBe('dark');
  instance.update({ spec: spec(), theme });
  expect((host.firstElementChild as HTMLElement).style.getPropertyValue('--jini-chart-1')).toBe(''); instance.destroy({});
});
it('resizes, reports asynchronous failures, then releases its observer once', () => {
  const host = element(); const onError = vi.fn(); const instance = mount({ element: host, theme, spec: spec() }, { onError });
  vendor.resized!(); expect(vendor.resize).not.toHaveBeenCalled();
  const width = vi.spyOn(host.querySelector('.om-plot')!, 'clientWidth', 'get').mockReturnValue(420);
  vendor.resized!(); expect(vendor.resize).toHaveBeenCalledOnce();
  width.mockReturnValue(500);
  vendor.resize.mockImplementationOnce(() => { throw new Error('resize'); }); vendor.resized!();
  expect(onError).toHaveBeenCalledWith(expect.any(ChartProviderError));
  instance.destroy({}); instance.destroy({}); instance.update({ theme, spec: spec() }); vendor.resized!();
  expect(vendor.disconnect).toHaveBeenCalledOnce(); expect(vendor.dispose).toHaveBeenCalledOnce();
  expect(vendor.setOption).toHaveBeenCalledTimes(2); expect(host.childElementCount).toBe(0);
});
it('uses window resize when ResizeObserver is unavailable', () => {
  vi.stubGlobal('ResizeObserver', undefined); const instance = mount({ element: element(), theme, spec: spec() });
  vi.spyOn(document.querySelector('.om-plot')!, 'clientWidth', 'get').mockReturnValue(480);
  window.dispatchEvent(new Event('resize')); instance.destroy({}); window.dispatchEvent(new Event('resize'));
  expect(vendor.resize).toHaveBeenCalledOnce();
});
it('rejects unsupported updates without changing the current chart', () => {
  const instance = mount({ element: element(), theme, spec: spec() });
  expect(() => instance.update({ theme, spec: spec({ overrides: { kind: 'pie' } }) })).toThrow(ChartProviderError);
  expect(vendor.setOption).toHaveBeenCalledOnce(); instance.destroy({});
});
it('removes its frame even when vendor disposal fails', () => {
  const host = element(); const instance = mount({ element: host, theme, spec: spec() });
  vendor.dispose.mockImplementationOnce(() => { throw new Error('dispose'); });
  expect(() => instance.destroy({})).toThrow(ChartProviderError);
  expect(host.childElementCount).toBe(0); instance.destroy({}); expect(vendor.dispose).toHaveBeenCalledOnce();
});
it('releases an instance registered by a partially failed init', () => {
  const host = element(); vendor.init.mockImplementationOnce(() => { throw new Error('init'); });
  vendor.getInstanceByDom.mockReturnValueOnce(vendor);
  expect(() => mount({ element: host, theme, spec: spec() })).toThrow(ChartProviderError);
  expect(vendor.dispose).toHaveBeenCalledOnce(); expect(host.childElementCount).toBe(0);
});
it('disposes a failed first render and keeps the real host table visible', async () => {
  vendor.setOption.mockImplementationOnce(() => { throw new Error('render'); });
  const host = element(); const registry = createChartProviderRegistry({ providers: [{ id: 'plugin.echarts', kinds: ['line'], enabled: true, load: async () => ({ mount }) }] });
  const instance = mountChart({ element: host, spec: spec(), registry }); await instance.ready;
  expect(host.querySelector('table')!.textContent).toContain('2026-10-25');
  expect((host.querySelector('[data-chart-fallback]') as HTMLElement).hidden).toBe(false);
  expect(vendor.dispose).toHaveBeenCalledOnce(); expect(host.querySelector('.jini-chart')).toBeNull(); instance.destroy({});
});

it('plots spend and clicks on independent scales with a formatted weekly comparison', () => {
  const host = element();
  const instance = mount({ element: host, theme, spec: spec({ overrides: {
    kind: 'combo', categoryKey: 'week', title: 'Spend and clicks', format: { locale: 'en-US' },
    data: [{ week: 'Nov 16', spend: 105.75, clicks: 1102 }, { week: 'Nov 23', spend: 115.27, clicks: 1234 }],
    series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks', label: 'Clicks' }],
  } }) });
  const options = vendor.setOption.mock.lastCall![0];
  expect(options.series).toMatchObject([{ type: 'bar', data: [{ itemStyle: { borderRadius: [6, 6, 0, 0] } }, { value: 115.27 }] },
    { type: 'line', yAxisIndex: 1, data: [1102, 1234] }]);
  expect(options.series[0].barMaxWidth).toBeLessThan(32);
  expect(options.yAxis[0].axisLabel.formatter(115.27)).toBe('$115.27');
  expect(options.yAxis[1].axisLabel.formatter(1234)).toBe('1,234');
  expect(host.textContent).toContain('$221.02');
  expect(host.textContent).toContain('+9%');
  expect(host.textContent).toContain('2,336');
  instance.destroy({});
});

it('does not total rates or compare against a zero baseline', () => {
  const host = element();
  const instance = mount({ element: host, theme, spec: spec({ overrides: {
    kind: 'bar', categoryKey: 'week', series: [{ key: 'ctr', label: 'Click rate' }],
    data: [{ week: 'A', ctr: 0 }, { week: 'B', ctr: 42 }],
  } }) });
  expect(host.textContent).not.toMatch(/total|infinity|NaN/i);
  instance.destroy({});
});

it.each([true, false])('animates only the first paint with reduced motion set to %s', reduced => {
  vi.stubGlobal('matchMedia', vi.fn().mockReturnValue({ matches: reduced }));
  const input = { theme, spec: spec({ overrides: { kind: 'bar' } }) };
  const instance = mount({ element: element(), ...input });
  expect(vendor.setOption.mock.lastCall![0]).toMatchObject({
    animation: !reduced,
    xAxis: { axisLabel: { fontSize: 10, fontWeight: 500 } },
    yAxis: { splitLine: { lineStyle: { width: 1, type: [4, 4] } } },
  });
  instance.update(input);
  expect(vendor.setOption.mock.lastCall![0].animation).toBe(false);
  instance.destroy({});
});

const labeled = ({ overrides }: { overrides: Partial<ChartSpec> }) => spec({ overrides: { kind: 'bar', categoryKey: 'line', title: 'Clicks', series: [{ key: 'clicks', label: 'Clicks' }],
  data: [{ line: 'A', clicks: 1200000 }, { line: 'B', clicks: 5 }], ...overrides } });

it('uses whole-number ticks for whole-number data only', () => {
  for (const [clicks, step] of [[2, 1], [2.5, undefined]] as const) {
    const instance = mount({ element: element(), theme, spec: labeled({ overrides: { data: [{ line: 'A', clicks }, { line: 'B', clicks: 1 }] } }) });
    expect(vendor.setOption.mock.lastCall![0].yAxis.minInterval).toBe(step);
    instance.destroy({});
  }
});

it('names both axes from the spec and keeps the caption free of them', () => {
  const host = element();
  const instance = mount({ element: host, theme, spec: labeled({ overrides: { axes: { x: { label: 'Line item' }, y: { label: 'Clicks (count)' } } } }) });
  const options = vendor.setOption.mock.lastCall![0];
  expect(options.xAxis).toMatchObject({ name: 'Line item', nameLocation: 'middle' });
  expect(options.yAxis).toMatchObject({ name: 'Clicks (count)', nameLocation: 'middle' });
  expect(options.yAxis).toMatchObject({ nameMoveOverlap: true });
  expect(options.grid).toMatchObject({ outerBoundsMode: 'same', outerBoundsContain: 'all' });
  expect(options.grid).not.toHaveProperty('containLabel');
  expect(host.querySelector('.om-plot-caption')?.textContent).toBe('Clicks');
  instance.destroy({});
});

it('names each side of a combo chart from its own series', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { kind: 'combo', categoryKey: 'week', title: 'T',
    series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks', label: 'Clicks' }], data: [{ week: 'A', spend: 1, clicks: 2 }] } }) });
  const options = vendor.setOption.mock.lastCall![0];
  expect(options.yAxis.map((axis: { name: string }) => axis.name)).toEqual(['Spend (USD)', 'Clicks']);
  instance.destroy({});
});

it('defaults the y name to the single series label and hides raw keys', () => {
  const instance = mount({ element: element(), theme, spec: labeled({ overrides: { categoryKey: 'line_item_id', data: [{ line_item_id: 'A', clicks: 1 }] } }) });
  const options = vendor.setOption.mock.lastCall![0];
  expect(options.yAxis.name).toBe('Clicks');
  expect(options.xAxis.name).toBeUndefined();
  expect(options.grid.bottom).toBeLessThan(30);
  instance.destroy({});
});

it('keeps axis labels in the caption for pie, which has no axes, and falls back without a title', () => {
  const host = element();
  const pie = mount({ element: host, theme, spec: labeled({ overrides: { kind: 'pie', data: [{ line: 'A', clicks: 1 }], axes: { y: { label: 'Clicks (count)' } } } }) });
  expect(host.querySelector('.om-plot-caption')?.textContent).toBe('Clicks · count');
  pie.destroy({});
  const bare = element();
  const bar = mount({ element: bare, theme, spec: labeled({ overrides: { title: undefined, axes: { y: { label: 'Clicks (count)' } } } }) });
  expect(bare.querySelector('.om-plot-caption')?.textContent).toBe('Clicks (count)');
  bar.destroy({});
});

const weeklySpend: Partial<ChartSpec> = {
  categoryKey: 'week', series: [{ key: 'spend', label: 'Spend (USD)' }],
  data: [{ week: '2026-12-01', spend: 0 }, { week: '2026-12-08', spend: null }, { week: '2026-12-15', spend: '' }],
};

it.each(['line', 'bar'])('represents blank %s cells as gaps while keeping zero and the source rows', kind => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { ...weeklySpend, kind } }) });
  const plotted: (number | null | { value: number | null })[] = vendor.setOption.mock.lastCall![0].series[0].data;
  expect(plotted.map(point => point && typeof point === 'object' ? point.value : point)).toEqual([0, null, null]);
  instance.destroy({});
});

it.each(['line', 'pie'])('draws a row with no value as a gap in a %s chart', kind => {
  const data = [...weeklySpend.data!, { week: '2026-12-22' }];
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { ...weeklySpend, kind, data } }) });
  expect(vendor.setOption).toHaveBeenCalled();
  instance.destroy({});
});

it.each(['$1,234', '12%'])('names the row and column that contain formatted text %s', text => {
  const data = [weeklySpend.data![0], { week: '2026-12-08', spend: text }];
  expect(() => mount({ element: element(), theme, spec: spec({ overrides: { ...weeklySpend, data } }) }))
    .toThrow(/Row 2, column "spend"/);
});

it.each([
  { weeks: ['2026-12-01', '2026-12-08'], first: 'Dec 1' },
  { weeks: ['2026-12-01', '2027-01-01'], first: 'Dec 1, 2026' },
])('thins ISO date ticks and shows the year only across years', ({ weeks, first }) => {
  const data = weeks.map(week => ({ week, spend: 98.15 }));
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { ...weeklySpend, data } }) });
  const { xAxis } = vendor.setOption.mock.lastCall![0];
  expect(xAxis.data).toEqual(weeks);
  expect(xAxis.axisLabel).toMatchObject({ interval: 'auto', hideOverlap: true });
  expect(xAxis.axisLabel.overflow).toBeUndefined();
  expect(xAxis.axisLabel.formatter(weeks[0], 0)).toBe(first);
  instance.destroy({});
});

it('uses the distinguishing part of crowded campaign names while retaining the tooltip categories', () => {
  const host = element();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(185);
  const campaigns = ['Brand awareness | Prospecting | North', 'Brand awareness | Prospecting | South'];
  const instance = mount({ element: host, theme, spec: spec({ overrides: {
    kind: 'bar', categoryKey: 'campaign', series: [{ key: 'spend', label: 'Spend (USD)' }],
    data: campaigns.map(campaign => ({ campaign, spend: 98.15 })),
  } }) });
  const { xAxis, tooltip } = vendor.setOption.mock.lastCall![0];
  expect(xAxis.data).toEqual(campaigns);
  expect(tooltip.trigger).toBe('axis');
  expect(campaigns.map(xAxis.axisLabel.formatter)).toEqual(['…North', '…South']);
  instance.destroy({});
});

it('never cuts a day or a word in half on a narrow axis', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(700);
  const days = Array.from({ length: 14 }, (_, index) => 'Dec ' + (index + 1));
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'bar', categoryKey: 'day', series: [{ key: 'spend', label: 'Spend (USD)' }],
    data: days.map(day => ({ day, spend: 98.15 })),
  } }) });
  expect(days.map(vendor.setOption.mock.lastCall![0].xAxis.axisLabel.formatter)).toEqual(days);
  instance.destroy({});
});

it.each([
  { names: ['Product launch week 10', 'Product launch week 11'], ticks: ['…10', '…11'] },
  { names: ['Retargeting visitors', 'Retargeting viewers'], ticks: ['…visitors', '…viewers'] },
  { names: ['ProspectingAudience1', 'ProspectingAudience2'], ticks: ['…1', '…2'] },
])('drops only whole words from crowded labels like $names', ({ names, ticks }) => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(185);
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'bar', categoryKey: 'campaign', series: [{ key: 'spend', label: 'Spend (USD)' }],
    data: names.map(campaign => ({ campaign, spend: 98.15 })),
  } }) });
  expect(names.map(vendor.setOption.mock.lastCall![0].xAxis.axisLabel.formatter)).toEqual(ticks);
  instance.destroy({});
});

it('distinguishes labels that also share a longer prefix with one neighbor', () => {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(185);
  const campaigns = ['Brand awareness | Prospecting | Western region | France',
    'Brand awareness | Prospecting | Western region | Spain',
    'Brand awareness | Prospecting | Eastern region | Poland'];
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'bar', categoryKey: 'campaign', series: [{ key: 'spend', label: 'Spend (USD)' }],
    data: campaigns.map(campaign => ({ campaign, spend: 98.15 })),
  } }) });
  const tick = vendor.setOption.mock.lastCall![0].xAxis.axisLabel.formatter;
  expect(campaigns.map(campaign => tick(campaign).slice(0, 5))).toEqual(['…Fran', '…Spai', '…East']);
  instance.destroy({});
});

it('shows a readable currency total and formatted value and share on donut slices', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'pie', categoryKey: 'channel', series: [{ key: 'spend', label: 'Spend (USD)' }],
    data: [{ channel: 'Search', spend: 1484.15 }, { channel: 'Social', spend: 1484 }],
  } }) });
  const { graphic, series } = vendor.setOption.mock.lastCall![0];
  expect(graphic.elements[0].children[0].style.text).toBe('$2.97K');
  expect(series[0].label.show).toBe(true);
  expect(series[0].label.formatter({ name: 'Search', value: 1484.15 })).toBe('$1,484.15\n50%');
  instance.destroy({});
});

it('labels an all-zero pie instead of leaving the plot blank', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'pie', categoryKey: 'channel', series: [{ key: 'spend', label: 'Spend (USD)' }],
    data: [{ channel: 'Search', spend: 0 }, { channel: 'Social', spend: 0 }],
  } }) });
  const { graphic } = vendor.setOption.mock.lastCall![0];
  expect(graphic.elements[0].children[0].style.text).toBe('All values are zero');
  instance.destroy({});
});

it.each(['light', 'dark'] as const)('distinguishes 16 line series in %s mode', mode => {
  const channels = ['Search', 'Social', 'Display', 'Shopping', 'Video', 'Email', 'Affiliates', 'Referral',
    'Direct', 'Organic social', 'Organic search', 'Audio', 'Programmatic', 'Retargeting', 'Native', 'Partner'];
  const series = channels.map(label => ({ key: label, label }));
  const data = [{ week: '2026-12-01', ...Object.fromEntries(channels.map((channel, index) => [channel, index + 1])) }];
  const instance = mount({ element: element(), theme: { mode }, spec: spec({ overrides: { categoryKey: 'week', series, data } }) });
  const datasets: { itemStyle: { color: string }; lineStyle: { type: string } }[] = vendor.setOption.mock.lastCall![0].series;
  expect(new Set(datasets.map(({ itemStyle }) => itemStyle.color)).size).toBe(16);
  expect(new Set(datasets.map(({ lineStyle }) => lineStyle.type)).size).toBeGreaterThan(1);
  instance.destroy({});
});

it('shows real heatmap limits and centers the two colors at zero while leaving missing cells absent', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: { ...revenueHeatmap, data: [
    { day: '2026-12-19', channel: 'Search', revenue: -50 },
    { day: '2026-12-19', channel: 'Social', revenue: null },
    { day: '2026-12-20', channel: 'Search', revenue: 125 },
    { day: '2026-12-20', channel: 'Social', revenue: 0 },
  ] } }) });
  const { series, visualMap, tooltip } = vendor.setOption.mock.lastCall![0];
  expect(visualMap).toMatchObject({ min: -1, max: 1, dimension: 3, text: ['125', '-50'] });
  expect(visualMap.inRange.color).toHaveLength(3);
  expect(visualMap.inRange.color[1]).not.toBe(tooltip.backgroundColor);
  expect(series[0].data).toEqual([[0, 0, -50, -1], [1, 0, 125, 1], [1, 1, 0, 0]]);
  expect(series[0].encode.tooltip).toEqual([2]);
  instance.destroy({});
});

it('uses the same precision for grouped bar labels and omits labels wider than their slot', () => {
  const host = element();
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(540);
  const instance = mount({ element: host, theme, spec: spec({ overrides: {
    kind: 'bar', categoryKey: 'channel', series: [{ key: 'clicks', label: 'Clicks' }, { key: 'conversions', label: 'Conversions' }],
    data: [{ channel: 'Search', clicks: 5, conversions: 2.25 }, { channel: 'Social', clicks: 987654.25, conversions: 0 }],
  } }) });
  const [clicks, conversions] = vendor.setOption.mock.lastCall![0].series;
  expect(clicks.label.formatter({ value: 5 })).toBe('5.00');
  expect(conversions.label.formatter({ value: 0 })).toBe('0.00');
  expect(clicks.label.formatter({ value: 987654.25 })).toBe('');
  instance.destroy({});
});

it.each([
  { axes: { y: { label: 'Spend (USD)' } } },
  { title: 'Weekly spend (USD) by channel' },
])('uses the chart currency for channel series without currency in their labels', overrides => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    ...overrides, kind: 'bar', categoryKey: 'week', series: [{ key: 'search', label: 'Search' }, { key: 'social', label: 'Social' }],
    data: [{ week: '2026-12-01', search: 98.15, social: 100 }],
  } }) });
  const { yAxis, series } = vendor.setOption.mock.lastCall![0];
  expect(yAxis.axisLabel.formatter(100)).toBe('$100.00');
  expect(series[1].tooltip.valueFormatter(98.15)).toBe('$98.15');
  instance.destroy({});
});

it('formats columns from their declared meaning and keeps labels for the rest', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    kind: 'combo', categoryKey: 'day', title: 'Cost in USD', series: [{ key: 'spend' }, { key: 'rate' }],
    columns: { day: { meaning: { kind: 'date' } }, spend: { meaning: { kind: 'currency', code: 'EUR' } },
      rate: { meaning: { kind: 'percent', scale: 'fraction' }, missing: 'gap' } },
    data: [{ day: '2026-12-01T00:00:00Z', spend: 12.5, rate: 0.031 }, { day: '2026-12-02', spend: 20 }],
  } }) });
  const option = vendor.setOption.mock.lastCall![0];
  expect(option.xAxis.data).toEqual(['2026-12-01', '2026-12-02']);
  expect(option.yAxis[0].axisLabel.formatter(20)).toBe('€20.00');
  expect(option.yAxis[1].axisLabel.formatter(0.031)).toBe('3.1%');
  expect(option.series[1].tooltip.valueFormatter(0.031)).toBe('3.1%');
  expect(option.series[1].data).toEqual([0.031, null]);
  instance.destroy({});
});

it('uses plain axis numbers when declared units differ, and one scale for mixed percentages', () => {
  const instance = mount({ element: element(), theme, spec: spec({ overrides: {
    columns: { a: { meaning: { kind: 'currency', code: 'USD' } }, b: { meaning: { kind: 'number' } } },
  } }) });
  expect(vendor.setOption.mock.lastCall![0].yAxis.axisLabel.formatter(20)).toBe('20');
  instance.update({ theme, spec: spec({ overrides: { data: [{ date: 'x', a: 25, b: 0.5 }],
    columns: { a: { meaning: { kind: 'percent', scale: 'whole' } }, b: { meaning: { kind: 'percent', scale: 'fraction' } } } } }) });
  const option = vendor.setOption.mock.lastCall![0];
  expect(option.series.map(({ data }: { data: number[] }) => data)).toEqual([[0.25], [0.5]]);
  expect(option.yAxis.axisLabel.formatter(0.5)).toBe('50%');
  instance.destroy({});
});
