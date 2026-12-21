/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

const composer = 'Ask the assistant to do something…';

it('steps back and forward through visited pages without losing the chat draft', async () => {
  const host = testStudio({ pathRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const back = screen.getByRole('button', { name: 'Back' });
    const forward = screen.getByRole('button', { name: 'Forward' });
    expect(back).toHaveProperty('disabled', true);
    expect(forward).toHaveProperty('disabled', true);
    await user.click(screen.getByRole('button', { name: 'Open assistant' }));
    fireEvent.change(screen.getByPlaceholderText(composer), { target: { value: 'Keep this draft' } });
    const start = (window.location.pathname + window.location.search);
    await user.click(screen.getByRole('link', { name: 'Activity' }));
    const activity = (window.location.pathname + window.location.search);
    expect(activity).not.toBe(start);
    expect(back).toHaveProperty('disabled', false);
    expect(forward).toHaveProperty('disabled', true);
    await user.click(back);
    await waitFor(() => {
      expect(window.location.pathname + window.location.search).toBe(start);
      expect(back).toHaveProperty('disabled', true);
    });
    expect(forward).toHaveProperty('disabled', false);
    await user.click(forward);
    await waitFor(() => expect((window.location.pathname + window.location.search)).toBe(activity));
    expect((screen.getByPlaceholderText(composer) as HTMLTextAreaElement).value).toBe('Keep this draft');
  } finally { host.dispose(); }
});

it('answers Cmd+[ and Cmd+] like the buttons', async () => {
  const host = testStudio({ pathRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const start = (window.location.pathname + window.location.search);
    await user.click(screen.getByRole('link', { name: 'Activity' }));
    const activity = (window.location.pathname + window.location.search);
    fireEvent.keyDown(document, { key: '[', metaKey: true });
    await waitFor(() => expect((window.location.pathname + window.location.search)).toBe(start));
    fireEvent.keyDown(document, { key: ']', metaKey: true });
    await waitFor(() => expect((window.location.pathname + window.location.search)).toBe(activity));
  } finally { host.dispose(); }
});

it('keeps a new visit to Dashboard in history after Activity', async () => {
  const host = testStudio({ pathRoutes: true });
  try {
    render(createElement(Shell, host.props));
    const back = screen.getByRole('button', { name: 'Back' });
    const forward = screen.getByRole('button', { name: 'Forward' });
    fireEvent.click(screen.getByRole('link', { name: 'Activity' }));
    fireEvent.click(screen.getByRole('link', { name: 'Dashboard', exact: true }));
    expect(back).toHaveProperty('disabled', false);
    expect(forward).toHaveProperty('disabled', true);
    fireEvent.click(back);
    await waitFor(() => expect(window.location.pathname).toBe('/activity'));
  } finally { host.dispose(); }
}, 15_000);
