// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { browserRoutes } from '../src/composition/adapters/browser.js';

afterEach(() => window.history.replaceState(null, '', '/'));

it('reads a direct path with its query and excludes the native fragment', () => {
  window.history.replaceState(null, '', '/audience?tab=contacts#workspace-canvas');
  expect(browserRoutes({ host: window }).read({})).toBe('/audience?tab=contacts');
});

it('publishes a History API write with a clean URL', () => {
  const routes = browserRoutes({ host: window });
  const listener = vi.fn();
  const stop = routes.listen({ listener });
  try {
    expect(routes.write({ target: '/chat' })).toEqual({ ok: true, value: '/chat' });
    expect(window.location.pathname).toBe('/chat');
    expect(window.location.hash).toBe('');
    expect(listener).toHaveBeenCalledOnce();
  } finally { stop(); }
});

it('replaces an old bookmark in its history entry', () => {
  window.history.replaceState(null, '', '/#/audience?tab=contacts');
  const length = window.history.length;
  expect(browserRoutes({ host: window }).read({})).toBe('/audience?tab=contacts');
  expect(window.location.pathname + window.location.search + window.location.hash).toBe('/audience?tab=contacts');
  expect(window.history.length).toBe(length);
});

it('leaves a fragment that resembles a network-path URL at the root', () => {
  window.history.replaceState(null, '', '/#//chat');
  expect(() => browserRoutes({ host: window })).not.toThrow();
  expect(window.location.pathname + window.location.hash).toBe('/#//chat');
});
