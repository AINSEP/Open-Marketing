/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LocalAccessSettings } from '../src/app/shell/LocalAccessSettings.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

function fixture(initial: 'locked' | 'open') {
  const { runtime } = testRuntime();
  let mode = initial;
  const localAccess = {
    read: async () => ({ ok: true as const, value: { localAccess: mode } }),
    lock: vi.fn(async () => {
      mode = 'locked';
      return { ok: true, value: { localAccess: 'locked', mcpToken: 'fixture-only' } } as const;
    }),
    requestOpen: vi.fn(async () => {
      mode = 'open';
      return { ok: true, value: { localAccess: 'open' } } as const;
    }),
  };
  const api = { ...createSampleStudioApi({ runtime }), localAccess };
  const mount = () => render(createElement(LocalAccessSettings, { api, runtime }));
  return { ...localAccess, mount };
}

const radio = (name: RegExp) => screen.getByRole<HTMLInputElement>('radio', { name });

it('locks access and shows the token only on request after remount', async () => {
  const f = fixture('open');
  const view = f.mount();
  await waitFor(() => expect(radio(/^Open:/).checked).toBe(true));
  fireEvent.click(radio(/^Locked:/));
  expect((await screen.findByDisplayValue<HTMLInputElement>('fixture-only')).readOnly).toBe(true);
  expect(radio(/^Locked:/).checked).toBe(true);
  expect(f.lock).toHaveBeenCalledWith({});
  view.unmount();
  f.mount();
  const show = await screen.findByRole('button', { name: 'Show tool token' });
  expect(screen.queryByRole('textbox')).toBeNull();
  fireEvent.click(show);
  expect((await screen.findByRole<HTMLInputElement>('textbox')).value).toBe('fixture-only');
});

it('requests open access and removes the displayed token', async () => {
  const f = fixture('locked');
  f.mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Show tool token' }));
  await screen.findByDisplayValue('fixture-only');
  fireEvent.click(radio(/^Open:/));
  await waitFor(() => expect(radio(/^Open:/).checked).toBe(true));
  expect(f.requestOpen).toHaveBeenCalledWith({});
  expect(screen.queryByRole('textbox')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Show tool token' })).toBeNull();
});
