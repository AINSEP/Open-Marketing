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

afterEach(() => { cleanup(); window.history.replaceState(null, '', '/'); });

/** Legacy dead ends now open the Add-ons page that owns the real controls.
 * The campaign allowance note is removed by the Campaigns batch (CampaignSafetyCanvas); until that
 * merges, the two stale-copy checks below name only that file and the campaigns route. */
const addonDestinations: Readonly<Record<string, StudioNavigationTarget>> = {
  connections: '/addons/agent-plugins',
  '/connect': '/addons/agent-plugins',
  '/addons/integrations': '/addons/agent-plugins',
  plugins: '/addons/plugins',
};
const staleCopy = /await(?:s)? server integration/i;

it('opens Connections as a real Add-ons page, not a Soon placeholder', async () => {
  expect(SOON_TARGETS.has('/connect')).toBe(false);
  const host = testStudio({ pathRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, { ...host.props, doc: document }));
    await user.click(await screen.findByRole('link', { name: 'Connections' }));
    await waitFor(() => expect(window.location.pathname).toBe('/addons/agent-plugins'));
    expect(screen.getByRole('main', { name: 'Workspace canvas' }).querySelector('[data-planned-sketch]')).toBeNull();
  } finally { host.dispose(); }
});

it('renders no stale server-integration copy on any Studio route', async () => {
  const host = testStudio({ pathRoutes: true });
  try {
    render(createElement(Shell, { ...host.props, doc: document }));
    const stale: string[] = [];
    for (const route of Object.keys(ROUTES) as StudioNavigationTarget[]) {
      window.history.pushState(null, '', route.startsWith('/') ? route : '/' + route); window.dispatchEvent(new PopStateEvent('popstate'));
      await waitFor(() => expect(document.querySelector('main')?.getAttribute('data-agent-page')).toBe(addonDestinations[route] ?? route));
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
