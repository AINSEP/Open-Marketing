import type { NavigationTarget } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createNavigationController } from '../src/features/navigate/index.js';
import type { BrowserRoutePort } from '../src/features/navigate/index.js';
import { testRuntime } from './support/runtime.js';

function fixture(required: { initial?: unknown; refuse?: NavigationTarget } = {}) {
  let path: unknown = required.initial ?? 'workspaces';
  let listener: (() => void) | undefined;
  const time = testRuntime();
  const browser: BrowserRoutePort = {
    read: () => path,
    write({ target }) {
      if (target === required.refuse) return { ok: false, error: { code: 'unavailable', message: 'History blocked', retryable: false } };
      path = target;
      return { ok: true, value: target };
    },
    listen(input) {
      listener = input.listener;
      return () => { listener = undefined; };
    },
  };
  const route = createNavigationController({ browser, timers: time.runtime.timers, timeoutMs: 5000 });
  return {
    route, time, path: () => path,
    pop(input: { path: unknown }) { path = input.path; listener?.(); },
  };
}

function action(input: { actionId: string; target: NavigationTarget }) {
  return { input: { kind: 'navigate', ...input } };
}

function failure(required: { actionId: string; code: string; message: string }) {
  return { status: 'failed', actionId: required.actionId, error: { code: required.code, message: required.message, retryable: false } };
}

it('N01 restores a canvas from a browser route with section parameters', () => {
  const { route } = fixture({ initial: '/addons/plugins?section=installed' });
  expect(route.getSnapshot()).toBe('/addons/plugins');
  route.dispose();
});

it('N02 publishes the canvas committed by browser history', () => {
  const { route, pop } = fixture();
  const seen: string[] = [];
  route.subscribe({ listener: () => { seen.push(route.getSnapshot()); } });
  pop({ path: 'creative?view=library' });
  expect(seen).toEqual(['creative']);
  route.dispose();
});

it('N03 keeps the previous canvas when browser history has an unsupported route', () => {
  const { route, pop } = fixture({ initial: 'settings' });
  pop({ path: 'route-not-in-studio' });
  expect(route.getSnapshot()).toBe('settings');
  route.dispose();
});

it('N04 keeps the committed canvas when a manual navigation write fails', () => {
  const { route, path } = fixture({ initial: 'settings', refuse: 'creative' });
  route.select({ target: 'creative' });
  expect([route.getSnapshot(), path()]).toEqual(['settings', 'settings']);
  route.dispose();
});

it('N05 retains a write failure on replay and completes a fresh action after render', async () => {
  const { route } = fixture({ refuse: 'creative' });
  const refused = action({ actionId: 'blocked', target: 'creative' });
  const error = failure({ actionId: 'blocked', code: 'unavailable', message: 'Browser route update failed' });
  expect(await route.apply(refused)).toEqual(error);
  const retry = route.apply(action({ actionId: 'retry', target: 'campaigns' }));
  route.rendered({ target: 'campaigns' });
  expect(await retry).toEqual({ status: 'completed', actionId: 'retry', target: 'campaigns' });
  expect(await route.apply(refused)).toEqual(error);
  route.dispose();
});

it('N06 keeps a replacement action alive through the superseded deadline', async () => {
  const { route, time } = fixture();
  const original = route.apply(action({ actionId: 'old', target: 'creative' }));
  time.advance({ ms: 4000 });
  const replacement = route.apply(action({ actionId: 'new', target: 'campaigns' }));
  expect(await original).toEqual(failure({ actionId: 'old', code: 'conflict', message: 'Navigation superseded' }));
  time.advance({ ms: 1000 });
  route.rendered({ target: 'campaigns' });
  expect(await replacement).toEqual({ status: 'completed', actionId: 'new', target: 'campaigns' });
  route.dispose();
});

it('N07 times out when only a stale canvas has rendered', async () => {
  const { route, time } = fixture();
  const wait = route.apply(action({ actionId: 'stale', target: 'creative' }));
  route.rendered({ target: 'settings' });
  time.advance({ ms: 5000 });
  expect(await wait).toEqual(failure({ actionId: 'stale', code: 'unavailable',
    message: 'Browser did not acknowledge navigation before timeout' }));
  route.dispose();
});

it('N08 rejects a changed target for an already committed identifier', async () => {
  const { route } = fixture();
  const first = route.apply(action({ actionId: 'same', target: 'creative' }));
  route.rendered({ target: 'creative' });
  await first;
  const result = await route.apply(action({ actionId: 'same', target: 'campaigns' }));
  expect(result).toEqual(failure({ actionId: 'same', code: 'conflict', message: 'Navigation action identifier changed target' }));
  route.dispose();
});

it('N09 continues replay at capacity and refuses a new navigation without writing its route', async () => {
  const { route, path } = fixture();
  for (let index = 0; index < 100; index++) {
    const pending = route.apply(action({ actionId: 'nav-' + index, target: 'settings' }));
    route.rendered({ target: 'settings' });
    expect(await pending).toEqual({ status: 'completed', actionId: 'nav-' + index, target: 'settings' });
  }
  expect(await route.apply(action({ actionId: 'nav-0', target: 'settings' })))
    .toEqual({ status: 'completed', actionId: 'nav-0', target: 'settings' });
  const overflow = route.apply(action({ actionId: 'overflow', target: 'creative' }));
  route.rendered({ target: 'creative' });
  expect(await overflow).toEqual(failure({ actionId: 'overflow', code: 'limit_exceeded', message: 'Navigation action bound reached' }));
  expect(path()).toBe('settings');
  route.dispose();
});

it('N10 detaches the browser listener and settles work on disposal', async () => {
  const { route, pop } = fixture();
  const pending = route.apply(action({ actionId: 'detach', target: 'creative' }));
  route.dispose();
  pop({ path: 'campaigns' });
  route.select({ target: 'activity' });
  expect(route.getSnapshot()).toBe('creative');
  expect(await pending).toEqual(failure({ actionId: 'detach', code: 'unavailable',
    message: 'Browser detached before navigation completed' }));
  expect(await route.apply(action({ actionId: 'closed', target: 'activity' }))).toEqual(failure({
    actionId: 'closed', code: 'unavailable', message: 'No active browser can apply this action',
  }));
});

it('N11 stops publishing to a subscriber after unsubscribe', () => {
  const { route, pop } = fixture();
  const seen: string[] = [];
  const unsubscribe = route.subscribe({ listener: () => { seen.push(route.getSnapshot()); } });
  pop({ path: 'creative' });
  unsubscribe();
  pop({ path: 'campaigns' });
  expect(seen).toEqual(['creative']);
  expect(route.getSnapshot()).toBe('campaigns');
  route.dispose();
});

it('N12 reports invalid actions and unavailable browser separately', async () => {
  const { runtime } = testRuntime();
  const route = createNavigationController({ browser: null, timers: runtime.timers, timeoutMs: 5000 });
  expect(await route.apply({ input: { kind: 'navigate', actionId: 'bad', target: 'unsupported' } })).toEqual(failure({
    actionId: 'invalid-action', code: 'invalid_input', message: 'Unsupported navigation action',
  }));
  expect(await route.apply(action({ actionId: 'valid', target: 'creative' }))).toEqual(failure({
    actionId: 'valid', code: 'unavailable', message: 'No active browser can apply this action',
  }));
  route.dispose();
});

it('N13 lets assistant navigation open Browser and Marketplace pages', async () => {
  const { route, path } = fixture();
  for (const target of ['browser', '/marketplace/creators'] as const) {
    const pending = route.apply({ input: { kind: 'navigate', actionId: 'open-' + target.replace(/\W/g, ''), target } });
    expect(path()).toBe(target);
    route.rendered({ target });
    expect(await pending).toEqual({ status: 'completed', actionId: 'open-' + target.replace(/\W/g, ''), target });
  }
  route.dispose();
});
