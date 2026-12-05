import { useState } from 'react';
import type { FormEvent } from 'react';
import { generationAllowanceSettingsSchema, paidSendingAllowanceSchema } from '@open-marketing/contracts';
import type { GenerationAllowanceSettings } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';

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

/** Keep the loaded revision and timezone; the catalog owns any review and compare-and-swap. */
export function useGenerationLimit(props: GenerationLimitProps) {
  const operation = useAddonOperation(props);
  const [settings, setSettings] = useState<GenerationAllowanceSettings>();
  const [draft, setDraft] = useState('');
  const [message, setMessage] = useState('');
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
  async function open() {
    setMessage('');
    const result = await load();
    if (!result.ok) { setMessage('Could not load the daily limit. Try again.'); return; }
    const amount = BigInt(result.value.amount.minorUnits);
    setDraft(String(amount / 100n) + '.' + String(amount % 100n).padStart(2, '0'));
    setSettings(result.value);
  }
  async function save() {
    if (!settings || cents === undefined || operation.waiting) return;
    setMessage('');
    const result = await write({ ...settings, amount: { ...settings.amount, minorUnits: cents } });
    if (!result.ok) { setMessage('Could not confirm the new limit. Reopen the setting to check it.'); return; }
    setSettings(undefined);
    setMessage('Daily limit saved.');
    props.onSaved();
  }
  return { open, editing: !!settings, pending: operation.waiting, draft, message, canSave: cents !== undefined,
    change: ({ value }: { value: string }) => setDraft(value), cancel: () => { setSettings(undefined); setMessage(''); },
    submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void save(); } };
}
