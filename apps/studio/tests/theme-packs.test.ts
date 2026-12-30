/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, screen } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { defaultAdminTheme } from '@jini-ai/ui/theme';
import { Shell } from '../src/app/shell/Shell.js';
import { createThemePacks } from '../src/themes/packs.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

const pack = {
  id: 'paper', name: 'Paper', author: 'OM owner', version: '1.0.0',
  schemes: { light: defaultAdminTheme.light, dark: defaultAdminTheme.dark },
  css: '--jini-radius-sm: 9px;',
};

function fixture() {
  const values = new Map<string, string>();
  const storage: Pick<Storage, 'getItem' | 'setItem'> = {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
  };
  return { root: document.createElement('div'), storage };
}

it('installs a JSON file, restores its selection, and removes its tokens', async () => {
  const host = testStudio();
  const appearance = fixture();
  host.props.navigation.select({ target: 'appearance' });
  const props = { ...host.props, appearance };
  try {
    const user = userEvent.setup();
    const view = render(createElement(Shell, props));
    const json = JSON.stringify(pack);
    const file = Object.assign(new File([json], 'paper.json', { type: 'application/json' }), { text: async () => json });
    await user.upload(screen.getByLabelText('Install theme pack'), file);
    await user.click(await screen.findByRole('radio', { name: 'Paper' }));
    expect(appearance.root.style.getPropertyValue('--jini-theme-light-bg')).toBe('#ffffff');
    expect(appearance.root.style.getPropertyValue('--jini-radius-sm')).toBe('9px');
    view.unmount();
    render(createElement(Shell, props));
    expect(screen.getByRole<HTMLInputElement>('radio', { name: 'Paper' }).checked).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Remove Paper' }));
    expect(screen.queryByRole('radio', { name: 'Paper' })).toBeNull();
    expect(appearance.root.getAttribute('data-admin-theme')).toBe('modernist');
    expect(appearance.root.style.length).toBe(0);
  } finally { host.dispose(); }
});

it.each(['color: red;', 'body { --test: red; }', '--test: url(https://example.com/theme);'])('rejects CSS outside the pack token contract', css => {
  const host = fixture();
  const store = createThemePacks(host);
  expect(store.dispatch({ input: { action: 'install', json: JSON.stringify({ ...pack, css }) } })).toMatchObject({
    ok: false, error: { message: expect.stringContaining('custom property') },
  });
  expect(store.getSnapshot().installed).toEqual([]);
  expect(host.root.style.length).toBe(0);
});

it('uses the public application path to reject an incomplete scheme', () => {
  const host = fixture();
  const store = createThemePacks(host);
  const json = JSON.stringify({ ...pack, schemes: { ...pack.schemes, dark: { bg: '#ffffff' } } });
  expect(store.dispatch({ input: { action: 'install', json } })).toMatchObject({ ok: false, error: { message: expect.stringContaining('light and dark') } });
  expect(store.getSnapshot().installed).toEqual([]);
});

it('keeps the active pack when removing it fails to save', () => {
  const host = fixture();
  const store = createThemePacks(host);
  expect(store.dispatch({ input: { action: 'install', json: JSON.stringify(pack) } }).ok).toBe(true);
  expect(store.select({ id: pack.id }).ok).toBe(true);

  vi.spyOn(host.storage, 'setItem').mockImplementationOnce(() => {
    throw new DOMException('Storage quota exceeded', 'QuotaExceededError');
  });
  expect(store.dispatch({ input: { action: 'remove', id: pack.id } })).toMatchObject({
    ok: false, error: { code: 'unavailable' },
  });
  const expected = { active: { id: pack.id }, installed: [{ id: pack.id }] };
  expect(store.getSnapshot()).toMatchObject(expected);
  expect(createThemePacks(host).getSnapshot()).toMatchObject(expected);
});
