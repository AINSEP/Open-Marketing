/** @vitest-environment jsdom */
/** A5 written-only fixtures: real Jini renderer/driver, no model or vendor calls. */
import { TestChatProviders } from "./support/studio.js";
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { renderWithStudioUi as render } from './support/render.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createLabCatalog, parseAgentToRendererMessage } from '@jini-ai/protocol/a2ui';
import { ChatSurfacesProvider } from '@jini-ai/chat/react';
import { executePageCapability } from '@jini-ai/agentic';
import type { A2uiSurfacePayload, SurfaceAcknowledgement } from '@open-marketing/contracts';
import { A2uiSurface } from '../src/widgets/om-chat/A2uiSurface.js';
import { MeasurePage } from '../src/pages/measure/ui/MeasurePage.js';
import { BrowserPage } from '../src/pages/browser/index.js';
import { chatSurfaces, OMChatPane } from '../src/widgets/om-chat/OMChatPane.js';
import { statusNotice } from '../src/widgets/om-chat/dock-chrome.hooks.js';
import type { StudioChartHost } from '../src/features/chart-providers/index.js';
import { dispatchSurfaceAction, surfaceRenderStatus } from '../src/widgets/om-chat/A2uiSurface.hooks.js';
import { bindPageActions, createStudioPageDriver, createChatSession, checkedFrontendFrame } from '../src/features/chat-run/index.js';
import { createSampleStudioApi, createHttpStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { testRuntime } from './support/runtime.js';
import { browserFrontendRequest } from '../src/composition/adapters/browser.js';
import { screenDriver } from './support/page-driver.js';

afterEach(cleanup);

it.each(['installed', 'missing', 'unavailable'] as const)('shows the companion as %s and respects declared hidden settings', async installation => {
  const { runtime } = testRuntime();
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }),
    browserState: async () => ({ ok: true, value: { settings: { backendPluginId: 'fixture-driver', sites: {}, stopped: false }, tabs: [] } }),
    browserBackends: async () => ({ ok: true, value: { items: [{ pluginId: 'other-browser', label: 'Example Companion', installUrl: 'https://example.com/browser/install', installation }] } }),
    browserBackend: async () => ({ ok: true, value: { pluginId: 'fixture-driver', id: 'fixture_browser', label: 'Fixture', values: { companionPath: '/saved' },
      fields: [{ name: 'companionPath', label: 'Companion override', kind: 'string', hidden: true },
        { name: 'nodePath', label: 'Node path', kind: 'string' }, { name: 'browser', label: 'Your browser', kind: 'enum', values: ['chrome'] }] } }),
    browserCommand: vi.fn<NonNullable<StudioApiPort['browserCommand']>>(async () => ({ ok: true, value: null })),
  };
  render(createElement(BrowserPage, { api, runtime }));
  if (installation === 'installed') {
    expect(await screen.findByText('Example Companion is installed.')).toBeDefined();
    expect(screen.queryByRole('link', { name: 'Install Example Companion' })).toBeNull();
  } else {
    if (installation === 'unavailable') expect(await screen.findByText('Could not check whether Example Companion is installed.')).toBeDefined();
    const link = await screen.findByRole('link', { name: 'Install Example Companion' });
    expect(link.getAttribute('href')).toBe('https://example.com/browser/install');
  }
  expect(screen.getByText('Let the assistant use sites you’re already signed in to in your browser.')).toBeDefined();
  expect(await screen.findByRole('combobox', { name: 'Your browser' })).toBeDefined();
  expect(screen.queryByLabelText('Companion override')).toBeNull();
  expect(screen.getByLabelText('Node path')).toBeDefined();
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Save browser settings' })));
  expect(api.browserCommand).toHaveBeenCalledWith(expect.objectContaining({ command: { kind: 'backend',
    body: { backendPluginId: 'fixture-driver', values: { companionPath: '/saved' } } } }));
});

it.each([false, true])('only claims assistant control when browser actions are running (stopped=%s)', async stopped => {
  const { runtime } = testRuntime();
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }),
    browserState: async () => ({ ok: true, value: { settings: { backendPluginId: null, sites: {}, stopped },
      tabs: [{ tabId: 'fixture-tab', origin: 'https://example.test', controller: 'agent' }] } }),
  };
  render(createElement(BrowserPage, { api, runtime }));
  await screen.findByText('https://example.test');
  expect(Boolean(screen.queryByText('Assistant in control'))).toBe(!stopped);
});

it('removes a saved posting account from its channel in Browser settings', async () => {
  const { runtime } = testRuntime();
  const origin = 'https://social.example';
  let postingAccounts: Record<string, { handle: string; label: string }> = { [origin]: { handle: '@saved', label: 'Saved' } };
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async () => {
    postingAccounts = {};
    return { ok: true, value: { status: 'completed', output: { saved: true } } };
  });
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }), tool,
    browserState: async () => ({ ok: true, value: { settings: { backendPluginId: null, sites: {}, stopped: false }, tabs: [], postingAccounts } }),
  };
  render(createElement(BrowserPage, { api, runtime }));
  expect(await screen.findByText(/@saved/)).toBeDefined();
  fireEvent.click(screen.getByRole('button', { name: 'Remove posting account for social.example' }));
  await waitFor(() => expect(screen.queryByText(/@saved/)).toBeNull());
  expect(tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({
    name: 'om_browser_posting_account_set', input: { origin, account: null },
  }) }));
});

it('reads the page again on Try again after a failed state read', async () => {
  const { runtime } = testRuntime();
  const browserState = vi.fn<NonNullable<StudioApiPort['browserState']>>()
    .mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: true } })
    .mockResolvedValue({ ok: true, value: { settings: { backendPluginId: null, sites: {}, stopped: false }, tabs: [] } });
  render(createElement(BrowserPage, { runtime, api: { ...createSampleStudioApi({ runtime }), browserState } }));
  const retry = await screen.findByRole('button', { name: 'Try again' });
  expect(screen.queryByRole('button', { name: 'Stop all browser actions' })).toBeNull();
  fireEvent.click(retry);
  expect(await screen.findByText('No tabs open.')).toBeDefined();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  expect(browserState).toHaveBeenCalledTimes(2);
});

it('shows the effective backend while backend discovery is still pending', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const discovery = Promise.withResolvers<Awaited<ReturnType<NonNullable<StudioApiPort['browserBackends']>>>>();
  const api: StudioApiPort = { ...sample,
    browserState: async () => ({ ok: true, value: { settings: { backendPluginId: 'fixture-default', sites: {}, stopped: false }, tabs: [] } }),
    browserBackends: () => discovery.promise,
    browserBackend: async () => ({ ok: false, error: { code: 'unavailable', message: 'Fixture form unavailable', retryable: true } }),
  };
  render(createElement(BrowserPage, { api, runtime }));
  const picker = await screen.findByRole('combobox', { name: 'Browser' });
  expect(picker.textContent).toContain('fixture-default');
  expect(screen.queryByText('Loading browser…')).toBeNull();
  await act(async () => discovery.resolve({ ok: true, value: { items: [{ pluginId: 'fixture-default', label: 'Fixture browser' }] } }));
  expect(picker.textContent).toContain('Fixture browser');
});

it('pins frontend acknowledgements to a same-origin POST with the original bind and trace headers', async () => {
    const { runtime } = testRuntime();
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response(null, { status: 204 }));
    const send = browserFrontendRequest({ fetch, runtime, observer: { observe() {} } });
    const url = '/api/frontend-sessions/session-1/responses';
    const init = { method: 'POST', headers: { 'x-frontend-bind-token': 'fixture' }, body: '{}' };
    await send({ url, init, timeoutMs: 15000 });
    expect(fetch).toHaveBeenCalledWith(url, expect.objectContaining({ method: 'POST', credentials: 'same-origin', redirect: 'error' }));
    const headers = new Headers(fetch.mock.calls[0][1]?.headers);
    expect(headers.get('x-frontend-bind-token')).toBe('fixture');
    expect(headers.get('x-trace-id')).toBeTruthy();
    for (const invalid of ['https://foreign.invalid' + url, url + '?other=1', url.replace('session-1', '..')])
        await expect(send({ url: invalid, init, timeoutMs: 15000 })).rejects.toThrow('Invalid frontend response route');
    await expect(send({ url, init: { ...init, method: 'GET' }, timeoutMs: 15000 })).rejects.toThrow();
    expect(fetch).toHaveBeenCalledTimes(1);
});
function surface(required: { components?: unknown[]; runId?: string; frontendSessionId?: string } = {}): A2uiSurfacePayload {
    const messages = [
        { version: 'v1.0', createSurface: { surfaceId: 'surface', catalogId: createLabCatalog({}).catalogId, dataModel: {} } },
        { version: 'v1.0', updateComponents: { surfaceId: 'surface', components: required.components ?? [{ id: 'root', component: 'Text', text: 'Fixture surface' }] } },
    ];
    return { type: 'a2ui', version: 'v1.0', surfaceId: 'surface', invocationId: 'invocation', runId: required.runId ?? 'run',
        frontendSessionId: required.frontendSessionId ?? 'frontend', messages: JSON.parse(JSON.stringify(messages)) };
}
function browserFixture() {
    const host = testRuntime(); const acknowledgements: SurfaceAcknowledgement[] = [];
    const api: StudioApiPort = { ...createSampleStudioApi({ runtime: host.runtime }),
        async acknowledgeSurface({ result }) { acknowledgements.push(result); return { ok: true, value: { status: 'recorded' } }; } };
    return { host, api, acknowledgements };
}
function renderSurface(props: Parameters<typeof A2uiSurface>[0]) {
    return render(createElement(ChatSurfacesProvider, { surfaces: chatSurfaces, children: createElement(A2uiSurface, props) }));
}
it('uses the published surface card and reports browser mount evidence', async () => {
    const f = browserFixture(); const payload = surface();
    for (const raw of payload.messages) expect(parseAgentToRendererMessage({ raw }).ok).toBe(true);
    const mounted = renderSurface({ surface: payload, api: f.api, runtime: f.host.runtime, streaming: true, succeeded: false });
    await waitFor(() => expect(screen.getByText('Fixture surface')).toBeTruthy());
    f.host.advance({ ms: 50 });
    await waitFor(() => expect(f.acknowledgements.map(ack => ack.status)).toContain('rendered'));
    expect(surfaceRenderStatus({ root: mounted.container, surfaceId: payload.surfaceId })).toBe('rendered');
    mounted.unmount(); expect(f.host.pending()).toBe(0);
});
it('puts the setup-check heading and each result on separate lines', async () => {
    const f = browserFixture();
    renderSurface({ surface: surface({ components: [
        { id: 'root', component: 'Column', children: ['heading', 'token', 'permissions'] },
        { id: 'heading', component: 'Text', text: 'checks' },
        { id: 'token', component: 'Text', text: 'Access token · Passed' },
        { id: 'permissions', component: 'Text', text: 'Permissions · Passed' },
    ] }), api: f.api, runtime: f.host.runtime, streaming: false, succeeded: true });
    const style = readFileSync(resolve(dirname(fileURLToPath(import.meta.url)), '../src/widgets/om-chat/A2uiSurface.css'), 'utf8');
    render(createElement('style', null, style));
    const column = (await screen.findByText('checks')).parentElement!;
    expect(screen.getByText('Access token · Passed').parentElement).toBe(column);
    expect(screen.getByText('Permissions · Passed').parentElement).toBe(column);
    expect(getComputedStyle(column).display).toBe('flex');
    expect(getComputedStyle(column).flexDirection).toBe('column');
});
it('renders neutral charts as a table without a chart plugin', async () => {
    const f = browserFixture();
    renderSurface({ surface: surface({ components: [{ id: 'root', component: 'recharts.bar-chart', data: [{ name: 'Alpha', count: 7 }], categoryKey: 'name', valueKey: 'count' }] }),
        api: f.api, runtime: f.host.runtime, streaming: false, succeeded: true });
    await waitFor(() => expect(screen.getByRole('table')).toBeTruthy());
    expect(screen.getByText('Alpha')).toBeTruthy(); expect(screen.getByText('7')).toBeTruthy();
    f.host.advance({ ms: 50 });
    await waitFor(() => expect(f.acknowledgements).toContainEqual(expect.objectContaining({
        status: 'rendered', charts: [{ renderer: 'table fallback' }],
    })));
});
it('does not acknowledge renderer refusals as rendered', async () => {
    const f = browserFixture();
    const mounted = renderSurface({ surface: surface({ components: [{ id: 'root', component: 'Text', text: 42 }] }),
        api: f.api, runtime: f.host.runtime, streaming: false, succeeded: false });
    await waitFor(() => expect(mounted.container.querySelector('.a2ui-surface-refused')).toBeTruthy());
    f.host.advance({ ms: 50 });
    await waitFor(() => expect(f.acknowledgements.map(ack => ack.status)).toContain('failed'));
    expect(f.acknowledgements.some(ack => ack.status === 'rendered')).toBe(false);
});
it('dispatches surface actions to catalog tools and rejects foreign surface/run identities', async () => {
    const f = browserFixture(); const calls: unknown[] = [];
    f.api.tool = async input => { calls.push(input.call); return { ok: true, value: { status: 'pending', operationId: input.call.operationId, cardId: 'card' } }; };
    const props = { surface: surface(), api: f.api, runtime: f.host.runtime, streaming: true, succeeded: false };
    const message = { version: 'v1.0', action: { name: 'om_halt_account', surfaceId: 'surface', sourceComponentId: 'root', timestamp: 'fixture', context: { accountId: 'sandbox-account' } } };
    expect(await dispatchSurfaceAction({ props, runId: 'run', message })).toMatchObject({ ok: false, reason: expect.stringContaining('approval is pending') });
    expect(calls).toEqual([expect.objectContaining({ name: 'om_halt_account', input: { accountId: 'sandbox-account' } })]);
    expect(await dispatchSurfaceAction({ props, runId: 'foreign', message })).toMatchObject({ ok: false });
    expect(await dispatchSurfaceAction({ props, runId: 'run', message: { ...message, action: { ...message.action, surfaceId: 'foreign' } } })).toMatchObject({ ok: false });
    expect(calls).toHaveLength(1);
});

function pageFixture(required: { reducedMotion?: boolean } = {}) {
    const host = testRuntime(); const root = document.createElement('main');
    root.innerHTML = '<section data-agent-page="plugins"><button data-agent-element="local" data-agent-role="button">Local</button><button data-agent-element="install" data-agent-role="button">Install</button><section class="approval-card"><button data-agent-element="approve" data-agent-role="button">Approve</button></section><input data-agent-element="key" data-agent-role="field" type="password" name="api-key"><input data-agent-element="draft" data-agent-role="field"></section>';
    document.body.append(root); const navigate = vi.fn(); const scroll = vi.fn(); let active = true;
    const binding = createStudioPageDriver({ dom: { root, pages: { plugins: { label: 'Plugins', navigate } } },
        browser: { reducedMotion: () => required.reducedMotion ?? true, scroll, timers: host.runtime.timers,
            highlightClass: 'fixture-highlight', fadeAnimationName: 'fixture-fade', cleanupFallbackMs: 100 },
        runtime: host.runtime, currentRun: () => active ? { runId: 'run', expiresAt: 301000 } : null,
        localWriteHandles: new Set(['local', 'draft', 'approve', 'key']) });
    return { ...binding, root, host, navigate, scroll, stop() { active = false; }, cleanup() { binding.dispose(); root.remove(); } };
}
it('uses the Jini DOM driver for local controls and refuses business/approval/credential writes', async () => {
    const f = pageFixture(); const clicked = vi.fn(); f.root.querySelector('[data-agent-element="local"]')!.addEventListener('click', clicked);
    await f.driver.click({ handle: 'local' }); expect(clicked).toHaveBeenCalledTimes(1);
    await expect(f.driver.click({ handle: 'install' })).rejects.toThrow('catalog');
    await expect(f.driver.click({ handle: 'approve' })).rejects.toThrow('unavailable');
    await expect(executePageCapability({ driver: f.driver, capabilityId: 'page.fill', input: { handle: 'key', text: 'fixture-only' } })).rejects.toThrow();
    await f.driver.fill({ handle: 'draft', text: 'Fixture text' });
    expect((f.root.querySelector('[data-agent-element="draft"]') as HTMLInputElement).value).toBe('Fixture text');
    f.stop(); await expect(f.driver.click({ handle: 'local' })).rejects.toThrow('live run'); f.cleanup();
});
it('returns state for public page controls and omits private handles that still refuse direct access', async () => {
    const f = pageFixture();
    try {
        f.root.insertAdjacentHTML('beforeend', '<button data-agent-element="shared-control">Public duplicate</button>'
            + '<div data-agent-private><button data-agent-element="hidden-control">Private</button><button data-agent-element="shared-control">Private duplicate</button></div>'
            + '<div id="om-chat"><button data-agent-element="chat-control">Chat</button></div>'
            + '<div data-a2ui-surface-id="surface"><button data-agent-element="surface-control">Surface</button></div>');
        const inventory = { driver: f.driver, capabilityId: 'page.find_elements', input: { withState: true } };
        const result = await executePageCapability(inventory) as { elements: { handle: string }[] };
        expect(result.elements).toContainEqual(expect.objectContaining({ handle: 'local', state: expect.objectContaining({ text: 'Local' }) }));
        for (const handle of ['approve', 'hidden-control', 'chat-control', 'surface-control', 'shared-control']) {
            expect(result.elements).not.toContainEqual(expect.objectContaining({ handle }));
            await expect(f.driver.describeState!({ handle })).rejects.toThrow('unavailable');
        }
        f.stop();
        await expect(executePageCapability(inventory)).rejects.toThrow('live run');
    } finally { f.cleanup(); }
});
it('retains highlight/scroll effects and cleans up on disposal', async () => {
    const f = pageFixture({ reducedMotion: false });
    await f.driver.highlight({ handle: 'draft', durationMs: 50 });
    expect(f.root.querySelector('.fixture-highlight')).toBeTruthy();
    await f.driver.scrollTo({ handle: 'draft' });
    expect(f.scroll).toHaveBeenCalledExactlyOnceWith({ element: f.root.querySelector('[data-agent-element="draft"]'), options: { behavior: 'smooth', block: 'center' } });
    f.dispose(); expect(f.root.querySelector('.fixture-highlight')).toBeNull();
    expect(f.host.pending()).toBe(0);
    await expect(f.driver.navigate({ page: 'plugins' })).rejects.toThrow('live run'); f.root.remove();
});
it('retains the fallback deadline when the same element is highlighted again', async () => {
    const f = pageFixture({ reducedMotion: false });
    try {
        await f.driver.highlight({ handle: 'draft', durationMs: 1 });
        f.host.advance({ ms: 50 });
        await f.driver.highlight({ handle: 'draft', durationMs: 5000 });
        expect(f.host.pending()).toBe(1);
        f.host.advance({ ms: 49 }); expect(f.root.querySelector('.fixture-highlight')).toBeTruthy();
        f.host.advance({ ms: 1 }); expect(f.root.querySelector('.fixture-highlight')).toBeNull();
        expect(f.host.pending()).toBe(0);
    } finally { f.cleanup(); }
});
/** jsdom has no AnimationEvent constructor; supply only the native field the effect reads. */
function fadeEvent(required: { name: string }): Event {
    return Object.assign(new Event('animationend', { bubbles: true }), { animationName: required.name });
}
it('clears only on the current element fade and cancels its fallback', async () => {
    const f = pageFixture({ reducedMotion: false });
    try {
        await f.driver.highlight({ handle: 'local', durationMs: 50 });
        const old = f.root.querySelector('[data-agent-element="local"]')!;
        const draft = f.root.querySelector('[data-agent-element="draft"]')!;
        old.append(document.createElement('span'));
        old.firstElementChild!.dispatchEvent(fadeEvent({ name: 'fixture-fade' }));
        old.dispatchEvent(fadeEvent({ name: 'unrelated-fade' }));
        expect(old.classList.contains('fixture-highlight')).toBe(true);
        await f.driver.highlight({ handle: 'draft', durationMs: 50 });
        expect(old.classList.contains('fixture-highlight')).toBe(false);
        expect(f.host.pending()).toBe(1);
        old.dispatchEvent(fadeEvent({ name: 'fixture-fade' }));
        expect(draft.classList.contains('fixture-highlight')).toBe(true);
        draft.dispatchEvent(fadeEvent({ name: 'fixture-fade' }));
        expect(draft.classList.contains('fixture-highlight')).toBe(false);
        expect(f.host.pending()).toBe(0);
    } finally { f.cleanup(); }
});
it('scrolls smoothly when reduced motion is disabled', async () => {
    const f = pageFixture({ reducedMotion: false });
    try {
        await f.driver.scrollTo({ handle: 'draft' });
        expect(f.scroll).toHaveBeenCalledExactlyOnceWith({ element: f.root.querySelector('[data-agent-element="draft"]'), options: { behavior: 'smooth', block: 'center' } });
    } finally { f.cleanup(); }
});
/** EventSource ABI fixture: Jini owns subscription/deduplication; no local executor replica. */
class FixtureSource extends EventTarget {
    closed = false;
    close() { this.closed = true; }
    frame(required: { input: unknown }) { this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(required.input) })); }
}
/** EventTarget dispatches the same events; adapt only EventSource's overloaded listener ABI. */
function streamSource(required: { source: FixtureSource }): Pick<EventSource, 'addEventListener' | 'close'> {
    return { addEventListener: required.source.addEventListener.bind(required.source) as EventSource['addEventListener'], close: () => required.source.close() };
}
it('backs off repeated frontend failures with Jini’s finite retry schedule and stops on close', async () => {
    const f = pageFixture(); const sources: FixtureSource[] = [];
    const openStream = vi.fn(() => { const source = new FixtureSource(); sources.push(source); return streamSource({ source }); });
    const bridge = bindPageActions({ runtime: f.host.runtime, driver: f.driver, currentRun: () => null,
        onBound() {}, onVoided() {}, onSurface() {}, onError() {}, transport: { baseUrl: '', openStream } });
    try {
        sources[0].frame({ input: { type: 'attached', sessionId: 'frontend', bindToken: 'fixture-token' } });
        await bridge.ready;
        sources[0].dispatchEvent(new Event('error')); expect(sources).toHaveLength(2);
        for (const [index, delay] of [1000, 2000, 4000, 8000, 15000, 30000].entries()) {
            sources.at(-1)!.dispatchEvent(new Event('error'));
            await waitFor(() => expect(f.host.pending()).toBe(1));
            f.host.advance({ ms: delay - 1 }); expect(sources).toHaveLength(index + 2);
            f.host.advance({ ms: 1 }); await waitFor(() => expect(sources).toHaveLength(index + 3));
        }
        sources.at(-1)!.dispatchEvent(new Event('error'));
        await waitFor(() => expect(f.host.pending()).toBe(0));
        f.host.advance({ ms: 60000 }); expect(sources).toHaveLength(8);
        expect(bridge.bindToken()).toBeUndefined();
    } finally { bridge.close(); f.cleanup(); }
});
it('cancels a pending reconnect timer when the frontend bridge closes', async () => {
    const f = pageFixture(); const sources: FixtureSource[] = [];
    const bridge = bindPageActions({ runtime: f.host.runtime, driver: f.driver, currentRun: () => null,
        onBound() {}, onVoided() {}, onSurface() {}, onError() {}, transport: { baseUrl: '',
            openStream() { const source = new FixtureSource(); sources.push(source); return streamSource({ source }); } } });
    try {
        sources[0].frame({ input: { type: 'attached', sessionId: 'frontend', bindToken: 'fixture-token' } });
        await bridge.ready; sources[0].dispatchEvent(new Event('error')); sources[1].dispatchEvent(new Event('error'));
        await waitFor(() => expect(f.host.pending()).toBe(1));
        bridge.close(); expect(f.host.pending()).toBe(0);
        f.host.advance({ ms: 60000 }); await Promise.resolve(); expect(sources).toHaveLength(2);
        expect(sources.every(source => source.closed)).toBe(true);
    } finally { bridge.close(); f.cleanup(); }
});
it('deduplicates invocations and refreshes frontend identity after reconnect', async () => {
    const f = pageFixture(); const source = new FixtureSource(); const replacement = new FixtureSource();
    const openStream = vi.fn().mockReturnValueOnce(source).mockReturnValueOnce(replacement);
    const sent: unknown[] = []; const errors: unknown[] = [];
    const bridge = bindPageActions({ runtime: f.host.runtime, driver: f.driver, currentRun: () => ({ runId: 'run', expiresAt: 301000, frontendSessionId: 'frontend-1' }), onBound() {}, onVoided() {}, onSurface() {}, onError: input => errors.push(input.error), transport: { baseUrl: '',
        openStream,
        request: async input => { sent.push(JSON.parse(String(input.init.body))); return new Response('{}', { status: 200 }); } } });
    source.frame({ input: { type: 'attached', sessionId: 'frontend-1', bindToken: 'fixture-token-1' } });
    await bridge.ready; expect(bridge.sessionId()).toBe('frontend-1');
    const clicked = vi.fn(); f.root.querySelector('[data-agent-element="local"]')!.addEventListener('click', clicked);
    const invocation = { type: 'invocation', invocationId: 'invocation', capabilityId: 'page.click', input: { handle: 'local' }, runId: 'run', frontendSessionId: 'frontend-1' };
    source.frame({ input: invocation }); await waitFor(() => expect(sent).toHaveLength(1));
    source.frame({ input: invocation }); await waitFor(() => expect(sent).toHaveLength(2));
    expect(clicked).toHaveBeenCalledTimes(1);
    source.dispatchEvent(new Event('error')); expect(bridge.sessionId()).toBeUndefined();
    expect(source.closed).toBe(true); expect(openStream).toHaveBeenCalledTimes(2);
    expect(bridge.bindToken()).toBeUndefined();
    const rebound = bridge.rebind({});
    source.frame({ input: { type: 'attached', sessionId: 'stale', bindToken: 'stale-token' } });
    expect(bridge.sessionId()).toBeUndefined(); expect(bridge.bindToken()).toBeUndefined();
    replacement.frame({ input: { type: 'attached', sessionId: 'frontend-2', bindToken: 'fixture-token-2' } });
    await expect(rebound).resolves.toEqual({ sessionId: 'frontend-2', bindToken: 'fixture-token-2' });
    expect(bridge.sessionId()).toBe('frontend-2'); expect(errors).toHaveLength(1);
    expect(bridge.bindToken()).toBe('fixture-token-2'); expect(openStream).toHaveBeenCalledTimes(2);
    source.dispatchEvent(new Event('error')); expect(bridge.sessionId()).toBe('frontend-2');
    replacement.frame({ input: invocation });
    expect(clicked).toHaveBeenCalledTimes(1); expect(errors).toHaveLength(2);
    bridge.close(); expect(replacement.closed).toBe(true); expect(bridge.sessionId()).toBeUndefined();
    replacement.frame({ input: { type: 'attached', sessionId: 'closed', bindToken: 'closed-token' } });
    expect(bridge.sessionId()).toBeUndefined(); expect(bridge.bindToken()).toBeUndefined(); f.cleanup();
});
it('carries frontend session identity into run-start and rejects surfaces for another browser', async () => {
    const f = browserFixture(); const requests: unknown[] = [];
    const api: StudioApiPort = { ...f.api,
        async start(input) { requests.push(input); return { ok: true, value: { runId: 'run', status: 'pending', expiresAt: 301000 } }; },
        async *events() { yield { ok: true, value: { protocolVersion: 1, eventId: 'event', runId: 'run', sequence: 1, correlationId: 'correlation', traceId: 'trace', kind: 'delta', payload: surface({ frontendSessionId: 'foreign' }) } }; },
    };
    const session = createChatSession({ api, runtime: f.host.runtime, frontendSessionId: () => 'frontend',
        async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
    await session.send({ text: 'Fixture' });
    expect(requests).toEqual([expect.objectContaining({ frontendSessionId: 'frontend' })]);
    expect(session.getSnapshot().surfaces).toEqual([]); expect(session.getSnapshot().status).toBe('unavailable'); session.dispose();
});
it('posts browser acknowledgements through the bounded HTTP adapter', async () => {
    const f = browserFixture(); const requests: { url: string; body: unknown }[] = [];
    const api = createHttpStudioApi({ baseUrl: 'http://localhost:4321', runtime: f.host.runtime, observer: { observe() {} },
        fetch: async (url, init) => { requests.push({ url: String(url), body: JSON.parse(String(init?.body)) });
            return new Response(JSON.stringify({ ok: true, value: { status: 'recorded' } }), { status: 200 }); } });
    const result: SurfaceAcknowledgement = { status: 'rendered', surfaceId: 'surface', invocationId: 'invocation', runId: 'run', frontendSessionId: 'frontend' };
    expect(await api.acknowledgeSurface!({ result })).toEqual({ ok: true, value: { status: 'recorded' } });
    expect(requests).toEqual([{ url: 'http://localhost:4321/api/runs/run/surfaces', body: result }]);
});

it('rejects foreign invocation frames before Jini can drive the page', () => {
    const invocation = { type: 'invocation', invocationId: 'inv', runId: 'run', frontendSessionId: 'frontend', capabilityId: 'page.navigate', input: { page: 'settings' } };
    const run = { runId: 'run', frontendSessionId: 'frontend' };
    expect(checkedFrontendFrame({ input: invocation, sessionId: 'frontend', run })).toEqual({ ok: true, type: 'invocation' });
    for (const input of [null, { ...invocation, runId: 'foreign' }, { ...invocation, frontendSessionId: 'foreign' },
        { ...invocation, capabilityId: 'om_campaign_propose_launch' }, { ...invocation, input: 'x'.repeat(65536) }]) {
        expect(checkedFrontendFrame({ input, sessionId: 'frontend', run })).toMatchObject({ ok: false });
    }
    expect(checkedFrontendFrame({ input: invocation, sessionId: 'frontend', run: null })).toMatchObject({ ok: false });
});

/** One live run fixture: explicit abort releases the blocked stream without inventing completion. */
async function liveChatFixture() {
    const f = browserFixture(); const end = Promise.withResolvers<void>(); const starts: unknown[] = [];
    const api: StudioApiPort = { ...f.api,
        async start(input) { starts.push(input); return { ok: true, value: { runId: 'run', status: 'pending', expiresAt: 301000 } }; },
        async *events({ signal }) { signal.addEventListener('abort', () => end.resolve(), { once: true }); await end.promise; },
        async cancel() { return { ok: true, value: { runId: 'run', status: 'cancelled' } }; },
    };
    const session = createChatSession({ api, runtime: f.host.runtime, frontendSessionId: () => 'frontend', frontendBindToken: () => 'fixture-current-token',
        async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
    const sending = session.send({ text: 'Fixture only' }); await waitFor(() => expect(session.currentRun()?.runId).toBe('run'));
    session.receiveSurface({ input: surface() });
    return { ...f, api, starts, session, sending, async stop() { await session.cancel(); await sending; session.dispose(); } };
}
it('groups simultaneous pending cards together while keeping each exact choice separate', async () => {
    const f = await liveChatFixture();
    const cards = ['first-card', 'second-card'].map(cardId => ({ cardId, operationId: cardId + '-op', argumentsDigest: 'a'.repeat(64),
        arguments: { brief: cardId }, classification: 'write' as const, allowedChoices: ['allow' as const, 'cancel' as const], expiresAt: 301000 }));
    try {
        for (const card of cards) f.session.addSurfaceApproval({ card, runId: 'run' });
        const view = render(createElement(OMChatPane, { session: f.session, api: f.api, runtime: f.host.runtime, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
        expect(view.container.querySelectorAll('.om-approval-batch')).toHaveLength(1);
        expect(view.container.querySelectorAll('.om-approval-batch article')).toHaveLength(2);
        expect(screen.getAllByRole('button', { name: 'Allow once' })).toHaveLength(2);
    } finally { await act(async () => { await f.stop(); }); }
});
it('passes the current bind token and shows surface spend approvals in the existing inline card', async () => {
    const f = await liveChatFixture();
    const card = { cardId: 'exact-card', operationId: 'surface-op', argumentsDigest: 'a'.repeat(64), arguments: { tool: 'om_campaign_propose_launch', input: { campaignId: 'fixture' } },
        classification: 'spend' as const, allowedChoices: ['allow', 'cancel'] as const, expiresAt: 301000 };
    f.api.tool = async () => ({ ok: true, value: { status: 'pending', operationId: card.operationId, cardId: card.cardId } });
    f.api.approvalCard = async () => ({ ok: true, value: { ...card, allowedChoices: [...card.allowedChoices] } });
    const props = { surface: surface(), api: f.api, runtime: f.host.runtime, streaming: true, succeeded: false, onPendingApproval: f.session.addSurfaceApproval };
    await act(async () => { await dispatchSurfaceAction({ props, runId: 'run', message: { version: 'v1.0', action: { name: 'om_campaign_propose_launch', surfaceId: 'surface',
        sourceComponentId: 'root', timestamp: 'fixture', context: { campaignId: 'fixture' } } } }); });
    // This fixture starts headlessly; Jini reads its initial transcript only when mounted.
    const view = render(createElement(OMChatPane, { session: f.session, api: f.api, runtime: f.host.runtime, sample: false, available: true, open: true, toggle() {} }), { wrapper: TestChatProviders });
    expect(f.starts).toEqual([expect.objectContaining({ frontendSessionId: 'frontend', frontendBindToken: 'fixture-current-token' })]);
    expect(f.session.getSnapshot().cards).toHaveLength(1); expect(screen.getByRole('heading', { name: 'Exact spend approval' })).toBeTruthy();
    expect(screen.queryByText('Always allow')).toBeNull(); expect(screen.queryByText('Allow for this chat')).toBeNull();
    f.api.approvalCard = async () => ({ ok: true, value: { ...card, allowedChoices: [...card.allowedChoices], decision: 'denied' } });
    await act(async () => { await f.stop(); });
    expect(f.session.getSnapshot().cards).toEqual([]);
    expect(await screen.findByText('Denied · Exact spend approval')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull();
    view.unmount();
});
it('does not insert a different card or dispatch actions from a cancelled surface', async () => {
    const f = browserFixture(); const inserted = vi.fn(); const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async () => ({ ok: true, value: { status: 'pending', operationId: 'op', cardId: 'card' } }));
    const api = { ...f.api, tool, approvalCard: async () => ({ ok: true as const, value: { cardId: 'wrong-card', operationId: 'op', argumentsDigest: 'a'.repeat(64), arguments: {},
        classification: 'write' as const, allowedChoices: ['allow' as const, 'cancel' as const], expiresAt: 301000 } }) };
    const props = { surface: surface(), api, runtime: f.host.runtime, streaming: true, succeeded: false, onPendingApproval: inserted };
    const message = { version: 'v1.0', action: { name: 'fixture_tool', surfaceId: 'surface', sourceComponentId: 'root', timestamp: 'fixture', context: {} } };
    expect(await dispatchSurfaceAction({ props, runId: 'run', message })).toMatchObject({ ok: false, reason: expect.stringContaining('identity mismatch') });
    expect(inserted).not.toHaveBeenCalled();
    expect(await dispatchSurfaceAction({ props: { ...props, streaming: false }, runId: 'run', message })).toMatchObject({ ok: false });
    expect(tool).toHaveBeenCalledTimes(1);
});
it('shares one plugin inventory across chart surfaces and refreshes it on revision change', async () => {
    const f = await liveChatFixture(); const signals: AbortSignal[] = [];
    const mount = vi.fn((input: { element: HTMLElement }) => { input.element.textContent = 'plugin-chart-fixture'; return { update() {}, destroy() { input.element.replaceChildren(); } }; });
    const descriptor = { id: 'uploaded.fixture', pluginId: 'fixture', version: '1.0.0', digest: 'a'.repeat(64), contractVersion: 1 as const,
        kinds: ['bar'], javascript: '/api/addons/v1/chart-assets/' + 'a'.repeat(64) + '/provider.js' };
    const inventory = vi.fn<StudioChartHost['readInventory']>(async input => { signals.push(input.signal); return { ok: true, value: { providers: [descriptor] } }; });
    const importModule = vi.fn(async () => ({ mount }));
    const host: StudioChartHost = { runtime: f.host.runtime, readInventory: inventory, importModule, async loadStylesheet() { return () => {}; } };
    const chart = surface({ components: [{ id: 'root', component: 'recharts.bar-chart', data: [{ name: 'Alpha', count: 7 }], categoryKey: 'name', valueKey: 'count' }] });
    // Change identity values without changing property names.
    const other = { ...chart, surfaceId: 'surface-2', invocationId: 'invocation-2', messages: chart.messages.map(message => JSON.parse(JSON.stringify(message).replaceAll('"surface"', '"surface-2"'))) };
    f.session.receiveSurface({ input: chart }); f.session.receiveSurface({ input: other });
    const props = { session: f.session, api: f.api, runtime: f.host.runtime, sample: false, available: true, open: true, toggle() {}, charts: { host, revision: 1 } };
    const view = render(createElement(OMChatPane, props), { wrapper: TestChatProviders });
    await waitFor(() => expect(mount).toHaveBeenCalledTimes(2));
    expect(inventory).toHaveBeenCalledTimes(1); expect(importModule).toHaveBeenCalledTimes(1);
    view.rerender(createElement(OMChatPane, { ...props, charts: { host, revision: 2 } }));
    await waitFor(() => expect(inventory).toHaveBeenCalledTimes(2)); expect(signals[0]?.aborted).toBe(true);
    view.unmount(); expect(signals[1]?.aborted).toBe(true); await f.stop();
});

it('prefers the site chart provider over inventory order and accepts an owner override', async () => {
    const f = await liveChatFixture();
    const providers = ['plugin.chartjs', 'plugin.echarts', 'plugin.recharts'].map((id, index) => {
        const digest = String(index).repeat(64);
        return { id, pluginId: id, version: '1.0.0', digest, contractVersion: 1 as const, kinds: ['bar'],
            javascript: '/api/addons/v1/chart-assets/' + digest + '/provider.js' };
    });
    const mount = vi.fn((input: { element: HTMLElement }) => { input.element.textContent = 'Rendered'; return { update() {}, destroy() {} }; });
    const host: StudioChartHost = { runtime: f.host.runtime, async readInventory() { return { ok: true, value: { providers } }; },
        async importModule() { return { mount }; }, async loadStylesheet() { return () => {}; } };
    f.session.receiveSurface({ input: surface({ components: [{ id: 'root', component: 'chart.spec', spec: {
        kind: 'bar', data: [{ name: 'Alpha', count: 7 }], categoryKey: 'name', series: [{ key: 'count' }],
    } }] }) });
    const props = { session: f.session, api: f.api, runtime: f.host.runtime, sample: false, available: true, open: true,
        toggle() {}, charts: { host, revision: 1 } };
    const view = render(createElement(OMChatPane, props), { wrapper: TestChatProviders });
    try {
        await waitFor(() => expect(view.container.querySelector('[data-om-chart-provider]')?.getAttribute('data-om-chart-provider')).toBe('plugin.echarts'));
        const override = { ...props, siteProvider: 'plugin.chartjs' };
        view.rerender(createElement(OMChatPane, override));
        await waitFor(() => expect(view.container.querySelector('[data-om-chart-provider]')?.getAttribute('data-om-chart-provider')).toBe('plugin.chartjs'));
    } finally { view.unmount(); await f.stop(); }
});

it('accepts the server binding before the start receipt and cancels its early surface card', async () => {
    const f = browserFixture(); const receipt = Promise.withResolvers<import('@open-marketing/contracts').Outcome<import('../src/shared/api/index.js').StudioRun>>();
    const cancelled: string[] = [];
    const start = vi.fn(async () => receipt.promise);
    const api: StudioApiPort = { ...f.api, start,
        async cancel({ runId }) { cancelled.push(runId); return { ok: true, value: { runId, status: 'cancelled' } }; } };
    const session = createChatSession({ api, runtime: f.host.runtime, frontendSessionId: () => 'frontend', frontendBindToken: () => 'fixture-token',
        async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
    const sending = session.send({ text: 'Fixture' });
    await vi.waitFor(() => expect(start).toHaveBeenCalledOnce());
    session.receiveFrontendBinding({ runId: 'run', expiresAt: 301000, frontendSessionId: 'frontend' });
    expect(session.currentRun()?.runId).toBe('run'); session.receiveSurface({ input: surface() });
    session.addSurfaceApproval({ runId: 'run', card: { cardId: 'early-card', operationId: 'early-op', argumentsDigest: 'a'.repeat(64), arguments: {},
        classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 301000 } });
    expect(session.getSnapshot().cards).toHaveLength(1); await session.cancel();
    expect(cancelled).toEqual(['run']); expect(session.getSnapshot().cards).toEqual([]); expect(session.currentRun()).toBeNull();
    receipt.resolve({ ok: true, value: { runId: 'run', status: 'pending', expiresAt: 301000 } }); await sending;
    expect(session.getSnapshot().status).toBe('cancelled'); session.dispose();
});

it('applies server cancellation frames immediately without another approval request', async () => {
    const f = await liveChatFixture();
    f.session.addSurfaceApproval({ runId: 'run', card: { cardId: 'card', operationId: 'op', argumentsDigest: 'a'.repeat(64), arguments: {},
        classification: 'write', allowedChoices: ['allow', 'cancel'], expiresAt: 301000 } });
    const cancel = vi.fn(f.api.cancel); f.api.cancel = cancel;
    const frame = checkedFrontendFrame({ input: { type: 'voided', runId: 'run', frontendSessionId: 'frontend', status: 'cancelled' },
        run: f.session.currentRun(), sessionId: 'frontend' });
    if (!frame.ok || frame.type !== 'voided') throw new Error('Expected a cancellation frame');
    f.session.voidFrontendRun(frame.binding); await f.sending;
    expect(f.session.currentRun()).toBeNull(); expect(f.session.getSnapshot().cards).toEqual([]); expect(f.session.getSnapshot().status).toBe('cancelled');
    expect(cancel).not.toHaveBeenCalled(); f.session.dispose();
});

for (const scenario of [{ voided: 'cancelled', status: 'cancelled', code: 'canceled' }, { voided: 'interrupted', status: 'unavailable', code: 'failed' }] as const) it('tells the owner once, in plain words, when the server ends a ' + scenario.voided + ' run', async () => {
    const f = browserFixture(); const end = Promise.withResolvers<void>();
    const api: StudioApiPort = { ...f.api,
        async start() { return { ok: true, value: { runId: 'run', status: 'pending', expiresAt: 301000 } }; },
        async *events({ signal }) { signal.addEventListener('abort', () => end.resolve(), { once: true }); await end.promise; } };
    const session = createChatSession({ api, runtime: f.host.runtime, frontendSessionId: () => 'frontend', frontendBindToken: () => 'fixture-current-token',
        async navigate({ action }) { return { status: 'completed', actionId: action.actionId, target: action.target }; } });
    const events: unknown[] = [], errors: string[] = [], statuses: unknown[] = [];
    await session.transport.startRun({ history: [{ id: 'm', role: 'user', content: 'Fixture' }], signal: new AbortController().signal } as never, {
        onEvent: (event: { kind: string }) => { events.push(event); }, onToolInputDelta() {}, onError: (error: Error) => { errors.push(error.message); },
        onCheckpoint: (message: { runStatus?: unknown }) => { statuses.push(message.runStatus); }, onDone() {} } as never);
    session.voidFrontendRun({ runId: 'run', status: scenario.voided });
    const state = session.getSnapshot();
    expect(state.status).toBe(scenario.status);
    expect(state.notice).toContain('stopped before it finished');
    expect(state.notice).toContain('check Activity');
    expect(state.notice).not.toMatch(/voided|reconciliation/i);
    expect(statuses.at(-1)).toBe(scenario.code);
    expect(errors).toEqual([]);
    const terminal = { kind: 'status', code: 'run_terminal', label: state.notice };
    if (scenario.voided === 'interrupted') {
      expect(statusNotice({ state })).toBe(state.notice);
      expect(events).not.toContainEqual(terminal);
    } else {
      expect(statusNotice({ state })).toBe('');
      expect(events).toEqual([terminal]);
    }
    session.dispose();
});

it('excludes private OAuth configuration from page discovery and refuses describing or filling it', async () => {
    const f = pageFixture();
    const panel = document.createElement('form'); panel.setAttribute('data-agent-private', 'true');
    panel.innerHTML = '<label>Private client configuration<input data-agent-element="oauth-client" data-agent-role="field" value="private-client-fixture"></label><input data-agent-element="oauth-secret" data-agent-role="field" type="password" value="private-secret-fixture">';
    f.root.append(panel);
    const elements = await f.driver.findElements({});
    expect(JSON.stringify(elements)).not.toContain('private-client-fixture');
    expect(JSON.stringify(elements)).not.toContain('private-secret-fixture');
    await expect(f.driver.describeField({ handle: 'oauth-client' })).rejects.toThrow('unavailable');
    await expect(f.driver.fill({ handle: 'oauth-secret', text: 'replacement' })).rejects.toThrow();
    f.cleanup();
});

it('discovers actual results controls while retaining the business catalog requirement', async () => {
 const host = testRuntime(); const api = createSampleStudioApi({ runtime: host.runtime });
 const root = document.createElement('main'); document.body.append(root);
 const view = render(createElement(MeasurePage, { api, runtime: host.runtime }), { container: root });
 const binding = createStudioPageDriver({ dom: { root, pages: {} },
  browser: { reducedMotion: () => true, scroll() {}, timers: host.runtime.timers, highlightClass: 'fixture-highlight', fadeAnimationName: 'fixture-fade', cleanupFallbackMs: 100 },
  runtime: host.runtime, currentRun: () => ({ runId: 'run', expiresAt: 301000 }), localWriteHandles: new Set() });
 try {
  await waitFor(() => expect(root.querySelector('[data-agent-element="measure-on-account"]')).toBeTruthy());
  const elements = await binding.driver.findElements({});
  expect(JSON.stringify(elements)).toContain('measure-on-account');
  await expect(binding.driver.click({ handle: 'measure-on-connection' })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.');
  await expect(binding.driver.fill({ handle: 'measure-on-account', text: 'fixture-account' })).rejects.toThrow('Use the tool catalog for this business action');
 } finally { binding.dispose(); view.unmount(); root.remove(); }
});

it('chooses Browser rules and backends through listboxes and saves through the owner API', async () => {
  const { runtime } = testRuntime();
  const browserCommand = vi.fn<NonNullable<StudioApiPort['browserCommand']>>(async () => ({ ok: true, value: null }));
  const api: StudioApiPort = {
    ...createSampleStudioApi({ runtime }), browserCommand,
    browserState: async () => ({ ok: true, value: { settings: { backendPluginId: null, sites: {}, stopped: false }, tabs: [] } }),
    browserBackends: async () => ({ ok: true, value: { items: [{ pluginId: 'fixture-backend', label: 'Fixture browser' }] } }),
    browserBackend: async ({ pluginId }) => ({ ok: true, value: { pluginId, id: 'driver', label: 'Fixture browser',
      fields: [{ name: 'channel', label: 'Channel', kind: 'enum', values: ['stable', 'beta'], required: true }], values: { channel: 'stable' } } }),
  };
  const { container } = render(createElement(BrowserPage, { api, runtime }));
  const rule = await screen.findByRole<HTMLButtonElement>('combobox', { name: 'Rule' });
  await waitFor(() => expect(rule.disabled).toBe(false));
  const { driver } = screenDriver({ root: container, runtime });
  await expect(driver.click({ handle: 'browser-site-mode' })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.');
  expect(browserCommand).not.toHaveBeenCalled();
  fireEvent.click(rule);
  fireEvent.click(await screen.findByRole('option', { name: 'Blocked' }));
  fireEvent.change(screen.getByLabelText('Site address'), { target: { value: 'https://fixture.example' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add rule' }));
  expect(browserCommand).toHaveBeenCalledWith(expect.objectContaining({ command: { kind: 'sites', body: { url: 'https://fixture.example', mode: 'block' } } }));

  const backend = screen.getByRole<HTMLButtonElement>('combobox', { name: 'Browser' });
  await waitFor(() => expect(backend.disabled).toBe(false));
  fireEvent.click(backend);
  fireEvent.click(await screen.findByRole('option', { name: 'Fixture browser' }));
  const channel = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Channel' });
  expect(channel.required).toBe(true);
  expect(channel.classList.contains('jini-input')).toBe(true);
  expect(channel.labels?.[0]?.getAttribute('data-jini-part')).toBe('kit.field-label');
  expect(channel.value).toBe('stable');
  fireEvent.change(channel, { target: { value: 'beta' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save browser settings' }));
  expect(browserCommand).toHaveBeenLastCalledWith(expect.objectContaining({ command: { kind: 'backend', body: { backendPluginId: 'fixture-backend', values: { channel: 'beta' } } } }));
});

it('renders a retained surface again without acknowledging a finished run', async () => {
    const f = browserFixture();
    const mounted = renderSurface({ surface: surface(), api: f.api, runtime: f.host.runtime,
        streaming: false, succeeded: true, acknowledgementEnabled: false });
    await waitFor(() => expect(screen.getByText('Fixture surface')).toBeTruthy());
    f.host.advance({ ms: 50 });
    expect(f.acknowledgements).toEqual([]);
    mounted.unmount();
    expect(f.host.pending()).toBe(0);
});
