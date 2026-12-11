import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { generationAllowanceSettingsSchema, paidSendingAllowanceSchema } from '@open-marketing/contracts';
import type { GenerationAllowanceSettings } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import { allowanceOwnerHandoffHandle, allowanceOwnerProposalEvent, type AllowanceOwnerProposal, type AllowanceStage } from '../../../shared/ui/allowance-owner-handoff.js';

export interface GenerationLimitProps {
  api: StudioApiPort;
  runtime: StudioRuntime;
  kind?: 'paid-sending';
  onSaved(): void;
}

function readAmount({ draft }: { draft: string }): number | undefined {
  const match = /^(\d{1,14})(?:\.(\d{1,2}))?$/.exec(draft.trim());
  if (!match) return;
  const cents = Number(BigInt(match[1]) * 100n + BigInt((match[2] ?? '').padEnd(2, '0')));
  return Number.isSafeInteger(cents) ? cents : undefined;
}

function dollars({ minorUnits }: { minorUnits: number }): string {
  const cents = BigInt(minorUnits);
  return String(cents / 100n) + '.' + String(cents % 100n).padStart(2, '0');
}

function formatLimit({ amount }: { amount: GenerationAllowanceSettings['amount'] }): string {
  return (amount.currency === 'USD' ? '$' : amount.currency + ' ') + dollars({ minorUnits: amount.minorUnits });
}

function stageFailure({ code, message }: { code: 'conflict' | 'unavailable'; message: string }): AllowanceStage {
  return { ok: false, error: { code, message } };
}

/** Keep the loaded revision and timezone; the catalog owns any review and compare-and-swap. */
export function useGenerationLimit(props: GenerationLimitProps) {
  const control = useRef<HTMLDivElement>(null);
  const operation = useAddonOperation(props);
  const [settings, setSettings] = useState<GenerationAllowanceSettings>();
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
  const [current, setCurrent] = useState<string>();
  const [saves, setSaves] = useState(0);
  const cents = readAmount({ draft });
  const paidSending = props.kind === 'paid-sending';
  async function load() {
    if (!paidSending) return operation.run({ name: 'om_allowance_get', input: {}, schema: generationAllowanceSettingsSchema });
    const result = await operation.run({ name: 'om_paid_sending_allowance_get', input: {}, schema: paidSendingAllowanceSchema });
    if (!result.ok) return result;
    const { dailyLimit: amount, timezone: dayTimezone, revision } = result.value;
    return { ok: true as const, value: { amount, dayTimezone, revision } };
  }
  async function write({ amount, dayTimezone, revision }: GenerationAllowanceSettings) {
    return paidSending
      ? operation.run({ name: 'om_paid_sending_allowance_set', input: { dailyLimit: amount, timezone: dayTimezone, revision }, schema: paidSendingAllowanceSchema })
      : operation.run({ name: 'om_allowance_set', input: { amount, dayTimezone, revision }, schema: generationAllowanceSettingsSchema });
  }
  const reload = useRef(load);
  reload.current = load;
  useEffect(() => {
    if (!paidSending) return;
    void reload.current().then(result => { if (result.ok) setCurrent(formatLimit({ amount: result.value.amount })); });
  }, [saves, paidSending]);
  async function open() {
    setMessage('');
    const result = await load();
    if (!result.ok) { setMessage('Could not load the daily limit. Try again.'); return; }
    setDraft(dollars(result.value.amount));
    setSettings(result.value);
  }
  async function stage(proposal: AllowanceOwnerProposal): Promise<AllowanceStage> {
    if (settings || operation.waiting) return stageFailure({ code: 'conflict', message: 'Finish or cancel the open allowance edit first.' });
    const result = await load();
    if (!result.ok || !proposal.active()) return stageFailure({ code: 'unavailable', message: 'Could not safely open the allowance editor.' });
    if (result.value.revision !== proposal.revision)
      return stageFailure({ code: 'conflict', message: 'The allowance changed. Read its current revision and check with the owner before trying again.' });
    if (result.value.amount.currency !== 'USD')
      return stageFailure({ code: 'unavailable', message: 'The proposed amount is only available for USD allowances.' });
    setMessage('Review the proposed daily limit and select Save limit to apply it.');
    setDraft(dollars(proposal));
    setSettings(result.value);
    return { ok: true, filled: allowanceOwnerHandoffHandle, status: 'awaiting_owner' };
  }
  useLayoutEffect(() => {
    const element = control.current;
    if (paidSending || !element) return;
    const onProposal = (event: Event) => {
      const proposal = (event as CustomEvent<AllowanceOwnerProposal>).detail;
      proposal.accept(stage(proposal));
    };
    element.addEventListener(allowanceOwnerProposalEvent, onProposal);
    return () => element.removeEventListener(allowanceOwnerProposalEvent, onProposal);
  });
  async function save() {
    if (!settings || cents === undefined || operation.waiting) return;
    setMessage('');
    const result = await write({ ...settings, amount: { ...settings.amount, minorUnits: cents } });
    if (!result.ok) { setMessage('Could not confirm the new limit. Reopen the setting to check it.'); return; }
    setSettings(undefined);
    setMessage('Daily limit saved.');
    setSaves(count => count + 1);
    props.onSaved();
  }
  return { control, current, open, editing: !!settings, pending: operation.waiting, draft, message, canSave: cents !== undefined,
    change: ({ value }: { value: string }) => setDraft(value), cancel: () => { setSettings(undefined); setMessage(''); },
    submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void save(); } };
}
