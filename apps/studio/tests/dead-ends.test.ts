/** @vitest-environment jsdom */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createElement } from 'react';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import type { StudioNavigationTarget } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { ROUTES, SOON_TARGETS } from '../src/shared/navigation/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';
import { currentRoute } from '../src/shared/ui/route-location.js';

afterEach(() => { cleanup(); window.location.hash = ''; });

/** Legacy dead ends now open the Add-ons page that owns the real controls.
 * The campaign allowance note is removed by the Campaigns batch (CampaignSafetyCanvas); until that
 * merges, the two stale-copy checks below name only that file and the campaigns route. */
const addonDestinations: Readonly<Record<string, StudioNavigationTarget>> = {
  '/addons/integrations': '/addons/agent-plugins',
  plugins: '/addons/plugins',
};
const staleCopy = /await(?:s)? server integration/i;

it('opens the connector catalog from both routes and links to ad and social accounts', async () => {
  expect(SOON_TARGETS.has('/connect')).toBe(false);
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, { ...host.props, doc: document }));
    await user.click(await screen.findByRole('link', { name: 'Connectors' }));
    await screen.findByRole('button', { name: 'Add connector' });
    // The click rewrites the path (/connect), not the fragment.
    expect(currentRoute()).toBe('#/connect');
    window.location.hash = 'connections';
    await waitFor(() => expect(document.querySelector('main')?.getAttribute('data-agent-page')).toBe('connections'));
    expect(screen.getByRole('button', { name: 'Add connector' })).toBeDefined();
    await user.click(screen.getByRole('link', { name: 'Connect an ad or social account' }));
    await screen.findByRole('heading', { name: 'Agent Plugins', level: 1 });
    expect(screen.getByRole('main', { name: 'Workspace canvas' }).querySelector('[data-planned-sketch]')).toBeNull();
  } finally { host.dispose(); }
});

it('renders no stale server-integration copy on any Studio route', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    render(createElement(Shell, { ...host.props, doc: document }));
    const stale: string[] = [];
    for (const route of Object.keys(ROUTES) as StudioNavigationTarget[]) {
      window.location.hash = route;
      await waitFor(() => expect(document.querySelector('main')?.getAttribute('data-agent-page')).toBe(addonDestinations[route] ?? route));
      // Read the page itself, not the placeholder shown while it loads.
      await waitFor(() => expect(screen.queryByText('Opening your workspace…')).toBeNull());
      if (staleCopy.test(document.querySelector('main')?.textContent ?? '')) stale.push(route);
    }
    expect(stale).toEqual([]);
  } finally { host.dispose(); }
}, 30000);

it('keeps no server-integration placeholder copy in Studio sources', () => {
  const root = resolve(dirname(fileURLToPath(import.meta.url)), '../src');
  const files = readdirSync(root, { recursive: true, encoding: 'utf8' }).filter(file => /\.tsx?$/.test(file) && !file.endsWith('-i18n.ts'));
  expect(files.filter(file => staleCopy.test(readFileSync(resolve(root, file), 'utf8')))).toEqual([]);
});

it('does not mark the working Campaigns page as Soon', () => {
  expect(SOON_TARGETS.has('campaigns')).toBe(false);
});
