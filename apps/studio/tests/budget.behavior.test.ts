/** @vitest-environment jsdom */
import type { ChangeEvent, MouseEvent } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { campaignActivationName } from '@open-marketing/contracts';
import { useBudgetCapEdit } from '../src/features/approve/ui/BudgetCap.hooks.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { createSampleStudioApi, createStudioToolOperations } from '../src/shared/api/index.js';
import { allowanceOwnerProposalEvent, stageAllowanceOwnerHandoff, type AllowanceOwnerProposal } from '../src/shared/ui/allowance-owner-handoff.js';
import { testRuntime } from './support/runtime.js';

afterEach(() => { cleanup(); document.body.replaceChildren(); });

function editCap() {
  const { runtime, advance } = testRuntime();
  const spend = sampleCards({ clock: runtime.clock })[1]!;
  const input = { campaignId: 'campaign', deploymentOperationId: 'paused', budgetIncrease: {
    dailyBudget: { currency: 'USD', minorUnits: 100 }, spendCap: { currency: 'USD', minorUnits: 500 } } };
  const card = { ...spend, arguments: { tool: campaignActivationName, input } };
  const approve = vi.fn().mockResolvedValue({ ok: true });
  const run = vi.fn().mockRejectedValueOnce(new Error()).mockResolvedValue({ ok: true });
  const api = { ...createSampleStudioApi({ runtime }), approve, toolOperations: { ...createStudioToolOperations(), run } };
  const { result } = renderHook(() => useBudgetCapEdit({ card, runtime, api, sample: false }));
  const change = ({ value }: { value: string }) => act(() => result.current.change({ currentTarget: { value } } as ChangeEvent<HTMLInputElement>));
  const revise = async ({ trusted = true } = {}) => act(async () => result.current.revise({ nativeEvent: { isTrusted: trusted } } as MouseEvent<HTMLButtonElement>));
  return { result, approve, run, change, revise, card, advance, runtime };
}

it('requires a valid cap and a trusted edit, then retires the original review only once across retries', async () => {
  const { result, approve, run, change, revise, card } = editCap();
  expect(result.current.canRevise).toBe(false);
  for (const value of ['0', '01', '1.2', '9007199254740992']) {
    change({ value });
    expect(result.current.disableApproval).toBe(true);
    expect(result.current.canRevise).toBe(false);
    await revise();
  }
  change({ value: '600' });
  await revise({ trusted: false });
  expect(approve).not.toHaveBeenCalled();
  await revise();
  expect(result.current.status).toBe('failed');
  expect(approve.mock.calls[0]![0].response).toMatchObject({ choice: 'cancel', operationId: card.operationId });
  await revise();
  expect(approve).toHaveBeenCalledOnce();
  expect(run).toHaveBeenCalledTimes(2);
  expect(run.mock.calls[1]![0]).toMatchObject({ target: card.operationId, name: campaignActivationName,
    input: { budgetIncrease: { dailyBudget: { minorUnits: 100 }, spendCap: { currency: 'USD', minorUnits: 600 } } } });
  expect(result.current.status).toBe('idle');
  expect(result.current.disableApproval).toBe(true);
});

it('does not start a replacement when cancellation fails', async () => {
  const { approve, run, change, revise, result } = editCap();
  approve.mockResolvedValue({ ok: false });
  change({ value: '400' });
  await revise();
  expect(result.current.status).toBe('failed');
  expect(run).not.toHaveBeenCalled();
});

it('stages one allowance proposal without saving and invalidates it when the control is replaced', async () => {
  document.body.innerHTML = '<main data-agent-page="settings"><input data-generation-allowance></main>';
  const control = document.querySelector('input')!;
  const proposal = { minorUnits: 1200, revision: 7 };
  const input = { root: document, text: JSON.stringify(proposal), active: () => true };
  const accepted = { ok: true, status: 'awaiting_owner', filled: 'allowance-owner-handoff' } as const;
  let current: AllowanceOwnerProposal | undefined;
  control.addEventListener(allowanceOwnerProposalEvent, event => {
    current = (event as CustomEvent<AllowanceOwnerProposal>).detail;
    current.accept(Promise.resolve(accepted));
  });
  for (const text of ['{', 'x'.repeat(121), JSON.stringify({ ...proposal, save: true })]) {
    expect(await stageAllowanceOwnerHandoff({ ...input, text })).toMatchObject({ error: { code: 'invalid_input' } });
  }
  control.hidden = true;
  expect(await stageAllowanceOwnerHandoff(input)).toMatchObject({ error: { code: 'unavailable' } });
  expect(current).toBeUndefined();
  control.hidden = false;
  expect(await stageAllowanceOwnerHandoff(input)).toEqual(accepted);
  expect(current).toMatchObject(proposal);
  expect(current?.active()).toBe(true);
  expect(control.value).toBe('');
  control.replaceWith(control.cloneNode());
  expect(current?.active()).toBe(false);
});

it.each([0, 1])('revises an expired review without cancelling it at expiry plus %i ms', async offset => {
  const { advance, runtime, card, change, revise, approve, run, result } = editCap();
  advance({ ms: card.expiresAt - runtime.clock.now({}) + offset });
  run.mockReset().mockResolvedValue({ ok: true });
  change({ value: '650' });
  await revise();
  expect(approve).not.toHaveBeenCalled();
  expect(run).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    name: campaignActivationName, target: card.operationId,
    input: expect.objectContaining({ budgetIncrease: expect.objectContaining({ spendCap: { currency: 'USD', minorUnits: 650 } }) }),
  }));
  expect(result.current.status).toBe('idle');
});
