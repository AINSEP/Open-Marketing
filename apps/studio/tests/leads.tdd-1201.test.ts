/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it } from 'vitest';
import { LeadsPage } from '../src/pages/leads/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import type { LeadDisplay } from '../src/shared/api/validation.js';
import { fixture, unattributed } from './support/leads.js';

type Tool = NonNullable<StudioApiPort['tool']>;
type Stage = NonNullable<StudioApiPort['setLeadStage']>;
const query = { query: { page: { limit: 50 } } };
const otherLead: LeadDisplay = { ...unattributed, leadId: 'lead-other', source: { kind: 'manual', ref: 'desk' }, stage: 'won' };
afterEach(cleanup);

function inbox({ items }: { items: LeadDisplay[] }): Awaited<ReturnType<Tool>> {
  return { ok: true, value: { status: 'completed', output: { items, cursor: null } } };
}
function inboxTool({ output }: { output: ReturnType<Tool> | Awaited<ReturnType<Tool>> }): Tool {
  return async ({ call }) => {
    expect({ name: call.name, input: call.input }).toEqual({ name: 'om_leads_list', input: query });
    return output;
  };
}
function stageField({ ref = 'Form submission' }: { ref?: string } = {}) {
  return screen.getByRole<HTMLSelectElement>('combobox', { name: `Stage for ${ref}` });
}

it('L1 uses each confirmed revision for the next change on the same lead', async () => {
  const { host, api } = fixture();
  let stored = unattributed;
  const applied: string[] = [];
  const write: Stage = async ({ request }) => {
    if (request.leadId !== stored.leadId || request.expectedRevision !== stored.revision || applied.includes(request.changeId)) {
      return { ok: false, error: { code: 'conflict', message: 'Wrong lead or revision', retryable: false } };
    }
    applied.push(request.changeId);
    stored = { ...stored, stage: request.to, revision: stored.revision + 1 };
    return { ok: true, value: stored };
  };
  const user = userEvent.setup();
  render(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: [stored, otherLead] }) }), setLeadStage: write }, runtime: host.runtime }));
  const select = await screen.findByRole('combobox', { name: 'Stage for Form submission' });
  await user.selectOptions(select, 'qualified');
  expect(stageField().value).toBe('qualified');
  expect(stageField({ ref: 'Manual lead' }).value).toBe('won');
  await user.selectOptions(select, 'won');
  expect(stored).toEqual({ ...unattributed, stage: 'won', revision: 3 });
  expect(applied).toEqual(['test-2', 'test-3']);
  expect(stageField().value).toBe('won');
  expect(stageField({ ref: 'Manual lead' }).value).toBe('won');
});

it('L2 preserves the displayed stage after a rejected write and allows an explicit retry', async () => {
  const { host, api } = fixture();
  let recovered = false;
  const setLeadStage: Stage = async ({ request }) => {
    if (request.leadId !== 'lead-1' || request.expectedRevision !== 1 || request.to !== 'qualified') throw new Error('Unexpected write');
    if (!recovered) throw new Error('Connection reset');
    return { ok: true, value: { ...unattributed, stage: 'qualified', revision: 2 } };
  };
  const user = userEvent.setup();
  render(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: [unattributed] }) }), setLeadStage }, runtime: host.runtime }));
  const select = await screen.findByRole('combobox', { name: 'Stage for Form submission' });
  await user.selectOptions(select, 'qualified');
  expect((await screen.findByRole('alert')).textContent).toBe('Could not change the lead stage. Refresh before trying again.');
  expect(stageField().value).toBe('new');
  recovered = true;
  await user.selectOptions(select, 'qualified');
  expect(stageField().value).toBe('qualified');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('L3 aborts a previous API scope and ignores its late inbox', async () => {
  const { host, api } = fixture();
  const deferred = Promise.withResolvers<Awaited<ReturnType<Tool>>>();
  let previous: AbortSignal | undefined;
  const tool: Tool = input => { previous = input.signal; return inboxTool({ output: deferred.promise })(input); };
  const view = render(createElement(LeadsPage, { api: { ...api, tool }, runtime: host.runtime }));
  view.rerender(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: [otherLead] }) }) }, runtime: host.runtime }));
  expect((await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Stage for Manual lead' })).value).toBe('won');
  await act(async () => deferred.resolve(inbox({ items: [unattributed] })));
  expect(previous?.aborted).toBe(true);
  expect(stageField({ ref: 'Manual lead' }).value).toBe('won');
  expect(screen.queryByRole('combobox', { name: 'Stage for Form submission' })).toBeNull();
});

// Regression: a successful inbox read after an API scope change left the old scope's error visible.
it('L4 clears a previous scope error when the replacement inbox loads', async () => {
  const { host, api } = fixture();
  const denied = inboxTool({ output: { ok: false, error: { code: 'forbidden', message: 'Old scope', retryable: false } } });
  const view = render(createElement(LeadsPage, { api: { ...api, tool: denied }, runtime: host.runtime }));
  expect((await screen.findByRole('alert')).textContent).toBe('Lead inbox unavailable.');
  view.rerender(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: [otherLead] }) }) }, runtime: host.runtime }));
  expect((await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Stage for Manual lead' })).value).toBe('won');
  expect(screen.queryByRole('alert')).toBeNull();
});

it('L5 displays all 50 ordered leads and rejects a page of 51', async () => {
  const { host, api } = fixture();
  const rows = Array.from({ length: 51 }, (_, index): LeadDisplay => ({ ...unattributed,
    leadId: `lead-${index}`, source: { kind: 'form', ref: `enquiry-${index}` } }));
  const view = render(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: rows.slice(0, 50) }) }) }, runtime: host.runtime }));
  const list = within(screen.getByRole('list', { name: 'Leads' }));
  await waitFor(() => expect(list.getAllByRole('listitem')).toHaveLength(50));
  expect(list.getAllByRole('listitem').map(row => row.getAttribute('data-agent-selection-id')))
    .toEqual(rows.slice(0, 50).map(row => row.leadId));
  expect(list.queryByText(/enquiry-49/)).toBeNull();
  view.unmount();
  render(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: rows }) }) }, runtime: host.runtime }));
  expect((await screen.findByRole('alert')).textContent).toBe('Lead inbox unavailable.');
  expect(within(screen.getByRole('list', { name: 'Leads' })).queryByRole('combobox')).toBeNull();
});

it('L6 disables every stage control while a write awaits its receipt', async () => {
  const { host, api } = fixture();
  const write = Promise.withResolvers<Awaited<ReturnType<Stage>>>();
  const setLeadStage: Stage = ({ request }) => {
    expect(request).toEqual({ leadId: 'lead-1', to: 'qualified', expectedRevision: 1, changeId: 'test-2' });
    return write.promise;
  };
  render(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: [unattributed, otherLead] }) }), setLeadStage }, runtime: host.runtime }));
  fireEvent.change(await screen.findByRole('combobox', { name: 'Stage for Form submission' }), { target: { value: 'qualified' } });
  expect([stageField().disabled, stageField({ ref: 'Manual lead' }).disabled]).toEqual([true, true]);
  await act(async () => write.resolve({ ok: true, value: { ...unattributed, stage: 'qualified', revision: 2 } }));
  expect([stageField().disabled, stageField().value]).toEqual([false, 'qualified']);
});

it('L7 announces loading inside the named inbox until an empty page returns', async () => {
  const { host, api } = fixture();
  const deferred = Promise.withResolvers<Awaited<ReturnType<Tool>>>();
  render(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: deferred.promise }) }, runtime: host.runtime }));
  const region = within(screen.getByRole('region', { name: 'Lead inbox' }));
  expect(region.getByRole('status').textContent).toBe('Loading leads…');
  expect(region.queryByText('No leads yet.')).toBeNull();
  await act(async () => deferred.resolve(inbox({ items: [] })));
  expect(region.getByText('No leads yet.').textContent).toBe('No leads yet.');
  expect(region.queryByRole('status')).toBeNull();
});

it('L8 keyboard skips the erased lead and reaches the editable stage with labeled choices', async () => {
  const { host, api } = fixture();
  render(createElement(LeadsPage, { api: { ...api, tool: inboxTool({ output: inbox({ items: [{ ...unattributed, erased: true }, otherLead] }) }) }, runtime: host.runtime }));
  const editable = await screen.findByRole('combobox', { name: 'Stage for Manual lead' });
  screen.getByRole('button', { name: 'Add lead' }).focus();
  await userEvent.setup().tab();
  expect(document.activeElement).toBe(editable);
  expect(within(editable).getAllByRole<HTMLOptionElement>('option').map(option => [option.value, option.label])).toEqual([
    ['new', 'New'], ['qualified', 'Qualified'], ['won', 'Won'], ['disqualified', 'Disqualified'], ['spam', 'Spam'],
  ]);
});

it('L9 treats missing or pending inbox transport as unavailable', async () => {
  const { host, api } = fixture();
  const pending = inboxTool({ output: { ok: true, value: { status: 'pending', operationId: 'pending-inbox' } } });
  for (const tool of [undefined, pending]) {
    const view = render(createElement(LeadsPage, { api: { ...api, tool }, runtime: host.runtime }));
    expect((await screen.findByRole('alert')).textContent).toBe('Lead inbox unavailable.');
    expect(screen.queryByText('No leads yet.')).toBeNull();
    view.unmount();
  }
});

it('L10 reports a failed conflict reread without replacing the stage or replaying the write', async () => {
  const { host, api } = fixture();
  let conflict = false;
  const writes: unknown[] = [];
  const tool: Tool = input => inboxTool({ output: conflict
    ? { ok: false, error: { code: 'unavailable', message: 'Reread unavailable', retryable: true } } : inbox({ items: [unattributed] }) })(input);
  const setLeadStage: Stage = async ({ request }) => {
    expect(request).toEqual({ leadId: 'lead-1', to: 'qualified', expectedRevision: 1, changeId: 'test-2' });
    writes.push(request);
    conflict = true;
    return { ok: false, error: { code: 'conflict', message: 'Another owner changed the lead', retryable: false } };
  };
  render(createElement(LeadsPage, { api: { ...api, tool, setLeadStage }, runtime: host.runtime }));
  const select = await screen.findByRole('combobox', { name: 'Stage for Form submission' });
  await userEvent.setup().selectOptions(select, 'qualified');
  expect((await screen.findByRole('alert')).textContent).toBe('Lead inbox unavailable.');
  expect(stageField().value).toBe('new');
  expect(writes).toEqual([{ leadId: 'lead-1', to: 'qualified', expectedRevision: 1, changeId: 'test-2' }]);
});

it('L11 discards an invalid stage delivered to the change boundary before committing any update', async () => {
  const { host, api } = fixture();
  const writes: string[] = [];
  const setLeadStage: Stage = async ({ request }) => {
    expect([request.leadId, request.expectedRevision]).toEqual(['lead-1', 1]);
    writes.push(request.to);
    return { ok: true, value: { ...unattributed, stage: request.to, revision: 2 } };
  };
  const tool = inboxTool({ output: inbox({ items: [unattributed] }) });
  render(createElement(LeadsPage, { api: { ...api, tool, setLeadStage }, runtime: host.runtime }));
  const select = await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Stage for Form submission' });
  await act(async () => fireEvent.change(select, { target: { value: 'fake-stage' } }));
  expect(writes).toEqual([]);
  expect(select.value).toBe('new');
});

it('L12 retains the confirmed stage and shows recovery when there is no write port', async () => {
  const { host, api } = fixture();
  const tool = inboxTool({ output: inbox({ items: [unattributed] }) });
  render(createElement(LeadsPage, { api: { ...api, tool, setLeadStage: undefined }, runtime: host.runtime }));
  const select = await screen.findByRole('combobox', { name: 'Stage for Form submission' });
  await userEvent.setup().selectOptions(select, 'qualified');
  expect((await screen.findByRole('alert')).textContent).toBe('Could not change the lead stage. Refresh before trying again.');
  expect(stageField().value).toBe('new');
});

it('L13 ignores a failed write from a replaced API while the new lead scope stays editable', async () => {
  const { host, api } = fixture();
  const posted = Promise.withResolvers<Awaited<ReturnType<Stage>>>();
  let detached: AbortSignal | undefined;
  const write: Stage = ({ request, signal }) => {
    expect([request.leadId, request.to, request.expectedRevision]).toEqual(['lead-1', 'qualified', 1]);
    detached = signal;
    return posted.promise;
  };
  const initial = inboxTool({ output: inbox({ items: [unattributed] }) });
  const view = render(createElement(LeadsPage, { api: { ...api, tool: initial, setLeadStage: write }, runtime: host.runtime }));
  const field = await screen.findByRole('combobox', { name: 'Stage for Form submission' });
  await userEvent.setup().selectOptions(field, 'qualified');
  expect(detached?.aborted).toBe(false);
  const replacement = inboxTool({ output: inbox({ items: [otherLead] }) });
  view.rerender(createElement(LeadsPage, { api: { ...api, tool: replacement }, runtime: host.runtime }));
  expect((await screen.findByRole<HTMLSelectElement>('combobox', { name: 'Stage for Manual lead' })).value).toBe('won');
  await act(async () => posted.reject(new Error('Original API rejected the write')));
  expect(detached?.aborted).toBe(true);
  expect(stageField({ ref: 'Manual lead' }).disabled).toBe(false);
  expect(screen.queryByRole('alert')).toBeNull();
});
