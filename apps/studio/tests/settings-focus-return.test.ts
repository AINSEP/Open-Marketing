/** @vitest-environment jsdom */
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it } from 'vitest';
import { OMChatPane } from '../src/widgets/om-chat/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(() => { cleanup(); localStorage.clear(); });

function openSettings() {
  const gear = screen.getByRole('button', { name: 'Chat settings' });
  gear.focus();
  fireEvent.click(gear);
  fireEvent.click(within(screen.getByRole('menu', { name: 'Chat settings' })).getByRole('menuitem', { name: 'More settings…' }));
  return { gear, dialog: screen.getByRole('dialog', { name: 'Chat settings' }) };
}

// V2: focus must return to the Chat settings button however the owner closes Settings.
it.each(['Close', 'Escape'])('returns focus to Chat settings after closing Settings with %s', async how => {
  const host = testStudio();
  try {
    render(createElement(OMChatPane, { ...host.props, sample: true, available: true, open: true, toggle() {}, storage: localStorage }));
    const { gear, dialog } = openSettings();
    if (how === 'Close') fireEvent.click(within(dialog).getByRole('button', { name: 'Close' }));
    // jsdom has no native Escape-to-cancel; the browser fires this cancel event for Escape.
    else fireEvent(dialog, new Event('cancel', { cancelable: true }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Chat settings' })).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(gear));
  } finally { host.dispose(); }
});
