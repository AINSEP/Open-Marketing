/** @vitest-environment jsdom */
import { createElement } from 'react';
import type { FormEvent } from 'react';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import type { ConfirmationCard, MeasurementGrant, ToolCall, ToolOperation } from '@open-marketing/contracts';
import { measurementGrantSchema } from '@open-marketing/contracts';
import { useConversionGrants } from '../src/pages/addons/model/conversion-grants.hooks.js';
import { ApprovalCard } from '../src/features/approve/index.js';
import { ConversionGrants } from '../src/pages/addons/ui/ConversionGrants.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';
import { screenDriver } from './support/page-driver.js';

afterEach(cleanup);
const grant: MeasurementGrant = { kind: 'measurement', grantId: 'existing', scope: { ownerId: 'owner', workspaceId: 'workspace' },
  connectionId: 'connection', accountId: 'account', definitionIds: ['qualified'], destination: 'fixture-plugin', purpose: 'measurement',
  payloadSchema: 'om.conversion', payloadVersion: 1, expiresAt: 100000, revoked: false };

/** Real panel and ApprovalCard with independently controlled acknowledgement/completion/list replies. */
function fixture() {
  const { runtime } = testRuntime();
  let items = [grant, { ...grant, grantId: 'revoked', revoked: true }, { ...grant, grantId: 'expired', expiresAt: 1 }];
  let call: ToolCall | null = null;
  let state: 'pending' | 'completed' | 'unknown' = 'pending';
  let card: ConfirmationCard = sampleCards({ clock: runtime.clock })[0];
  const list = vi.fn(() => ({ items, cursor: null }));
  const tool = vi.fn<NonNullable<StudioApiPort['tool']>>(async input => {
    if (input.call.name === 'om_measure_grants_list') return { ok: true, value: { status: 'completed', output: list() } };
    call = input.call;
    card = { ...card, cardId: 'sharing-card', operationId: call.operationId, classification: 'write',
      allowedChoices: ['allow', 'cancel'], arguments: { tool: call.name, input: call.input } };
    return { ok: true, value: { status: 'pending', operationId: call.operationId, cardId: card.cardId } };
  });
  const operation = vi.fn<NonNullable<StudioApiPort['operation']>>(async ({ operationId }) => {
    let value: ToolOperation = { status: 'pending', operationId, cardId: card.cardId };
    if (state === 'completed') value = { status: 'completed', operationId, output: {} };
    if (state === 'unknown') value = { status: 'unknown', operationId, error: { code: 'unavailable', message: 'Uncertain', retryable: false } };
    return { ok: true, value };
  });
  const approve = vi.fn<StudioApiPort['approve']>(async () => ({ ok: true, value: { status: 'recorded' } }));
  const api: StudioApiPort = { ...createSampleStudioApi({ runtime }), tool, operation, approve,
    async approvalCard() { return { ok: true, value: card }; } };
  return { props: { api, runtime }, tool, operation, approve, list, lastWrite: () => call,
    complete() {
      state = 'completed';
      if (!call) return;
      if (call.name === 'om_measure_revoke_grant') {
        const { grantId } = measurementGrantSchema.pick({ grantId: true }).parse(call.input);
        items = items.map(item => item.grantId === grantId ? { ...item, revoked: true } : item);
      } else {
        const fields = measurementGrantSchema.omit({ scope: true, kind: true, revoked: true, payloadSchema: true, payloadVersion: true }).parse(call.input);
        items = [...items, { ...grant, ...fields }];
      }
    },
    unresolved() { state = 'unknown'; } };
}

/** The retired form model still owns bounded payload construction; exercise it directly. */
function grantSubmission(): FormEvent<HTMLFormElement> {
  const form = document.createElement('form');
  for (const [name, value] of Object.entries({ connectionId: 'connection-new', destination: 'fixture-destination', accountId: 'account-new', definitionIds: 'qualified, won', purpose: 'measurement', days: '2' })) {
    const field = document.createElement('input'); field.name = name; field.value = value; form.append(field);
  }
  return { preventDefault() {}, currentTarget: form } as FormEvent<HTMLFormElement>;
}

it('opens the assistant for conversion setup without submitting a grant or exposing identifier fields', async () => {
  const f = fixture(), onOpenChat = vi.fn(); render(createElement(ConversionGrants, { ...f.props, onOpenChat }));
  await screen.findByText('existing · Active');
  fireEvent.click(screen.getByRole('button', { name: 'Ask the assistant to set up conversion sharing' }));
  expect(onOpenChat).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('form', { name: 'Grant conversion sharing' })).toBeNull();
  expect(f.lastWrite()).toBeNull();
});

it('lists active, revoked and expired conversion-sharing grants beside bounded inputs', async () => {
  const f = fixture(); const { container } = render(createElement(ConversionGrants, f.props));
  await screen.findByText('existing · Active');
  expect(screen.getByText('Authorize sharing conversion data for these definitions with the destination plugin. Visitor consent is required each time data is sent.')).toBeDefined();
  const { driver } = screenDriver({ root: container, runtime: f.props.runtime });
  expect((await driver.findElements({})).filter(item => item.handle.startsWith('conversion-grant-row-')).map(item => item.handle)).toEqual(['conversion-grant-row-existing', 'conversion-grant-row-revoked', 'conversion-grant-row-expired']);
  await expect(driver.click({ handle: 'conversion-grant-row-existing' })).rejects.toThrow('This control cannot be clicked by the assistant. Use the tool catalog for business actions.'); expect(f.lastWrite()).toBeNull();
  expect(screen.getByText('revoked · Revoked')).toBeTruthy();
  expect(screen.getByText('expired · Expired')).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Revoke revoked' }).disabled).toBe(true);
  expect(f.tool).toHaveBeenCalledWith(expect.objectContaining({ call: expect.objectContaining({ name: 'om_measure_grants_list', input: { limit: 100 } }) }));
});

it('the grant model keeps the exact payload pending through Allow and reloads only after completed lookup', async () => {
  const f = fixture(); const model = renderHook(() => useConversionGrants(f.props));
  await waitFor(() => expect(model.result.current.rows.map(row => row.grant.grantId)).toContain('existing'));
  act(() => model.result.current.submit(grantSubmission()));
  await waitFor(() => expect(model.result.current.card).toBeTruthy());
  render(createElement(ApprovalCard, { card: model.result.current.card!, ...f.props, sample: false }));
  expect(f.lastWrite()).toMatchObject({ name: 'om_measure_grant', input: { grantId: expect.any(String), connectionId: 'connection-new',
    accountId: 'account-new', destination: 'fixture-destination', definitionIds: ['qualified', 'won'], purpose: 'measurement', expiresAt: 1000 + 2 * 86400000 } });
  expect(f.lastWrite()?.input).not.toHaveProperty('scope');
  expect(f.lastWrite()?.input).not.toHaveProperty('payloadSchema');
  expect(f.list).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
  await screen.findByText('Choice recorded · awaiting the server action result');
  expect(model.result.current.notice).not.toBe('Conversion sharing granted.');
  act(() => model.result.current.refresh());
  await waitFor(() => expect(f.operation).toHaveBeenCalledTimes(2));
  expect(f.list).toHaveBeenCalledTimes(1);
  expect(model.result.current.pending).toBe(true);
  f.complete();
  await waitFor(() => expect(model.result.current.busy).toBe(false));
  act(() => model.result.current.refresh());
  await waitFor(() => expect(model.result.current.notice).toBe('Conversion sharing granted.'));
  expect(f.list).toHaveBeenCalledTimes(2);
  const { grantId } = measurementGrantSchema.pick({ grantId: true }).strip().parse(f.lastWrite()?.input);
  expect(model.result.current.rows).toContainEqual(expect.objectContaining({ grant: expect.objectContaining({ grantId }), status: 'Active' }));
  expect(f.tool.mock.calls.filter(([input]) => input.call.name === 'om_measure_grant')).toHaveLength(1);
});

it('revokes through the same exact card and shows Revoked only after completion and list reload', async () => {
  const f = fixture(); render(createElement(ConversionGrants, f.props));
  await screen.findByText('existing · Active');
  fireEvent.click(screen.getByRole('button', { name: 'Revoke existing' }));
  fireEvent.click(await screen.findByRole('button', { name: 'Allow' }));
  await screen.findByText('Choice recorded · awaiting the server action result');
  expect(f.lastWrite()).toMatchObject({ name: 'om_measure_revoke_grant', input: { grantId: 'existing' } });
  expect(screen.getByText('existing · Active')).toBeTruthy();
  expect(screen.queryByText('Conversion sharing revoked.')).toBeNull();
  f.complete(); fireEvent.click(screen.getByRole('button', { name: 'Refresh grants' }));
  await screen.findByText('Conversion sharing revoked.');
  expect(screen.getByText('existing · Revoked')).toBeTruthy();
  expect(f.list).toHaveBeenCalledTimes(2);
});

it('the grant model retains an unresolved operation and blocks a second grant or revoke', async () => {
  const f = fixture(); const model = renderHook(() => useConversionGrants(f.props));
  await waitFor(() => expect(model.result.current.rows.map(row => row.grant.grantId)).toContain('existing'));
  act(() => model.result.current.submit(grantSubmission()));
  await waitFor(() => expect(model.result.current.card).toBeTruthy());
  f.unresolved(); act(() => model.result.current.refresh());
  await waitFor(() => expect(model.result.current.error).toBe('Outcome unresolved. Refresh before another submission.'));
  act(() => model.result.current.submit(grantSubmission()));
  expect(model.result.current.rows.find(row => row.grant.grantId === 'existing')?.disabled).toBe(true);
  expect(f.tool.mock.calls.filter(([input]) => input.call.name === 'om_measure_grant')).toHaveLength(1);
  expect(f.list).toHaveBeenCalledTimes(1);
});
