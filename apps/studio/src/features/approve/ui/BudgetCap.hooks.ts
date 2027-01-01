import { useRef, useState, type ChangeEvent, type MouseEvent } from 'react';
import { campaignActivationInputSchema, campaignActivationName, type ConfirmationCard } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { reviseBudget } from '../model/revise-budget.js';

type BudgetCapEditInput = { readonly card: ConfirmationCard; readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean };

function budgetSelection(card: ConfirmationCard) {
  if (card.arguments.tool !== campaignActivationName) return;
  const selection = campaignActivationInputSchema.safeParse(card.arguments.input).data;
  if (selection?.budgetIncrease) return { ...selection, budgetIncrease: selection.budgetIncrease };
}

function capState({ edited, valid, retired, revising }: { edited: boolean; valid: boolean; retired: boolean; revising: boolean }) {
  return { canRevise: edited && valid && !revising, disableApproval: edited || retired || revising };
}

/** Edits retire the original card and request another through the shared tool review queue. */
export function useBudgetCapEdit(required: BudgetCapEditInput) {
  const selection = budgetSelection(required.card);
  const cap = selection?.budgetIncrease.spendCap;
  const [text, setText] = useState(String(cap?.minorUnits ?? ''));
  const [status, setStatus] = useState<'idle' | 'revising' | 'failed'>('idle');
  const [retired, setRetired] = useState(false);
  const busy = useRef(false);
  const operations = required.api.toolOperations;
  const edited = !!cap && text !== String(cap.minorUnits);
  const minorUnits = Number(text);
  const valid = /^[1-9][0-9]*$/.test(text) && Number.isSafeInteger(minorUnits);

  async function revise(event: MouseEvent<HTMLButtonElement>) {
    if (!event.nativeEvent.isTrusted || busy.current || !edited || !valid || !selection || !operations) return;
    busy.current = true;
    setStatus('revising');
    try {
      const ok = await reviseBudget({
        api: required.api, runtime: required.runtime, card: required.card, operations,
        selection, minorUnits, retired,
        onRetired() { setRetired(true); },
      });
      setStatus(ok ? 'idle' : 'failed');
    } catch { setStatus('failed'); }
    finally { busy.current = false; }
  }

  const change = ({ currentTarget }: ChangeEvent<HTMLInputElement>) => setText(currentTarget.value);
  return { cap, text, change, revise, status, editable: !!cap && !!operations && !required.sample,
    ...capState({ edited, valid, retired, revising: status === 'revising' }) };
}
