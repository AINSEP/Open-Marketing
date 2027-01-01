/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';
import { currentRoute } from '../src/shared/ui/route-location.js';

afterEach(cleanup);

const composer = 'Ask the assistant to do something…';

it('steps back and forward through visited pages without losing the chat draft', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const back = screen.getByRole('button', { name: 'Back' });
    const forward = screen.getByRole('button', { name: 'Forward' });
    expect(back).toHaveProperty('disabled', true);
    expect(forward).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: 'Open assistant' }));
    fireEvent.change(screen.getByPlaceholderText(composer), { target: { value: 'Keep this draft' } });
    const start = currentRoute();
    await user.click(screen.getByRole('link', { name: 'Activity' }));
    // The page loads on demand and records its first tab once it arrives.
    await waitFor(() => expect(currentRoute()).toBe('#activity?tab=leads'));
    const activity = currentRoute();
    expect(activity).not.toBe(start);
    expect(back).toHaveProperty('disabled', false);
    expect(forward).toHaveProperty('disabled', true);
    await user.click(back);
    await waitFor(() => expect(currentRoute()).toBe(start));
    expect(back).toHaveProperty('disabled', true);
    expect(forward).toHaveProperty('disabled', false);
    await user.click(forward);
    await waitFor(() => expect(currentRoute()).toBe(activity));
    expect((screen.getByPlaceholderText(composer) as HTMLTextAreaElement).value).toBe('Keep this draft');
  } finally { host.dispose(); }
});

it('answers Cmd+[ and Cmd+] like the buttons', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const start = currentRoute();
    await user.click(screen.getByRole('link', { name: 'Activity' }));
    // The page loads on demand and records its first tab once it arrives.
    await waitFor(() => expect(currentRoute()).toBe('#activity?tab=leads'));
    const activity = currentRoute();
    fireEvent.keyDown(document, { key: '[', metaKey: true });
    await waitFor(() => expect(currentRoute()).toBe(start));
    fireEvent.keyDown(document, { key: ']', metaKey: true });
    await waitFor(() => expect(currentRoute()).toBe(activity));
  } finally { host.dispose(); }
});

it('distinguishes a repeated sidebar visit from traversing history', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const back = screen.getByRole('button', { name: 'Back' });
    const forward = screen.getByRole('button', { name: 'Forward' });
    for (const name of ['Playground', 'Campaigns', 'Playground']) {
      await user.click(screen.getByRole('link', { name }));
      await waitFor(() => expect(currentRoute()).toBe('#' + name.toLowerCase()));
    }
    expect(forward).toHaveProperty('disabled', true);
    await user.click(back);
    await waitFor(() => expect(currentRoute()).toBe('#campaigns'));
    expect(forward).toHaveProperty('disabled', false);
    await user.click(forward);
    await waitFor(() => expect(currentRoute()).toBe('#playground'));
    expect(forward).toHaveProperty('disabled', true);
  } finally { host.dispose(); }
});
