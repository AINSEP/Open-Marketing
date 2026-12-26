/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

it('holds history, assistant and one settings menu in the top bar and drops the floating button', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    const { container } = render(createElement(Shell, host.props));
    const bar = screen.getByRole('group', { name: 'Top bar' });
    expect(within(bar).getByRole('button', { name: 'Back' })).toBeDefined();
    expect(within(bar).getByRole('button', { name: 'Forward' })).toBeDefined();
    expect(within(screen.getByRole('navigation', { name: 'Features' })).queryByRole('button', { name: 'Back' })).toBeNull();
    expect(container.querySelector('.shell > .chat-fab')).toBeNull();
    const chat = within(bar).getByRole('button', { name: 'Open assistant' });
    expect(chat.getAttribute('aria-expanded')).toBe('false');
    await user.click(chat);
    const close = within(bar).getByRole('button', { name: 'Close assistant' });
    expect(close.getAttribute('aria-expanded')).toBe('true');
    // An open assistant's toggle is a bare X, so it keeps the tooltip saying what it closes.
    await waitFor(() => expect(close.getAttribute('title')).toBe('Close assistant'));
    expect(within(bar).queryByRole('button', { name: 'Workspace menu' })).toBeNull();
    const gear = within(bar).getByRole('button', { name: 'Settings' });
    expect(gear.getAttribute('aria-expanded')).toBe('false');
    await user.click(gear);
    expect(within(bar).getByRole('menuitem', { name: 'Go to settings' })).toBeDefined();
    const dark = within(bar).getByRole('menuitemcheckbox', { name: 'Dark mode' });
    expect(dark.getAttribute('aria-checked')).toBe('false');
    await user.click(dark);
    expect(dark.getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('navigation', { name: 'Features' })?.querySelector('.memory-chip')).toBeNull();
    expect(await within(bar).findByRole('status')).toBeDefined();
    expect(bar.closest('.workspace-main')).not.toBeNull();
  } finally { host.dispose(); }
});

it('closes the settings menu when Shift+Tab returns focus to its trigger', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const gear = within(screen.getByRole('group', { name: 'Top bar' })).getByRole('button', { name: 'Settings' });
    gear.focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Go to settings' }));
    await user.tab({ shift: true });
    expect(document.activeElement).toBe(gear);
    expect(gear.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('menu', { name: 'Settings' })).toBeNull();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('menu', { name: 'Settings' })).toBeDefined();
  } finally { host.dispose(); }
});

it('opens Settings from the gear menu and restores focus on exit', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const bar = screen.getByRole('group', { name: 'Top bar' });
    const settings = within(bar).getByRole('button', { name: 'Settings' });
    expect(settings.dataset.tooltip).toBe('Settings');
    await user.click(settings);
    await user.click(within(bar).getByRole('menuitem', { name: 'Go to settings' }));
    const heading = await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(document.activeElement).toBe(heading);
    await user.click(settings);
    await user.click(within(bar).getByRole('menuitem', { name: 'Go to settings' }));
    expect(document.activeElement).toBe(settings);
    const back = within(bar).getByRole<HTMLButtonElement>('button', { name: 'Back' });
    await waitFor(() => expect(back.disabled).toBe(false));
    await user.click(back);
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(document.activeElement).toBe(settings);
  } finally { host.dispose(); }
});
