/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import { Shell } from '../src/app/shell/Shell.js';
import { AudiencePage } from '../src/pages/audience/index.js';
import { ReportsPage } from '../src/pages/reports/index.js';
import { createSampleStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import type { AssistantSettingsStatus } from '@open-marketing/contracts';
import { createProjectionRevisions } from '../src/shared/api/projections.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';
import { testStudio } from './support/studio.js';
import { adAddons } from './support/ad-addons.js';
import { currentRoute } from '../src/shared/ui/route-location.js';

// Keep the lazy settings module pending until the test has selected its tab.
const agentBehaviorImport = vi.hoisted(() => Promise.withResolvers<void>());
vi.mock(import('../src/app/shell/AgentBehaviorSettings.js'), async importOriginal => {
  await agentBehaviorImport.promise;
  return importOriginal();
});

afterEach(cleanup);

type Tool = NonNullable<StudioApiPort['tool']>;
function completed({ output }: { output: unknown }) { return { ok: true as const, value: { status: 'completed' as const, output: output as never } }; }
function setup({ outputs }: { outputs: Record<string, (input: Record<string, unknown>) => unknown> }) {
  const { runtime } = testRuntime();
  const toolOperations = createStudioToolOperations();
  const run = vi.spyOn(toolOperations, 'run');
  const tool: Tool = vi.fn(async ({ call }) => {
    const output = outputs[call.name];
    return output ? completed({ output: output(call.input as Record<string, unknown>) }) : { ok: false as const, error: { code: 'unavailable' as const, message: 'No fixture', retryable: false } };
  });
  return { runtime, tool, run, toolOperations, api: { ...createSampleStudioApi({ runtime }), tool, toolOperations } };
}

const report = { reportId: 'report-1', revision: 1, name: 'Spend by campaign', updatedAt: Date.UTC(2026, 11, 16),
  spec: { kind: 'bar', categoryKey: 'campaign', series: [{ key: 'spend', label: 'Spend (USD)' }], data: [{ campaign: 'Spring', spend: 12 }] },
  source: { kind: 'campaign_results', pluginId: 'example-ads', connectionId: 'c', accountId: 'a', lastDays: 7 } };

it('opens Audience and Reports as real pages from the sidebar', async () => {
  const host = testStudio({ hashRoutes: true });
  try {
    const user = userEvent.setup();
    render(createElement(Shell, host.props));
    for (const [label, hash] of [['Audience', '#/audience'], ['Reports', '#/reports']] as const) {
      await user.click(await screen.findByRole('link', { name: label }));
      expect(currentRoute()).toBe(hash);
      const main = screen.getByRole('main', { name: 'Workspace canvas' });
      expect(main.querySelector('[data-planned-sketch]')).toBeNull();
    }
  } finally { host.dispose(); }
});

it('offers Try again only when the report list could not be read', async () => {
  let reads = 0;
  const f = setup({ outputs: { om_reports_list: () => (reads += 1) > 1 ? { items: [report], cursor: null } : {} } });
  render(createElement(ReportsPage, { api: f.api, runtime: f.runtime }));
  fireEvent.click(await screen.findByRole('button', { name: 'Try again' }));
  expect(await screen.findByRole('heading', { name: 'Spend by campaign' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('lists pinned charts with Jini’s table fallback, refreshes from ad data, exports CSV, and deletes through the approval runner', async () => {
  const refreshed = { ...report, revision: 2, refreshedAt: Date.UTC(2026, 11, 16, 12), spec: { ...report.spec, data: [{ campaign: 'Fall', spend: 30 }] } };
  const f = setup({ outputs: { om_reports_list: () => ({ items: [report], cursor: null }), om_reports_refresh: () => refreshed,
    om_reports_export_csv: () => ({ reportId: 'report-1', filename: 'Spend-by-campaign.csv', csv: 'campaign,Spend (USD)\r\nSpring,12\r\n', rows: 1 }) } });
  f.run.mockResolvedValue({ ok: true, value: { reportId: 'report-1', deleted: true } });
  const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  try {
    render(createElement(ReportsPage, { api: f.api, runtime: f.runtime }));
    const card = (await screen.findByRole('heading', { name: 'Spend by campaign' })).closest('li')!;
    await waitFor(() => expect(within(card).getByRole('table')).toBeTruthy());
    expect(within(card).getByText('Spring')).toBeTruthy();
    fireEvent.click(within(card).getByRole('button', { name: 'Refresh' }));
    await within(card).findByText('Fall');
    expect(f.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_reports_refresh', input: { reportId: 'report-1', revision: 1 } }) }));
    fireEvent.click(within(card).getByRole('button', { name: 'Export CSV' }));
    await waitFor(() => expect(click).toHaveBeenCalledOnce());
    const link = click.mock.instances[0] as unknown as HTMLAnchorElement;
    expect(link.download).toBe('Spend-by-campaign.csv');
    expect(decodeURIComponent(link.href)).toContain('campaign,Spend (USD)');
    fireEvent.click(within(card).getByRole('button', { name: 'Delete report' }));
    await waitFor(() => expect(screen.queryByRole('heading', { name: 'Spend by campaign' })).toBeNull());
    expect(f.run).toHaveBeenCalledWith(expect.objectContaining({ name: 'om_reports_delete', input: { reportId: 'report-1', revision: 2 } }));
    expect(f.tool).not.toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_reports_delete' }) }));
  } finally { click.mockRestore(); f.toolOperations.dispose(); }
});

it('shows an empty Reports page with the way to pin a chart', async () => {
  const f = setup({ outputs: { om_reports_list: () => ({ items: [], cursor: null }) } });
  render(createElement(ReportsPage, { api: f.api, runtime: f.runtime }));
  expect(await screen.findByText('No saved reports yet. Ask the assistant to pin a chart from chat.')).toBeTruthy();
  f.toolOperations.dispose();
});

const lead = ({ id, name, extra = {} }: { id: string; name: string; extra?: Record<string, unknown> }) => ({ leadId: id, subjectId: 'subject-' + id, source: { kind: 'manual', ref: id }, stage: 'new', revision: 1, erased: false,
  attribution: { campaign: null }, manual: { name, source: 'Expo', consent: 'unknown' }, createdAt: Date.UTC(2026, 11, 1), ...extra });

it('lists leads and lead-less contacts in one table, searches, filters by segment, edits tags and sends a segment through the approval runner', async () => {
  const queries: unknown[] = [];
  const f = setup({ outputs: {
    om_leads_list: input => { queries.push(input.query); return { items: [lead({ id: 'a', name: 'Ada', extra: { tags: ['LA'] } }), lead({ id: 'b', name: 'Bo' })], cursor: null }; },
    om_contacts_list: () => ({ items: [{ subjectId: 'subject-a', createdAt: 1 }, { subjectId: 'lonely', createdAt: Date.UTC(2026, 10, 1) }], cursor: null }),
    om_audience_segments_list: () => ({ items: [{ segmentId: 'seg', revision: 1, name: 'LA', rules: { tags: ['LA'] } }], cursor: null }),
    om_audience_segment_members: () => ({ items: [{ leadId: 'a' }], truncated: false }),
    om_leads_tag_add: input => ({ changeId: String(input.changeId), tag: String(input.tag), changed: 1 }),
    om_leads_tag_remove: input => ({ changeId: String(input.changeId), tag: String(input.tag), changed: 1 }),
  } });
  f.run.mockResolvedValue({ ok: true, value: { accepted: 1, unknown: 0, not_permitted: 2, no_email: 0, failed: 0 } });
  try {
    const addons = adAddons({ addons: f.api.addons!, connections: [{ pluginId: 'example-ads', name: 'Example Ads', connectionId: 'conn' }] });
    render(createElement(AudiencePage, { api: { ...f.api, addons }, runtime: f.runtime }));
    const people = await screen.findByRole('region', { name: 'People' });
    await within(people).findByRole('button', { name: 'Ada' });
    expect(within(people).getByText('LA').classList.contains('audience-tag')).toBe(true);
    fireEvent.click(within(people).getByRole('row', { name: /No name yet/ }));
    expect(within(await screen.findByRole('complementary', { name: 'Details' })).getByRole('heading', { name: 'No name yet' })).toBeTruthy();
    expect(within(people).getAllByRole('row')).toHaveLength(4);
    fireEvent.change(screen.getByLabelText('Search by name or source'), { target: { value: 'ada' } });
    fireEvent.click(screen.getByRole('button', { name: 'Search' }));
    await waitFor(() => expect(queries).toContainEqual({ page: { limit: 100 }, query: 'ada' }));
    await waitFor(() => expect(within(people).queryByText('No name yet')).toBeNull());
    fireEvent.change(screen.getByLabelText('Saved list'), { target: { value: 'seg' } });
    await waitFor(() => expect(within(people).queryByRole('button', { name: 'Bo' })).toBeNull());
    fireEvent.click(within(people).getByRole('row', { name: /Ada/ }));
    const detail = await screen.findByRole('complementary', { name: 'Details' });
    fireEvent.change(within(detail).getByLabelText('New tag'), { target: { value: 'VIP' } });
    fireEvent.click(within(detail).getByRole('button', { name: 'Add tag' }));
    await waitFor(() => expect(f.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_leads_tag_add', input: expect.objectContaining({ leadIds: ['a'], tag: 'VIP' }) }) })));
    fireEvent.click(await within(detail).findByRole('button', { name: 'Remove tag LA' }));
    await waitFor(() => expect(f.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_leads_tag_remove', input: expect.objectContaining({ leadIds: ['a'], tag: 'LA' }) }) })));
    const send = screen.getByRole('form', { name: 'Send this list to an ad platform' });
    await waitFor(() => expect(within(send).getByRole('combobox', { name: 'Connection' }).textContent).toContain('Example Ads'));
    for (const [label, value] of [['Ad account number', 'acct'], ['Audience number', 'aud']])
      fireEvent.change(within(send).getByLabelText(label!), { target: { value } });
    await waitFor(() => expect((within(send).getByRole('button', { name: 'Send to audience' }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(within(send).getByRole('button', { name: 'Send to audience' }));
    expect(await screen.findByText('Sent to the ad platform: 1 accepted, 2 skipped.')).toBeTruthy();
    expect(f.run).toHaveBeenCalledWith(expect.objectContaining({ name: 'om_audience_segment_send',
      input: { segmentId: 'seg', pluginId: 'example-ads', connectionId: 'conn', accountId: 'acct', audienceId: 'aud' } }));
    expect(f.tool).not.toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_audience_segment_send' }) }));
  } finally { f.toolOperations.dispose(); }
});

it('toggles the Audience email column from Agent behavior and refreshes after a settings change', async () => {
  const host = testStudio({ hashRoutes: true });
  const api = host.props.api;
  const projections = createProjectionRevisions();
  const address = 'fixture@example.test';
  let status: AssistantSettingsStatus = { settings: { mode: 'sandbox', model: 'sandbox', connectionId: null }, ready: true, status: 'sandbox' };
  const f = setup({ outputs: {
    om_leads_list: () => ({ items: [lead({ id: 'a', name: 'Fixture' })], cursor: null }),
    om_contacts_list: () => ({ items: [], cursor: null }),
    om_audience_segments_list: () => ({ items: [], cursor: null }),
  } });
  api.tool = f.tool;
  api.settings = async () => ({ ok: true, value: status });
  api.setSettings = vi.fn<NonNullable<StudioApiPort['setSettings']>>(async ({ settings }) => {
    status = { ...status, settings };
    return { ok: true, value: status };
  });
  api.audienceEmails = vi.fn<NonNullable<StudioApiPort['audienceEmails']>>(async () => ({ ok: true, value: status.settings.chatBehavior?.showContactEmails
    ? { enabled: true, items: [{ subjectId: 'subject-a', email: address }] } : { enabled: false } }));
  try {
    const user = userEvent.setup();
    window.location.hash = '#/audience';
    render(createElement(Shell, { ...host.props, api: { ...api, projections } }));
    await screen.findByRole('row', { name: /Fixture/ });
    await waitFor(() => expect(api.audienceEmails).toHaveBeenCalledOnce());
    expect(screen.queryByRole('columnheader', { name: 'Email' })).toBeNull();
    expect(screen.queryByText(address)).toBeNull();

    await act(async () => { window.location.hash = '#settings'; });
    await user.click(await screen.findByRole('tab', { name: 'Agent behavior' }));
    expect(screen.queryByRole('switch', { name: 'Show contact email addresses' })).toBeNull();
    agentBehaviorImport.resolve();
    // Releasing the gate only starts the real import, which can outlast a query's one-second wait on a busy machine.
    await act(() => import('../src/app/shell/AgentBehaviorSettings.js'));
    const toggle = await screen.findByRole<HTMLInputElement>('switch', { name: 'Show contact email addresses' });
    await waitFor(() => expect(toggle.disabled).toBe(false));
    expect(toggle.checked).toBe(false);
    await user.click(toggle);
    await waitFor(() => expect(api.setSettings).toHaveBeenCalledWith(expect.objectContaining({
      behaviorOnly: true, settings: expect.objectContaining({ chatBehavior: { showContactEmails: true } }),
    })));

    await user.click(screen.getByRole('link', { name: 'Audience' }));
    expect(await screen.findByRole('cell', { name: address })).toBeTruthy();
    expect(screen.getByRole('columnheader', { name: 'Email' })).toBeTruthy();

    status = { ...status, settings: { ...status.settings, chatBehavior: { showContactEmails: false } } };
    act(() => projections['assistant-settings'].invalidate());
    await waitFor(() => expect(screen.queryByRole('columnheader', { name: 'Email' })).toBeNull());
    expect(screen.queryByText(address)).toBeNull();
  } finally { host.dispose(); f.toolOperations.dispose(); }
});

it('saves a segment from the filled-in filters and chooses it', async () => {
  const f = setup({ outputs: {
    om_leads_list: () => ({ items: [], cursor: null }),
    om_contacts_list: () => ({ items: [], cursor: null }),
    om_audience_segments_list: () => ({ items: [], cursor: null }),
    om_audience_segment_members: () => ({ items: [], truncated: false }),
    om_audience_segment_save: input => ({ segmentId: 'new-seg', revision: 1, name: String(input.name), rules: input.rules }),
  } });
  try {
    render(createElement(AudiencePage, { api: f.api, runtime: f.runtime }));
    const form = await screen.findByRole('form', { name: 'Save this list' });
    fireEvent.change(within(form).getByLabelText('List name'), { target: { value: 'Recent wins' } });
    fireEvent.change(within(form).getByLabelText('Stage'), { target: { value: 'won' } });
    fireEvent.change(within(form).getByLabelText('Added within days'), { target: { value: '30' } });
    const button = within(form).getByRole('button', { name: 'Save this list' }) as HTMLButtonElement;
    await waitFor(() => expect(button.disabled).toBe(false));
    fireEvent.click(button);
    await waitFor(() => expect(f.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_audience_segment_save',
      input: { name: 'Recent wins', rules: { stage: 'won', createdWithinDays: 30 } } }) })));
    await waitFor(() => expect(f.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_audience_segment_members',
      input: { segmentId: 'new-seg', limit: 500 } }) })));
  } finally { f.toolOperations.dispose(); }
});

it('reports an unavailable audience instead of an empty one', async () => {
  const f = setup({ outputs: {} });
  render(createElement(AudiencePage, { api: f.api, runtime: f.runtime }));
  expect(await screen.findByText('Audience unavailable.')).toBeTruthy();
  expect(screen.queryByText('No people match.')).toBeNull();
  f.toolOperations.dispose();
});

it('shows only the Audience loading state on first paint', async () => {
  const f = setup({ outputs: {} });
  try {
    render(createElement(AudiencePage, { api: f.api, runtime: f.runtime }));
    expect(screen.getByRole('status').textContent).toContain('Loading audience');
    expect(screen.queryByRole('table')).toBeNull();
    await screen.findByRole('alert');
  } finally { f.toolOperations.dispose(); }
});

it('scrolls the selected lead heading into view and focuses it', async () => {
  const f = setup({ outputs: {
    om_leads_list: () => ({ items: [lead({ id: 'a', name: 'Ada' })], cursor: null }),
    om_contacts_list: () => ({ items: [], cursor: null }),
    om_audience_segments_list: () => ({ items: [], cursor: null }),
  } });
  const scroll = vi.fn();
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView');
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  try {
    render(createElement(AudiencePage, { api: f.api, runtime: f.runtime }));
    await userEvent.click(await screen.findByRole('button', { name: 'Ada' }));
    const heading = within(screen.getByRole('complementary', { name: 'Details' })).getByRole('heading', { name: 'Ada' });
    expect(document.activeElement).toBe(heading);
    expect(scroll.mock.instances).toContain(heading);
    expect(scroll).toHaveBeenCalledWith({ block: 'start' });
    await userEvent.click(screen.getByRole('button', { name: 'Ada' }));
    expect(document.activeElement).toBe(heading);
    expect(scroll).toHaveBeenCalledTimes(2);
  } finally {
    if (original) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', original);
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView');
    f.toolOperations.dispose();
  }
});
