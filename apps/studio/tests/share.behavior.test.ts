/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ShareConnection } from '../src/widgets/workspace-canvas/ui/ShareConnection.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';

const oauth = vi.hoisted(() => vi.fn());
vi.mock('../src/shared/api/plugin-oauth.hooks.js', () => ({ usePluginOAuth: oauth }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

const authorizationUrl = 'https://login.invalid/auth';
const tab = { tabId: 'owner', title: 'Login', active: true, url: authorizationUrl, controller: 'agent', dialogOpen: false };

function setup() {
  const timer = testRuntime();
  const tool = vi.fn();
  const signIn = vi.fn();
  const refresh = vi.fn();
  const onConnected = vi.fn();
  const props = { runtime: timer.runtime, api: { ...createSampleStudioApi(timer), tool },
    provider: { id: 'storage', label: 'Storage', connected: false, expiry: false },
    item: { id: 'asset', title: 'File', active: true }, close: vi.fn(), onConnected };
  const flow = { canSignIn: true, signIn, refresh };
  oauth.mockReturnValue(flow);
  const mounted = render(createElement(ShareConnection, props));
  const update = (state: { signal?: AbortSignal; challenge?: { authorizationUrl: string }; connected?: boolean }) => {
    oauth.mockReturnValue({ ...flow, ...state });
    mounted.rerender(createElement(ShareConnection, props));
  };
  return { ...timer, ...mounted, update, tool, refresh, signIn, onConnected };
}

it('opens an isolated popup on click, navigates it and stops polling on connection', () => {
  const popup = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  const flow = setup();
  fireEvent.click(screen.getByRole('button'));
  expect(flow.signIn).toHaveBeenCalledOnce();
  expect(popup.opener).toBeNull();
  flow.update({ challenge: { authorizationUrl } });
  expect(popup.location.replace).toHaveBeenCalledWith(authorizationUrl);
  expect(flow.tool).not.toHaveBeenCalled();
  flow.advance({ ms: 1500 });
  expect(flow.refresh).toHaveBeenCalledOnce();
  flow.update({ connected: true });
  expect(flow.onConnected).toHaveBeenCalledOnce();
  expect(flow.pending()).toBe(0);
});

it('requests owner control of the active matching browser tab and aborts on close', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null);
  const flow = setup();
  flow.tool.mockResolvedValue({ ok: true, value: { status: 'completed', output: { tabs: [tab] } } });
  fireEvent.click(screen.getByRole('button'));
  await act(async () => flow.update({ challenge: { authorizationUrl } }));
  expect(flow.tool.mock.calls[0]![0].call).toMatchObject({ name: 'om_browser_tabs', input: { op: 'open', url: authorizationUrl } });
  expect(flow.tool.mock.calls[1]![0].call).toMatchObject({ name: 'om_browser_handoff', input: { op: 'request', tabId: 'owner', reason: 'sign_in' } });
  flow.unmount();
  expect(flow.tool.mock.calls[1]![0].signal.aborted).toBe(true);
  expect(flow.pending()).toBe(0);
});

it.each([{ ...tab, active: false }, { ...tab, url: 'https://other.invalid' }])('keeps the manual sign-in link when the tab does not match', async candidate => {
  const flow = setup();
  flow.tool.mockResolvedValue({ ok: true, value: { status: 'completed', output: { tabs: [candidate] } } });
  flow.update({ challenge: { authorizationUrl } });
  await waitFor(() => expect(screen.getByRole('alert').textContent).toBe('Could not open sign-in'));
  expect(screen.getByRole('link').getAttribute('href')).toBe(authorizationUrl);
  expect(flow.tool).toHaveBeenCalledOnce();
});

it('closes the pending popup before reopening', () => {
  const popup = { opener: {}, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  const first = setup();
  fireEvent.click(screen.getByRole('button'));
  first.unmount();
  const second = setup();
  expect(popup.close).toHaveBeenCalledOnce();
  expect(second.pending()).toBe(0);
});

it('ignores a late tab after the challenge expires during a read', async () => {
  vi.spyOn(window, 'open').mockReturnValue(null);
  const flow = setup();
  const read = Promise.withResolvers<unknown>();
  flow.tool.mockReturnValueOnce(read.promise);
  flow.update({ challenge: { authorizationUrl } });
  flow.update({});
  await act(async () => { read.resolve({ ok: true, value: { status: 'completed', output: { tabs: [tab] } } }); });
  expect(flow.pending()).toBe(0);
  expect(flow.tool).toHaveBeenCalledOnce();
});

it('stops the popup and poll synchronously when the sign-in owner expires', () => {
  const popup = { opener: {}, location: { replace: vi.fn() }, close: vi.fn() };
  vi.spyOn(window, 'open').mockReturnValue(popup as unknown as Window);
  const flow = setup();
  const owner = flow.runtime.abort();
  fireEvent.click(screen.getByRole('button'));
  flow.update({ signal: owner.signal, challenge: { authorizationUrl } });
  owner.abort();
  expect.soft(flow.pending()).toBe(0);
  expect(popup.close).toHaveBeenCalledOnce();
});
