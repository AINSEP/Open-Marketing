/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, render, screen, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { ActivitySections, MeasureSections, SettingsSections } from '../src/pages/sections/ui/SectionPages.js';
import { currentRoute } from '../src/shared/ui/route-location.js';

afterEach(() => { cleanup(); sessionStorage.clear(); window.history.replaceState(null, '', '/'); });
function activePanel({ name, content }: { name: string; content: string }) {
  const selected = screen.getByRole('tab', { name, selected: true });
  const panel = screen.getByRole('tabpanel', { name });
  expect(selected.getAttribute('aria-controls')).toBe(panel.id);
  expect(panel.getAttribute('aria-labelledby')).toBe(selected.id);
  expect(within(panel).getByRole('heading').textContent).toBe(content);
  return selected;
}

it('S1 moves by keyboard from tracking to its separate campaign panel and records the route', async () => {
  window.history.replaceState(null, '', '#measure?tab=tracking-setup');
  render(createElement(MeasureSections, { overview: createElement("h2", null, "Website results"), tracking: createElement("h2", null, "Install the tracking snippet"), results: createElement("h2", null, "Saved platform results") }));
  const tracking = activePanel({ name: 'Tracking setup', content: 'Install the tracking snippet' });
  expect(screen.queryByRole('tabpanel', { name: 'Campaign results' })).toBeNull();
  const user = userEvent.setup();
  tracking.focus();
  await user.keyboard('{ArrowLeft}');
  const results = activePanel({ name: 'Campaign results', content: 'Saved platform results' });
  expect(document.activeElement).toBe(results);
  expect(currentRoute()).toBe('#measure?tab=campaign-results');
  await user.keyboard('{Home}');
  activePanel({ name: 'Results', content: 'Website results' });
  expect(currentRoute()).toBe('#measure?tab=results');
  await user.keyboard('{End}');
  expect(activePanel({ name: 'Tracking setup', content: 'Install the tracking snippet' })).toBe(tracking);
  expect(currentRoute()).toBe('#measure?tab=tracking-setup');
});

it('S2 resolves the developer deep link and switches to the real allowance panel', async () => {
  window.history.replaceState(null, '', '#settings?tab=developer');
  const developer = createElement("h2", null, "Developer controls");
  const contributions = [{ id: 'allowance', label: 'Allowance', content: createElement("h2", null, "Daily generation limits") }];
  const view = render(createElement(SettingsSections, { contributions, developer }));
  activePanel({ name: 'Developer', content: 'Developer controls' });
  await userEvent.setup().click(screen.getByRole('tab', { name: 'Allowance' }));
  activePanel({ name: 'Allowance', content: 'Daily generation limits' });
  expect(currentRoute()).toBe('#settings?tab=allowance');
  expect(screen.queryByRole('tabpanel', { name: 'Developer' })).toBeNull();
  view.rerender(createElement(SettingsSections, { contributions: [], developer }));
  expect(screen.queryByRole('tab', { name: 'Allowance' })).toBeNull();
  activePanel({ name: 'Developer', content: 'Developer controls' });
});

it('S3 keeps the leads, alerts and activity panels associated with their own deep links', async () => {
  window.history.replaceState(null, '', '#activity?tab=alerts');
  render(createElement(ActivitySections, { leads: createElement("h2", null, "New enquiries"), alerts: createElement("h2", null, "Owner notices"), activity: createElement("h2", null, "Recent operation history") }));
  activePanel({ name: 'Alerts', content: 'Owner notices' });
  const user = userEvent.setup();
  await user.click(screen.getByRole('tab', { name: 'Activity' }));
  activePanel({ name: 'Activity', content: 'Recent operation history' });
  expect(currentRoute()).toBe('#activity?tab=activity');
  await user.click(screen.getByRole('tab', { name: 'Leads' }));
  activePanel({ name: 'Leads', content: 'New enquiries' });
  expect(currentRoute()).toBe('#activity?tab=leads');
});
