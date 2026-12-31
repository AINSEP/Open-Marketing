/** @vitest-environment jsdom */
import { afterEach, expect, it, vi } from 'vitest';

const app = vi.hoisted(() => ({ start: vi.fn(), create: vi.fn(), traced: vi.fn(), observe: vi.fn(), api: vi.fn() }));
vi.mock('@jini-ai/ui', () => ({ REMIXICON_STYLESHEET_MARKER: 'data-icons' }));
vi.mock('../src/index.js', () => ({ createStudioApp: app.create }));
vi.mock('../src/shared/observability/index.js', () => ({ tracedFetch: app.traced, createStudioObservability: app.observe }));
vi.mock('../src/shared/api/index.js', () => ({ createHttpStudioApi: app.api, createStudioToolOperations: vi.fn() }));
vi.mock('../src/shared/ui/index.js', () => ({ faviconSvg: '<svg/>' }));
vi.mock('../src/shared/ui/route-location.js', () => ({ installCleanRoutes: vi.fn() }));
vi.mock('../src/pages/office/index.js', () => ({ createBrowserOfficeHost: () => ({ office: true }) }));
vi.mock('../src/pages/calendar/index.js', () => ({ createBrowserCalendarHost: () => ({ calendar: true }) }));
vi.mock('../src/pages/automations/index.js', () => ({ createBrowserSchedulerHost: () => ({ scheduler: true }) }));
vi.mock('../src/features/chart-providers/index.js', () => ({ createBrowserChartHost: () => ({ charts: true }) }));

afterEach(() => {
  document.body.replaceChildren();
  document.head.replaceChildren();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  vi.resetModules();
});

it.each([{ configured: true }, { configured: false }])('starts with server-backed features only when configured ($configured)', async ({ configured }) => {
  const send = vi.fn();
  const traced = vi.fn();
  vi.stubGlobal('fetch', send);
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
  document.body.innerHTML = '<div id="root"></div>';
  if (configured) document.head.innerHTML = '<meta name="om-server-url" content="/">';
  app.create.mockReturnValue({ start: app.start });
  app.traced.mockReturnValue(traced);
  app.observe.mockReturnValue({ active: true });
  app.api.mockReturnValue({ connected: true });
  await import('../src/main.js');
  expect(app.start).toHaveBeenCalledOnce();
  expect(document.querySelector('link[rel=icon]')?.getAttribute('href')).toContain(encodeURIComponent('<svg/>'));
  const options = app.create.mock.calls[0]![0];
  if (!configured) {
    expect(options).toMatchObject({ api: undefined, frontend: undefined, scheduler: undefined, office: undefined });
    expect(window.fetch).toBe(send);
    return;
  }
  expect(app.api).toHaveBeenCalledWith(expect.objectContaining({ baseUrl: window.location.origin }));
  expect(options).toMatchObject({ api: { connected: true }, scheduler: { scheduler: true }, office: { office: true },
    calendar: { calendar: true }, charts: { charts: true } });
  expect(options.frontend.reducedMotion()).toBe(true);
  await options.frontend.transport.fetchStream('/stream');
  await app.observe.mock.calls[0]![0].send('/spans');
  expect(traced.mock.calls).toEqual([['/stream']]);
  expect(send.mock.calls).toEqual([['/spans']]);
});

