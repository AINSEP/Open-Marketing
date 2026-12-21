/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

it('holds history, status, assistant and settings in one top bar and drops the floating button', async () => {
  const host = testStudio({ pathRoutes: true });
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
    expect(within(bar).getByRole('button', { name: 'Close assistant' }).getAttribute('aria-expanded')).toBe('true');
    const gear = within(bar).getByRole('button', { name: 'Workspace menu' });
    expect(gear.getAttribute('aria-expanded')).toBe('false');
    await user.click(gear);
    expect(within(bar).getByRole('menuitem', { name: 'Open settings' }).getAttribute('href')).toBe('/settings');
    expect(screen.queryByRole('navigation', { name: 'Features' })?.querySelector('.memory-chip')).toBeNull();
    expect(await within(bar).findByRole('status')).toBeDefined();
    expect(bar.closest('.workspace-main')).not.toBeNull();
  } finally { host.dispose(); }
});

it('opens Settings directly from its labelled shortcut and restores focus on exit', async () => {
  const host = testStudio({ pathRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const bar = screen.getByRole('group', { name: 'Top bar' });
    const settings = within(bar).getByRole('button', { name: 'Settings' });
    expect(settings.dataset.tooltip).toBe('Settings');
    await user.click(settings);
    const heading = await screen.findByRole('heading', { level: 1, name: 'Settings' });
    expect(document.activeElement).toBe(heading);
    const back = within(bar).getByRole<HTMLButtonElement>('button', { name: 'Back' });
    await waitFor(() => expect(back.disabled).toBe(false));
    await user.click(back);
    await screen.findByRole('heading', { level: 1, name: 'Dashboard' });
    expect(document.activeElement).toBe(settings);
  } finally { host.dispose(); }
});
