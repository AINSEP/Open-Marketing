/** @vitest-environment jsdom */
import { cleanup, screen } from '@testing-library/react';
import { createElement } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

vi.mock('../src/app/shell/AppearancePicker.js', () => ({ AppearancePicker() { throw new TypeError('no theme for person@example.test'); } }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); });

it('records a page that crashes, with its screen, name and masked message, and keeps the rest of the app', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const host = testStudio();
  const track = vi.fn();
  try {
    host.props.navigation.select({ target: 'appearance' });
    render(createElement(Shell, { ...host.props, runtime: { ...host.props.runtime, track } }));
    await screen.findByText('Studio could not display this screen. Reload to reopen the workspace.');
    expect(screen.getByRole('navigation', { name: 'Features' })).toBeDefined();
    const crashes = track.mock.calls.filter(([event]) => event.name === 'studio.render_crash');
    expect(crashes).toEqual([[{ name: 'studio.render_crash' }, { properties: expect.objectContaining({ screen: 'appearance',
      errorCode: 'render_crash', errorName: 'TypeError', errorMessage: 'no theme for [REDACTED:email]' }) }]]);
  } finally { host.dispose(); }
});
