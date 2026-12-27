/** @vitest-environment jsdom */
/** The report registry renders through the real Jini chart lifecycle with an injected provider. */
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { createTranscriptProjection, readableAssistantMessage } from '../src/widgets/om-chat/dock-markdown.rules.js';
import type { ChatMessage } from '@jini-ai/chat';
import { CHART_SPEC_COMPONENT_ID } from '@jini-ai/ui/charts';
import { reportRegistry, loadStudioChartProviders, SavedReportChart } from '../src/features/chart-providers/index.js';

afterEach(cleanup);
const descriptor = { id: 'echarts', pluginId: 'fixture-charts', version: '1.0.0', digest: 'a'.repeat(64), contractVersion: 1, kinds: ['bar', 'combo'],
    javascript: '/api/addons/v1/chart-assets/' + 'a'.repeat(64) + '/provider.js' };

it.each(['bar', 'combo'])('mounts the provider for a %s spec and shows exactly one formatted total', async kind => {
    const mount = vi.fn((input: { element: HTMLElement }) => {
        input.element.append(document.createElement('canvas'));
        return { ready: Promise.resolve(), update() {}, destroy() {} };
    });
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const entry = reportRegistry({ providers: loaded.value, siteProvider: 'echarts' }).list().find(item => item.id === CHART_SPEC_COMPONENT_ID)!;
    const spec = { kind, categoryKey: 'name', series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks' }],
        data: [{ name: 'A', spend: 100.5, clicks: 5 }, { name: 'B', spend: 315.66, clicks: 767 }], totals: { spend: 416.16, clicks: 772 } };
    const view = render(createElement(entry.Component, { spec }));
    await waitFor(() => expect(view.container.querySelector('.jini-chart-host')?.getAttribute('aria-busy')).toBe('false'));
    expect(mount).toHaveBeenCalledTimes(1);
    expect(view.container.querySelector('canvas')).toBeTruthy();
    const fallback = view.container.querySelector<HTMLElement>('[data-chart-fallback]')!;
    expect(fallback.hidden).toBe(true);
    const style = document.createElement('style');
    // jsdom cannot rank layered !important above Jini's unlayered rule (real Chrome does), so pin the source too.
    const css = readFileSync('src/widgets/om-chat/A2uiSurface.css', 'utf8');
    expect(css).toMatch(/\.om-report \[data-chart-fallback\]\[hidden\]\s*\{\s*display:\s*none\s*!important/);
    style.textContent = css;
    document.head.append(style);
    expect(getComputedStyle(fallback).display).toBe('none');
    const totals = [...view.container.querySelectorAll('tfoot tr')].map(row => row.textContent);
    expect(totals).toEqual(['Total$416.16772']);
});

it('omits the shared chart outline inside saved reports', () => {
    const css = readFileSync('src/pages/reports/ui/reports.css', 'utf8');
    expect(css).toMatch(/\.reports-page \.report-card \.om-report\s*\{\s*border:\s*0\s*\}/);
});

const accepted = ['schemaVersion', 'kind', 'provider', 'title', 'description', 'data', 'categoryKey', 'series', 'axes', 'format'];
/** Keep a strict provider fixture that rejects host-only totals and unknown keys. */
function strictMount(input: { element: HTMLElement; spec: Record<string, unknown> }) {
    const unknown = Object.keys(input.spec).filter(key => !accepted.includes(key));
    if (unknown.length) throw Object.assign(new Error('invalid_spec'), { details: { code: 'invalid_spec', cause: { issues: [{ keys: unknown }] } } });
    input.element.append(document.createElement('canvas'));
    return { ready: Promise.resolve(), update() {}, destroy() {} };
}
const demoSpec = { kind: 'combo', provider: 'echarts', title: 'Weekly spend and clicks', description: 'Nov 16-Dec 13', categoryKey: 'week',
    series: [{ key: 'spend', label: 'Spend (USD)' }, { key: 'clicks', label: 'Clicks' }],
    axes: { x: { label: 'Week (UTC)' }, y: { label: 'Spend (USD)' } }, format: { locale: 'en-US', notation: 'standard' as const },
    data: [{ week: 'Nov 16', spend: 98.15, clicks: 182 }, { week: 'Nov 23', spend: 115.52, clicks: 213 }], totals: { spend: 213.67, clicks: 395 } };

it('hands a strict-schema provider the demo chart.spec without totals and draws it', async () => {
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount: strictMount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const entry = reportRegistry({ providers: loaded.value, siteProvider: 'echarts' }).list().find(item => item.id === CHART_SPEC_COMPONENT_ID)!;
    const view = render(createElement(entry.Component, { spec: demoSpec }));
    await waitFor(() => expect(view.container.querySelector('.jini-chart-host')?.getAttribute('aria-busy')).toBe('false'));
    expect(view.container.querySelector('canvas')).toBeTruthy();
    expect(view.container.querySelector<HTMLElement>('[data-chart-fallback]')!.hidden).toBe(true);
});

it('names the rejected key in a console warning when a provider refuses a spec', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount: strictMount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const provider = await loaded.value.list()[0].load({});
    expect(() => provider.mount({ element: document.createElement('div'), spec: { ...demoSpec, mystery: 1 } as never, theme: {} as never, applyTheme: () => {} } as never, { onError: vi.fn() })).toThrow();
    expect(warn.mock.calls[0][0]).toContain('mystery');
    warn.mockRestore();
});

it('keeps the canvas for equal chart.spec updates and updates it when weekly data changes', async () => {
    const update = vi.fn();
    const mount = vi.fn(({ element }: { element: HTMLElement }) => {
        const canvas = element.ownerDocument.createElement('canvas');
        element.append(canvas);
        return { update, destroy: () => canvas.remove() };
    });
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const entry = reportRegistry({ providers: loaded.value, siteProvider: 'echarts' }).list().find(item => item.id === CHART_SPEC_COMPONENT_ID)!;
    const view = render(createElement(entry.Component, { spec: demoSpec }));
    const host = view.container.querySelector('.jini-chart-host')!;
    await waitFor(() => expect(host.getAttribute('aria-busy')).toBe('false'));
    const canvas = host.querySelector('canvas');
    const equal = structuredClone(demoSpec);
    view.rerender(createElement(entry.Component, { spec: equal }));
    await waitFor(() => expect(host.getAttribute('aria-busy')).toBe('false'));
    expect(mount).toHaveBeenCalledTimes(1);
    expect(update).not.toHaveBeenCalled();
    expect(host.querySelector('canvas')).toBe(canvas);

    equal.data[0].spend = 102.15;
    view.rerender(createElement(entry.Component, { spec: equal }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    expect(update.mock.calls[0][0].spec.data[0].spend).toBe(102.15);
    expect(mount).toHaveBeenCalledTimes(1);
    expect(host.querySelector('canvas')).toBe(canvas);
});

it('keeps the finished assistant row when a new reply streams', () => {
    const project = createTranscriptProjection({ project: readableAssistantMessage });
    const completed: ChatMessage = { id: 'assistant-1', role: 'assistant', runId: 'run-1', runStatus: 'succeeded', content: '#### Weekly spend', createdAt: 1766232000000,
        events: [{ kind: 'text', text: '#### Weekly spend' }] };
    const first = project({ messages: [completed] });
    const next = project({ messages: [completed, { id: 'assistant-2', role: 'assistant', content: 'Checking spend…', createdAt: 1766232001000 }] });
    expect(first[0]?.content).toBe('### Weekly spend');
    expect(next[0]).toBe(first[0]);
});

it('says in plain words that the chart failed, and keeps the detail for the assistant', async () => {
    const message = 'Row 1, column "spend" must contain a number.';
    const mount = () => { throw new Error(message); };
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const entry = reportRegistry({ providers: loaded.value, siteProvider: 'echarts' }).list().find(item => item.id === CHART_SPEC_COMPONENT_ID)!;
    const view = render(createElement(entry.Component, { spec: demoSpec }));
    await waitFor(() => expect(view.container.querySelector('[data-chart-failure]')?.textContent).toBe('This chart could not be drawn.'));
    expect(view.container.querySelector('[data-chart-failure]')?.getAttribute('data-chart-failure')).toBe(message);
});

it('shows an empty-period message without mounting axes, then draws when rows arrive', async () => {
    const mount = vi.fn(strictMount);
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const inventory = { providers: loaded.value, siteProvider: 'echarts' };
    const view = render(createElement(SavedReportChart, { ...inventory, spec: { ...demoSpec, data: [], totals: {} } }));
    expect(view.getByRole('status').textContent).toBe('No data for this period');
    expect(mount).not.toHaveBeenCalled();
    view.rerender(createElement(SavedReportChart, { ...inventory, spec: demoSpec }));
    await waitFor(() => expect(view.container.querySelector('canvas')).toBeTruthy());
    expect(mount).toHaveBeenCalledTimes(1);
});

it('explains why the preferred renderer refused the chart and identifies the renderer that drew it', async () => {
    const recharts = { ...descriptor, id: 'plugin.recharts', pluginId: 'openmarketing/charts-recharts',
        kinds: ['bar', 'line', 'pie'], javascript: descriptor.javascript.replace('provider.js', 'recharts.js') };
    const loaded = await loadStudioChartProviders({ descriptors: [recharts, { ...descriptor, kinds: ['bar', 'combo', 'pie'] }],
        importModule: ({ url }) => url === recharts.javascript ? import('../../server/node_modules/@jini-ai/provider-plugins/plugins/charts-recharts/0.7.57/client/provider.js') : Promise.resolve({ mount: strictMount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const entry = reportRegistry({ providers: loaded.value, siteProvider: recharts.id }).list().find(item => item.id === CHART_SPEC_COMPONENT_ID)!;
    const spec = { ...demoSpec, provider: recharts.id, kind: 'pie', series: [{ key: 'spend', label: 'Search' }, { key: 'clicks', label: 'Social' }],
        data: [{ week: '2026-11-16', spend: -98.15, clicks: 213 }] };
    const first = render(createElement(entry.Component, { spec }));
    await waitFor(() => expect(first.container.querySelector('[data-om-chart-provider]')?.getAttribute('data-om-chart-provider')).toBe('echarts'));
    expect(first.getByRole('status').textContent).toBe('plugin.recharts does not support this pie chart with 2 series, axis settings, and number formatting. Rendered with echarts.');
    first.unmount();

    const next = render(createElement(entry.Component, { spec }));
    await waitFor(() => expect(next.getByRole('status').textContent).toContain('Rendered with echarts.'));
});

it('presents the requested weekly breakdown table without a renderer refusal', async () => {
    const mount = vi.fn(strictMount);
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const entry = reportRegistry({ providers: loaded.value, siteProvider: 'echarts' }).list().find(item => item.id === CHART_SPEC_COMPONENT_ID)!;
    const spec = { ...demoSpec, provider: undefined, kind: 'table', title: 'Weekly breakdown' };
    const view = render(createElement(entry.Component, { spec }));
    await waitFor(() => expect(view.container.querySelector('.jini-chart-host')?.getAttribute('aria-busy')).toBe('false'));
    expect(view.getByRole('table', { name: 'Weekly breakdown' })).toBeTruthy();
    expect(view.queryByRole('status')).toBeNull();
    expect(view.container.querySelector('[data-chart-failure]')).toBeNull();
    expect(mount).not.toHaveBeenCalled();
});

it('formats table cells and totals from declared column meanings', async () => {
    const loaded = await loadStudioChartProviders({ descriptors: [descriptor], importModule: async () => ({ mount: vi.fn(strictMount) }),
        dependencies: { signal: new AbortController().signal, loadStylesheet: async () => () => {} } });
    if (!loaded.ok) throw new Error(loaded.error.code);
    const entry = reportRegistry({ providers: loaded.value, siteProvider: 'echarts' }).list().find(item => item.id === CHART_SPEC_COMPONENT_ID)!;
    const spec = { kind: 'table', title: 'Declared', categoryKey: 'name', series: [{ key: 'spend', label: 'Spend' }], format: { locale: 'en-US' },
        columns: { spend: { meaning: { kind: 'currency' as const, code: 'EUR' } } }, data: [{ name: 'A', spend: 10 }, { name: 'B', spend: 2.5 }] };
    const view = render(createElement(entry.Component, { spec }));
    await waitFor(() => expect(view.container.querySelector('tfoot')?.textContent).toContain('€12.50'));
    expect([...view.container.querySelectorAll('tbody tr')].map(row => row.lastElementChild?.textContent)).toEqual(['€10.00', '€2.50']);
});
