/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { cleanup, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

it('marks only the Generations tab of Creative as Soon', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    await user.click(await screen.findByRole('link', { name: 'Creative' }));
    const canvas = screen.getByRole('main', { name: 'Workspace canvas' });
    const tabs = await within(canvas).findAllByRole('tab');
    expect(tabs.map(tab => [tab.querySelector('.om-tab-label')?.textContent, tab.querySelector('.om-tab-soon')?.textContent ?? null]))
      .toEqual([['Brand profile', null], ['Generations', 'Soon'], ['Saved text', null]]);
  } finally { host.dispose(); }
});

it('marks the Create an image card on the Dashboard as Soon and keeps its link', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    render(createElement(Shell, host.props));
    const tiles = await screen.findByRole('region', { name: 'What do you want to do?' });
    const tile = within(tiles).getByRole('link', { name: /^Create an image/ });
    expect(tile.querySelector('.om-tab-soon')?.textContent).toBe('Soon');
    expect(tile.getAttribute('href')).toBe('#creative?tab=generations&new=image');
    expect(tiles.querySelectorAll('.om-tab-soon')).toHaveLength(1);
  } finally { host.dispose(); }
});

it('says Soon in the name and tooltip of a collapsed sidebar icon, and only there', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    const nav = await screen.findByRole('navigation', { name: 'Features' });
    await user.click(within(nav).getByRole('button', { name: 'Collapse sidebar' }));
    const soon = within(nav).getByRole('link', { name: 'VidCut (Soon)' });
    expect(soon.getAttribute('data-tooltip')).toBe('VidCut (Soon)');
    expect(within(nav).getByRole('link', { name: 'Audience' }).getAttribute('data-tooltip')).toBe('Audience');
    await user.click(within(nav).getByRole('button', { name: 'Expand sidebar' }));
    expect(within(nav).getByRole('link', { name: 'VidCut' }).getAttribute('data-tooltip')).toBeNull();
  } finally { host.dispose(); }
});

// jsdom applies no layout, so the sheet itself is read: the collapsed rail must keep the mark on screen.
it('keeps a visible Soon mark on the collapsed rail', () => {
  const css = readFileSync(join(import.meta.dirname, '../src/styles.css'), 'utf8');
  const hidden = css.split('\n').filter(line => line.includes('[data-rail=true]') && line.includes('display:none'));
  expect(hidden.join('\n')).not.toContain('.nav-soon');
  expect(css).toMatch(/\[data-rail=true\] \.nav-soon \{[^}]*width:/);
});
