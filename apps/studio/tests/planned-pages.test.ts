/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { plannedNavigationTargetSchema, studioNavigationTargetSchema } from '@open-marketing/contracts';
import { afterEach, expect, it } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { NAV_GROUPS, ROUTES, SOON_TARGETS } from '../src/shared/navigation/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testStudio } from './support/studio.js';

afterEach(cleanup);

const pages = [
  { target: '/connect', label: 'Connections', group: 'SYSTEM', description: 'Link your ad accounts, social accounts, email and store.' },
  { target: '/calendar', label: 'Calendar', group: 'WORKSPACE', description: 'See which posts and launches go out when, across channels.' },
  { target: '/audience', label: 'Audience', group: 'WORKSPACE', description: 'Your contacts, leads and customers.' },
  { target: '/inbox', label: 'Inbox', group: 'WORKSPACE', description: 'Comments, messages and replies in one place.' },
  { target: '/automations', label: 'Automations', group: 'WORKSPACE', description: 'Saved routines, like a report of last week’s numbers sent to you every Monday.' },
  { target: '/reports', label: 'Reports', group: 'WORKSPACE', description: 'Shareable summaries built from Measure.' },
] as const;

it('registers the six planned pages as navigation targets', () => {
  expect(plannedNavigationTargetSchema.options).toEqual(pages.map(page => page.target));
  for (const { target } of pages) expect(studioNavigationTargetSchema.parse(target)).toBe(target);
});

it('lists each planned page in the sidebar with its own icon and a Soon mark', () => {
  for (const { target, label, group, description } of pages) {
    expect(NAV_GROUPS.find(entry => entry.label === group)?.targets).toContain(target);
    expect(ROUTES[target]).toMatchObject({ label, description });
    expect(SOON_TARGETS.has(target)).toBe(true);
  }
});

it('opens every planned page with its sentence, a layout sketch and an inert Soon note', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    for (const { target, label, description } of pages) {
      await user.click(await screen.findByRole('link', { name: label + ' (Soon)' }));
      expect(await screen.findByRole('heading', { level: 1, name: label })).toBeDefined();
      expect(window.location.hash).toBe('#' + target);
      const main = screen.getByRole('main', { name: 'Workspace canvas' });
      expect(within(main).getByText(description)).toBeDefined();
      expect(within(main).getByRole('note').textContent).toBe('Soon This page is not open yet.');
      expect(main.querySelector('[data-planned-sketch="' + target + '"]')).not.toBeNull();
      expect(main.querySelector('[data-planned-sketch] :is(button, a, input)')).toBeNull();
    }
  } finally { host.dispose(); }
});
