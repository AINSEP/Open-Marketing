/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { AddonList, Outcome } from '@open-marketing/contracts';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { useInstalledAddons } from '../src/shared/api/installed-addons.hooks.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

it('only shows installed entries from the active host while the new catalog loads', async () => {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const previous = { id: 'previous-skill', kind: 'skill' as const, name: 'Previous skill',
    description: '', version: '1', enabled: true, revision: '1' };
  const initial = { ok: true as const, value: { items: [previous], cursor: null } };
  const late = Promise.withResolvers<Outcome<AddonList>>();
  const next = Promise.withResolvers<Outcome<AddonList>>();
  const previousList = vi.fn().mockResolvedValueOnce(initial).mockReturnValue(late.promise);
  const nextList = vi.fn(() => next.promise);
  const previousHost = { ...sample, addons: { ...sample.addons!, list: previousList } };
  const nextHost = { ...sample, addons: { ...sample.addons!, list: nextList } };
  const view = renderHook(({ api }: { api: StudioApiPort }) => useInstalledAddons({ api, runtime, enabled: true }),
    { initialProps: { api: previousHost } });
  await waitFor(() => expect(view.result.current.items).toEqual([previous]));
  act(() => view.result.current.refresh());
  expect(view.result.current.items).toEqual([previous]);

  view.rerender({ api: nextHost });
  expect(view.result.current).toMatchObject({ loading: true, items: [] });
  await act(async () => late.resolve(initial));
  expect(view.result.current.items).toEqual([]);

  const replacement = { ...previous, id: 'replacement-skill', name: 'Replacement skill' };
  await act(async () => next.resolve({ ok: true, value: { items: [replacement], cursor: null } }));
  expect(view.result.current).toMatchObject({ items: [replacement], loading: false });
  expect(nextList).toHaveBeenCalledOnce();
});
