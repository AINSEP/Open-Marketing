import { useRef, useState, type ChangeEvent, type MouseEvent } from 'react';
import { campaignActivationInputSchema, campaignActivationName, capabilityCatalog, type ConfirmationCard } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { prepareApproval } from '../model/rules.js';

type BudgetCapEditInput = { readonly card: ConfirmationCard; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean };

/** Edits retire the original card and request another through the shared tool review queue. */
export function useBudgetCapEdit(required: BudgetCapEditInput) {
  const selection = campaignActivationInputSchema.safeParse(required.card.arguments.input).data;
  const budget = required.card.arguments.tool === campaignActivationName ? selection?.budgetIncrease : undefined;
  const cap = budget?.spendCap;
  const [text, setText] = useState(String(cap?.minorUnits ?? ''));
  const [status, setStatus] = useState<'idle' | 'revising' | 'failed'>('idle');
  const cancelled = useRef(false);
  const busy = useRef(false);
  const operations = required.api.toolOperations;
  const edited = !!cap && text !== String(cap.minorUnits);
  const minorUnits = Number(text);
  const valid = /^[1-9][0-9]*$/.test(text) && Number.isSafeInteger(minorUnits);

  async function revise(event: MouseEvent<HTMLButtonElement>) {
    if (!event.nativeEvent.isTrusted || busy.current || !edited || !valid || !budget || !operations) return;
    busy.current = true;
    setStatus('revising');
    try {
      if (!cancelled.current) {
        cancelled.current = await cancelBudgetReview(required);
        if (!cancelled.current) { setStatus('failed'); return; }
      }
      const input = { ...selection, budgetIncrease: { ...budget, spendCap: { ...budget.spendCap, minorUnits } } };
      const result = await operations.run({ api: required.api, runtime: required.runtime, name: campaignActivationName,
        target: required.card.operationId, input, schema: capabilityCatalog['campaign.activate-exact.v1'].output });
      setStatus(result.ok ? 'idle' : 'failed');
    } catch { setStatus('failed'); }
    finally { busy.current = false; }
  }

  const change = ({ currentTarget }: ChangeEvent<HTMLInputElement>) => setText(currentTarget.value);
  return { cap, text, change, revise, status, editable: !!cap && !!operations && !required.sample,
    canRevise: edited && valid && status !== 'revising', disableApproval: edited || cancelled.current || status === 'revising' };
}

async function cancelBudgetReview(required: BudgetCapEditInput): Promise<boolean> {
  const response = prepareApproval({ card: required.card, choice: 'cancel', now: required.runtime.clock.now({}) });
  if (!response.ok) return response.error.code === 'expired';
  return (await required.api.approve({ response: response.value })).ok;
}
