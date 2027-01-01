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
import { currentRoute } from '../src/shared/ui/route-location.js';

afterEach(cleanup);

const pages = [
  { target: '/vidcut', label: 'VidCut', group: 'CREATE', description: 'Turn raw video into a clean cut, without the pauses and mistakes.' },
] as const;

// `/connect` stays a navigation target but opens the Add-ons page that connects accounts (dead-ends.test.ts).
it('registers the planned pages as navigation targets', () => {
  expect(plannedNavigationTargetSchema.options).toEqual(['/connect', ...pages.map(page => page.target)]);
  for (const { target } of pages) expect(studioNavigationTargetSchema.parse(target)).toBe(target);
});

it('keeps each planned page in its group while marking it unfinished, so the sidebar leaves it out', () => {
  for (const { target, label, group, description } of pages) {
    expect(NAV_GROUPS.find(entry => entry.label === group)?.targets).toContain(target);
    expect(ROUTES[target]).toMatchObject({ label, description });
    expect(SOON_TARGETS.has(target)).toBe(true);
  }
});

it('opens every planned page with its sentence, a layout sketch and an inert Soon note', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    render(createElement(Shell, host.props));
    await screen.findByRole('link', { name: 'Dashboard' });
    for (const { target, label, description } of pages) {
      expect(screen.queryByRole('link', { name: label })).toBeNull();
      window.location.hash = '#' + target;
      expect(await screen.findByRole('heading', { level: 1, name: label })).toBeDefined();
      expect(currentRoute()).toBe('#' + target);
      const main = screen.getByRole('main', { name: 'Workspace canvas' });
      expect(within(main).getByText(description)).toBeDefined();
      expect((await within(main).findByRole('note')).textContent).toBe('Soon This page is not open yet.');
      expect(main.querySelector('[data-planned-sketch="' + target + '"]')).not.toBeNull();
      expect(main.querySelector('[data-planned-sketch] :is(button, a, input)')).toBeNull();
    }
  } finally { host.dispose(); }
});

it('opens Audience, Inbox, Reports and Automations as real pages', () => {
  for (const target of ['/audience', '/inbox', '/reports', '/automations'] as const) {
    expect(plannedNavigationTargetSchema.safeParse(target).success).toBe(false);
    expect(studioNavigationTargetSchema.parse(target)).toBe(target);
    expect(SOON_TARGETS.has(target)).toBe(false);
  }
});

it('opens the Inbox from the sidebar and drafts a read-only browser request for each tab', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    expect(NAV_GROUPS.find(entry => entry.label === 'AUDIENCE')?.targets).toContain('/inbox');
    expect(ROUTES['/inbox']).toMatchObject({ label: 'Inbox', description: 'Comments, messages and replies in one place.' });
    render(createElement(Shell, host.props));
    await user.click(await screen.findByRole('link', { name: 'Inbox' }));
    const canvas = screen.getByRole('main', { name: 'Workspace canvas' });
    expect(within(canvas).getByRole('heading', { level: 1, name: 'Inbox' })).toBeDefined();
    expect(await within(canvas).findByRole('tab', { name: 'Comments', selected: true })).toBeDefined();
    expect(within(canvas).queryByRole('note')).toBeNull();
    await user.click(within(canvas).getByRole('button', { name: 'Check my comments' }));
    expect(await screen.findByDisplayValue(/recent comments/)).toBeDefined();
    await user.click(within(canvas).getByRole('tab', { name: 'Messages' }));
    expect(currentRoute()).toBe('#/inbox?tab=messages');
    await user.click(within(canvas).getByRole('button', { name: 'Check my messages' }));
    expect(await screen.findByDisplayValue(/recent messages/)).toBeDefined();
  } finally { host.dispose(); }
});
