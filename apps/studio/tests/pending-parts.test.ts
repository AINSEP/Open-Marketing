/** @vitest-environment jsdom */
import { createElement, lazy, Suspense } from 'react';
import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useRouteMounted } from '../src/app/shell/Shell.hooks.js';
import { createPendingParts, PendingPartsContext, usePendingPart } from '../src/app/shell/pending-parts.hooks.js';
import type { NavigationController } from '../src/features/navigate/index.js';

afterEach(cleanup);

it('counts a route as open only once every part of the page is on screen', async () => {
  const deferred = Promise.withResolvers<{ default: () => ReturnType<typeof createElement> }>();
  const Late = lazy(() => deferred.promise);
  const rendered = vi.fn();
  const navigation = { rendered, getSnapshot: () => 'settings', subscribe: () => () => {} } as unknown as NavigationController;
  const parts = createPendingParts();
  function Waiting() { usePendingPart(); return createElement('p', null, 'waiting'); }
  function Mounted() { useRouteMounted({ target: 'settings', navigation, parts }); return null; }
  render(createElement(PendingPartsContext.Provider, { value: parts },
    createElement(Suspense, { fallback: createElement(Waiting) }, createElement(Late)), createElement(Mounted)));
  expect(screen.getByText('waiting')).toBeTruthy();
  expect(rendered).not.toHaveBeenCalled();
  await act(async () => { deferred.resolve({ default: () => createElement('p', null, 'late part') }); });
  expect(await screen.findByText('late part')).toBeTruthy();
  expect(rendered).toHaveBeenCalledWith({ target: 'settings' });
});
