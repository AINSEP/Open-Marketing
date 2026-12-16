/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OMChatPane } from '../src/widgets/om-chat/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';
import { mode } from './support/watch-mode.js';

afterEach(() => {
  cleanup();
  localStorage.clear();
});

it('offers the work modes in the gear menu and applies the same preference as the dialog', () => {
  const host = testStudio();
  const fixture = mode({ storage: localStorage });
  try {
    render(createElement(OMChatPane, { ...host.props, watch: fixture.watch, sample: true, available: true, open: true, toggle() {}, storage: localStorage }));
    fireEvent.click(screen.getByRole('button', { name: 'Chat settings' }));
    const gear = screen.getByRole('menu', { name: 'Chat settings' });
    const modes = within(gear).getByRole('group', { name: 'Assistant work mode' });
    for (const name of ['Auto', 'Prefer watch', 'Prefer background']) {
      expect(within(modes).getByRole('menuitemradio', { name })).toBeDefined();
    }
    fireEvent.click(within(modes).getByRole('menuitemradio', { name: 'Prefer watch' }));
    expect(fixture.watch.getSnapshot().preference).toBe('watch');
    expect(localStorage.getItem('om.watch.preference')).toBe('watch');
    fireEvent.click(within(gear).getByRole('menuitem', { name: 'More settings…' }));
    const dialog = screen.getByRole('dialog', { name: 'Chat settings' });
    const dialogModes = within(dialog).getByRole('group', { name: 'Assistant work mode' });
    expect(within(dialogModes).getByRole('radio', { name: 'Prefer watch' })).toHaveProperty('checked', true);
  } finally {
    fixture.dispose();
    host.dispose();
  }
});
