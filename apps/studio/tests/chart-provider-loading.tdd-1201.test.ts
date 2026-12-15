/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import type { ChartProvider, ChartSpec } from '@jini-ai/core/contracts/charts';
import type { ChartProviderRegistry } from '@jini-ai/ui/charts';
import type { ChartProviderDescriptor, ChartProviderList, Outcome } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { createElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { createBrowserChartHost, mountChart, useStudioChartProviders } from '../src/features/chart-providers/index.js';
import type { StudioChartHost } from '../src/features/chart-providers/index.js';
import { testRuntime } from './support/runtime.js';
import { createHttpStudioApi } from '../src/shared/api/index.js';

afterEach(cleanup);
const descriptor: ChartProviderDescriptor = { id: 'fixture.chart', pluginId: 'fixture-provider', version: '1', digest: 'a'.repeat(64),
  contractVersion: 1, kinds: ['bar'], javascript: '/api/addons/v1/chart-assets/' + 'a'.repeat(64) + '/provider.js' };
const spec: ChartSpec = { kind: 'bar', categoryKey: 'quarter', series: [{ key: 'revenue' }], data: [{ quarter: 'Q2', revenue: 17 }] };
const loaded: Outcome<ChartProviderList> = { ok: true, value: { providers: [descriptor] } };
const denied: Outcome<ChartProviderList> = { ok: false, error: { code: 'forbidden', message: 'Chart inventory denied', retryable: false } };
const generic = { code: 'unavailable', message: 'Chart providers unavailable', retryable: false };

const importFixture: StudioChartHost['importModule'] = async ({ url }) => {
  if (new URL(url, document.location.origin).href !== new URL(descriptor.javascript, document.location.origin).href) throw new Error('Unexpected chart module: ' + url);
  const provider: ChartProvider<HTMLElement> = {
    mount({ element, spec: chart }) {
      element.textContent = 'Provider plotted ' + chart.data[0].quarter + ': ' + chart.data[0].revenue;
      return { update() {}, destroy() { element.replaceChildren(); } };
    },
  };
  return provider;
};

function fixture(required: { reads: (() => Promise<Outcome<ChartProviderList>>)[] }) {
  const time = testRuntime();
  const reads = [...required.reads];
  const host: StudioChartHost = {
    runtime: time.runtime,
    readInventory({ signal }) {
      const next = reads.shift();
      if (!next || signal.aborted) throw new Error('Unexpected inventory read');
      return next();
    },
    importModule: importFixture,
    async loadStylesheet({ url }) { throw new Error('Unexpected stylesheet: ' + url); },
  };
  return host;
}

function viewOf(required: { host: StudioChartHost }) {
  return renderHook(({ revision }) => useStudioChartProviders({ host: required.host, revision }), { initialProps: { revision: 0 } });
}

async function output(required: { registry: ChartProviderRegistry }) {
  const element = document.createElement('div');
  const chart = mountChart({ element, spec, registry: required.registry });
  try {
    await chart.ready;
    const fallback = element.querySelector<HTMLElement>('[data-chart-fallback]');
    return { plot: element.textContent?.includes('Provider plotted Q2: 17'),
      table: fallback?.hidden === false ? fallback.querySelector('table')?.textContent : undefined };
  } finally { chart.destroy({}); }
}

it('C01 replaces a loaded provider with the data table as soon as a new revision loads', async () => {
  const pending = Promise.withResolvers<Outcome<ChartProviderList>>();
  const view = viewOf({ host: fixture({ reads: [async () => loaded, () => pending.promise] }) });
  await act(async () => {});
  expect((await output({ registry: view.result.current.providers })).plot).toBe(true);
  view.rerender({ revision: 1 });
  expect(view.result.current.providers.list().map(provider => provider.id)).toEqual([]);
  const rendering = await output({ registry: view.result.current.providers });
  expect(rendering.plot).toBe(false);
  expect(rendering.table).toContain('Q217');
  await act(async () => { pending.resolve(loaded); });
});

it('C02 exposes typed inventory failure and renders a chart after a revision retry', async () => {
  const view = viewOf({ host: fixture({ reads: [async () => denied, async () => loaded] }) });
  await waitFor(() => expect(view.result.current.error).toEqual(denied.error));
  view.rerender({ revision: 1 });
  await act(async () => {});
  expect(view.result.current.error).toBeNull();
  expect((await output({ registry: view.result.current.providers })).plot).toBe(true);
});

it('C03 turns an inventory exception into a fixed error and the data table', async () => {
  const view = viewOf({ host: fixture({ reads: [async () => { throw new Error('private vendor response'); }] }) });
  await waitFor(() => expect(view.result.current.error).toEqual(generic));
  const rendering = await output({ registry: view.result.current.providers });
  expect(rendering.plot).toBe(false);
  expect(rendering.table).toContain('Q217');
});

it('C04 keeps the replacement chart when an earlier inventory finishes successfully', async () => {
  const pending = Promise.withResolvers<Outcome<ChartProviderList>>();
  const view = viewOf({ host: fixture({ reads: [() => pending.promise, async () => loaded] }) });
  view.rerender({ revision: 1 });
  await act(async () => {});
  await act(async () => { pending.resolve({ ok: true, value: { providers: [] } }); });
  expect((await output({ registry: view.result.current.providers })).plot).toBe(true);
});

it('C05 keeps the replacement chart when the previous inventory throws late', async () => {
  const pending = Promise.withResolvers<Outcome<ChartProviderList>>();
  const view = viewOf({ host: fixture({ reads: [() => pending.promise, async () => loaded] }) });
  view.rerender({ revision: 1 });
  await act(async () => {});
  await act(async () => { pending.reject(new Error('abandoned request')); });
  expect(view.result.current.error).toBeNull();
  expect((await output({ registry: view.result.current.providers })).plot).toBe(true);
});

it('C06 returns validation failure when admitted inventory has duplicate provider IDs', async () => {
  const view = viewOf({ host: fixture({ reads: [async () => ({ ok: true, value: { providers: [descriptor, descriptor] } })] }) });
  await waitFor(() => expect(view.result.current.error).toEqual({
    code: 'invalid_input', message: 'Invalid chart provider inventory', retryable: false,
  }));
  const rendering = await output({ registry: view.result.current.providers });
  expect(rendering.plot).toBe(false);
  expect(rendering.table).toContain('Q217');
});

it('C07 exposes the real inventory deadline and recovers on the next revision', async () => {
  const time = testRuntime();
  let stalled = true;
  const api = createHttpStudioApi({ baseUrl: 'http://fixture.test', runtime: time.runtime, observer: { observe() {} },
    async fetch(url, init) {
      if (new URL(String(url)).pathname !== '/api/tools/call' || init?.method !== 'POST' || init.credentials !== 'same-origin' || !init.signal) throw new Error('Unexpected inventory request');
      if (!stalled) return Response.json({ ok: true, value: { status: 'completed', output: { providers: [descriptor], revision: 'f'.repeat(64), nextCursor: null } } });
      const signal = init.signal;
      return new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      });
    },
  });
  const host = createBrowserChartHost({ document, api, runtime: time.runtime, importModule: importFixture });
  const view = viewOf({ host });
  await act(async () => { time.advance({ ms: 14999 }); });
  expect(view.result.current.error).toBeNull();
  await act(async () => { time.advance({ ms: 1 }); });
  expect(view.result.current.error).toEqual(generic);
  stalled = false;
  view.rerender({ revision: 1 });
  await waitFor(() => expect(view.result.current.error).toBeNull());
  await waitFor(async () => expect((await output({ registry: view.result.current.providers })).plot).toBe(true));
});

it('C08 revokes a previously issued lazy provider on unmount', async () => {
  const view = viewOf({ host: fixture({ reads: [async () => loaded] }) });
  await act(async () => {});
  const { providers } = view.result.current;
  expect((await output({ registry: providers })).plot).toBe(true);
  view.unmount();
  const rendering = await output({ registry: providers });
  expect(rendering.plot).toBe(false);
  expect(rendering.table).toContain('Q217');
});

function RegistryProbe(required: { host: StudioChartHost; revision: number; observe: (snapshot: ReturnType<typeof useStudioChartProviders>) => void }) {
  required.observe(useStudioChartProviders(required));
  return null;
}

it('C09 discards validated inventory if the revision changes before it can publish', async () => {
  const superseded = Promise.withResolvers<Outcome<ChartProviderList>>();
  const replacement = Promise.withResolvers<Outcome<ChartProviderList>>();
  const host = fixture({ reads: [() => superseded.promise, () => replacement.promise] });
  const root = createRoot(document.createElement('div'));
  let snapshot: ReturnType<typeof useStudioChartProviders> | undefined;
  const render = ({ revision }: { revision: number }) => flushSync(() => root.render(createElement(RegistryProbe, {
    host, revision, observe(value) { snapshot = value; },
  })));

  try {
    await act(async () => { render({ revision: 0 }); });
    await act(async () => {
      superseded.resolve(loaded);
      // The inventory continuation begins validating before this revision commits.
      await Promise.resolve();
      render({ revision: 1 });
    });
    if (!snapshot) throw new Error('Chart snapshot did not render');
    expect(snapshot.providers.list().map(provider => provider.id)).toEqual([]);
    const rendering = await output({ registry: snapshot.providers });
    expect(rendering.table).toContain('Q217');
    await act(async () => { replacement.resolve(loaded); });
  } finally {
    await act(async () => { root.unmount(); });
  }
});

it('C-dev hands the module loader an absolute URL so Vite dev cannot append ?import to a chart asset', async () => {
  // Vite's dev client rewrites a variable import("/path") to "/path?import"; the asset route refuses any query,
  // which silently turned every dev-served chart into a table. Absolute URLs are left alone by Vite.
  const seen: string[] = [];
  const time = testRuntime();
  const host = createBrowserChartHost({ document, api: { tool: async () => ({ ok: true, value: {} }) } as never, runtime: time.runtime,
    importModule: async ({ url }) => { seen.push(url); return {}; } });
  await host.importModule({ url: descriptor.javascript });
  expect(seen).toEqual([new URL(descriptor.javascript, document.location.origin).href]);
  expect(seen[0]).toMatch(/^https?:\/\//);
});
