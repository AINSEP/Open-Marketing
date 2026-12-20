/** @vitest-environment jsdom */
/** The report registry renders through the real Jini chart lifecycle with an injected provider. */
import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { CHART_SPEC_COMPONENT_ID } from '@jini-ai/ui/charts';
import { reportRegistry, loadStudioChartProviders } from '../src/features/chart-providers/index.js';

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
    axes: { x: { label: 'Week (UTC)' }, y: { label: 'Spend (USD)' } }, format: { locale: 'en-US', notation: 'standard' },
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
