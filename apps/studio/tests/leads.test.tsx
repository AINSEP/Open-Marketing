/** @vitest-environment jsdom */
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { LeadsPage } from '../src/pages/leads/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import type { LeadDisplay } from '../src/shared/api/validation.js';
import { fixture, unattributed } from './support/leads.js';
import { completedTool } from './support/addon-calls.js';
import { screenDriver } from './support/page-driver.js';

afterEach(cleanup);

function expectQualified(required: { select: HTMLSelectElement }): void {
  expect(required.select.value).toBe('qualified');
}

const malformedTool: NonNullable<StudioApiPort['tool']> = async () => ({ ok: true, value: { status: 'completed', output: { items: [{}], cursor: null } } });

it('labels form submissions without exposing references, plus attribution and all five stages', async () => {
  const f = fixture();
  const { container } = render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  expect(await screen.findByText('Form submission')).toBeTruthy();
  expect(screen.queryByText('Unattributed')).toBeNull();
  expect(screen.getByText('Campaign-attributed')).toBeTruthy();
  expect(container.textContent).not.toContain('submission-1');
  expect(container.textContent).not.toContain('paid-campaign');
  const rows = within(screen.getByRole('list', { name: 'Leads' }));
  expect(rows.getAllByRole('combobox')).toHaveLength(2);
  expect(rows.getAllByRole('option')).toHaveLength(10);
  const page = screenDriver({ root: container, runtime: f.host.runtime });
  await page.driver.scrollTo({ handle: 'lead-row-lead-2' }); expect(page.scroll).toHaveBeenCalledWith(expect.objectContaining({ element: screen.getAllByRole('listitem')[1] }));
  await expect(page.driver.selectOption({ handle: 'lead-stage-lead-2', option: 'Won' })).rejects.toThrow('Use the tool catalog for this business action'); expect(f.setLeadStage).not.toHaveBeenCalled();
  expect(f.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_leads_list', input: { query: { page: { limit: 50 } } } }) }));
});

// Regression (OM-3): a CSV import stores the same value as the manual source and as a tag, so the row showed it twice.
it('shows an imported value once when the lead source is also its tag', async () => {
  const imported: LeadDisplay & { tags: string[] } = { ...unattributed, leadId: 'lead-import', source: { kind: 'manual', ref: 'import-1' },
    manual: { name: 'Sunrise contact', source: 'Sunrise Expo', consent: 'unknown' }, tags: ['Sunrise Expo'] };
  const f = fixture({ items: [imported] });
  const { container } = render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  await screen.findByRole('link', { name: 'Sunrise Expo' });
  const row = container.querySelector('[data-agent-selection-id="lead-import"]') as HTMLElement;
  expect(row.textContent?.match(/Sunrise Expo/g)).toHaveLength(1);
});

it('keeps a source chip that is not also a tag', async () => {
  const imported: LeadDisplay = { ...unattributed, leadId: 'lead-import', source: { kind: 'manual', ref: 'import-1' },
    manual: { name: 'Sunrise contact', source: 'Web form', consent: 'unknown' } };
  const f = fixture({ items: [imported] });
  const { container } = render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  await screen.findByLabelText('Stage for Sunrise contact');
  expect(within(container.querySelector('[data-agent-selection-id="lead-import"]') as HTMLElement).getByText('Web form')).toBeTruthy();
});

it('changes a stage through the owner API with the displayed expected revision', async () => {
  const f = fixture();
  render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  const select = await screen.findByLabelText('Stage for Form submission') as HTMLSelectElement;
  expect(select.labels?.[0]?.getAttribute('data-jini-part')).toBe('kit.field-label');
  fireEvent.change(select, { target: { value: 'qualified' } });
  await waitFor(expectQualified.bind(null, { select }));
  expect(f.setLeadStage).toHaveBeenCalledOnce();
  expect(f.setLeadStage).toHaveBeenCalledWith(expect.objectContaining({ request: { leadId: 'lead-1', to: 'qualified', expectedRevision: 1, changeId: expect.any(String) } }));
});

it('refetches on a conflict and keeps the authoritative stage', async () => {
  const f = fixture({ conflict: true });
  render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  fireEvent.change(await screen.findByLabelText('Stage for Form submission'), { target: { value: 'qualified' } });
  await screen.findByText('Changed (conflict) The inbox has been refreshed.');
  expect(f.tool).toHaveBeenCalledTimes(2);
  expect((screen.getByLabelText('Stage for Form submission') as HTMLSelectElement).value).toBe('won');
  expect(f.setLeadStage).toHaveBeenCalledOnce();
});

it('shows an empty inbox, names each stage control, and rejects malformed tool output', async () => {
  const f = fixture({ items: [] });
  const mounted = render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  await screen.findByText('No leads yet.');
  mounted.unmount();
  const listed = fixture({ items: [{ ...unattributed, leadId: 'Lead:1' }] });
  const row = render(<LeadsPage api={listed.api} runtime={listed.host.runtime} />);
  const stage = await screen.findByLabelText<HTMLSelectElement>('Stage for Form submission');
  expect(stage.disabled).toBe(false);
  expect(stage.classList.contains('jini-input')).toBe(true);
  expect(stage.getAttribute('data-agent-element')).toBe('lead-stage-Lead:1');
  row.unmount();
  render(<LeadsPage api={{ ...f.api, tool: malformedTool }} runtime={f.host.runtime} />);
  await screen.findByText('Lead inbox unavailable.');
});

it('reads the inbox again on Try again, with the filter unchanged', async () => {
  const f = fixture({ items: [] });
  vi.mocked(f.tool).mockResolvedValueOnce({ ok: false, error: { code: 'unavailable', message: 'Fixture', retryable: true } });
  render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  await screen.findByText('Fixture (unavailable)');
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await screen.findByText('No leads yet.');
  expect(f.tool).toHaveBeenCalledTimes(2);
  expect(vi.mocked(f.tool).mock.calls[1]![0].call.input).toEqual(vi.mocked(f.tool).mock.calls[0]![0].call.input);
  expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
});

it('sends a wire-safe email-only lead and refreshes the list', async () => {
  const f = fixture({ items: [] });
  const items: LeadDisplay[] = [];
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async ({ call }) => {
    if (call.name === 'om_leads_add') {
      items.push({ ...unattributed, source: { kind: 'manual', ref: 'referral' },
        manual: { name: 'Taylor Moss', source: 'Manual referral', consent: 'unknown' } });
      return completedTool({ output: { leadId: unattributed.leadId } });
    }
    return { ok: true, value: { status: 'completed', output: { items: [...items], cursor: null } } };
  });
  render(<LeadsPage api={{ ...f.api, tool }} runtime={f.host.runtime} />);
  await screen.findByText('No leads yet.');
  fireEvent.change(screen.getByLabelText('Lead name'), { target: { value: 'Taylor Moss' } });
  fireEvent.change(screen.getByLabelText('Lead email'), { target: { value: 'taylor@example.test' } });
  fireEvent.change(screen.getByLabelText('Lead source'), { target: { value: 'Manual referral' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add lead' }));
  const rows = within(await screen.findByRole('list', { name: 'Leads' }));
  await rows.findByText('Taylor Moss');
  expect(rows.getByRole('listitem').textContent).toContain('Manual referral');
  expect(tool.mock.calls.map(([{ call }]) => call.name)).toEqual(['om_leads_list', 'om_leads_add', 'om_leads_list']);
  for (const label of ['Lead name', 'Lead email', 'Lead source']) {
    expect((screen.getByLabelText(label) as HTMLInputElement).value).toBe('');
  }
  const call = tool.mock.calls[1][0].call;
  expect(call.name).toBe('om_leads_add');
  expect(call.input).toStrictEqual({ name: 'Taylor Moss', email: 'taylor@example.test', source: 'Manual referral', consent: 'unknown' });
});

it('asks the enquiry time only for a call or booking and sends it with its zone', async () => {
  const f = fixture({ items: [] });
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>().mockResolvedValue({
    ok: true, value: { status: 'completed', output: { items: [], cursor: null } },
  });
  render(<LeadsPage api={{ ...f.api, tool }} runtime={f.host.runtime} />);
  await screen.findByText('No leads yet.');
  expect(screen.queryByLabelText('Enquiry time')).toBeNull();
  fireEvent.change(screen.getByLabelText('Enquiry type'), { target: { value: 'call' } });
  fireEvent.change(screen.getByLabelText('Enquiry time'), { target: { value: '2026-05-04T14:30' } });
  fireEvent.change(screen.getByLabelText('Lead name'), { target: { value: 'Taylor Moss' } });
  fireEvent.change(screen.getByLabelText('Lead email'), { target: { value: 'taylor@example.test' } });
  fireEvent.change(screen.getByLabelText('Lead source'), { target: { value: 'Front desk' } });
  fireEvent.click(screen.getByRole('button', { name: 'Add lead' }));
  await screen.findByText('No leads yet.');
  expect(tool.mock.calls[1][0].call.input).toStrictEqual({ name: 'Taylor Moss', email: 'taylor@example.test', source: 'Front desk', consent: 'unknown',
    kind: 'call', enquiredAt: new Date('2026-05-04T14:30').toISOString() });
});

it('says plainly when a call has no ad click behind it', async () => {
  const f = fixture({ items: [{ ...unattributed, source: { kind: 'call', ref: 'entry-1' },
    manual: { name: 'Riley Finch', source: 'Front desk', consent: 'unknown' } }] });
  render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  const row = (await screen.findByText('Riley Finch')).closest('li')!;
  expect(within(row).getByText('No ad click found for this contact')).toBeTruthy();
  expect(within(row).getByText('Phone enquiry')).toBeTruthy();
});

it('lists an imported lead compactly: name, visible source chip, tags, stage and date, without per-row consent noise', async () => {
  const imported = { ...unattributed, leadId: 'lead-csv', source: { kind: 'manual' as const, ref: 'import-1' }, createdAt: Date.UTC(2026, 11, 14, 12),
    manual: { name: 'Ada Lovelace', source: 'sunrise-leads.csv', consent: 'unknown' as const }, tags: ['sunrise'] };
  const f = fixture({ items: [imported] });
  render(<LeadsPage api={f.api} runtime={f.host.runtime} />);
  const row = (await screen.findByText('Ada Lovelace')).closest('li')!;
  const chip = within(row).getByText('sunrise-leads.csv');
  expect(chip.classList.contains('lead-chip')).toBe(true);
  expect(within(row).getByRole('link', { name: 'sunrise' })).toBeTruthy();
  expect(within(row).getByText('Dec 14, 2026')).toBeTruthy();
  expect(row.textContent).not.toContain('Consent not known');
  expect(row.textContent).not.toContain('Unattributed');
  expect(within(row).getByRole('combobox', { name: 'Stage for Ada Lovelace' })).toBeTruthy();
});
