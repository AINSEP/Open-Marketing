import { useEffect, useRef, useState, type FormEvent } from 'react';
import { moneySchema, type Money } from '@open-marketing/contracts';
import { z } from 'zod';
import { useAddonOperation } from '../../shared/api/addon-operation.hooks.js';
import type { SettingsHost } from './forms-settings.hooks.js';

const limits = z.object({ daily: moneySchema, weekly: moneySchema.optional(), monthly: moneySchema, revision: z.number().int().nonnegative() });
const readReply = z.object({ cap: limits.nullable() });
const writeReply = limits;
type Limits = z.infer<typeof limits>;
type Draft = { currency: string; daily: string; weekly: string; monthly: string };

function digits({ currency }: { currency: string }): number {
  return new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 2;
}

function amountText({ amount, places }: { amount?: Money; places: number }): string {
  if (!amount) return '';
  const text = String(amount.minorUnits).padStart(places + 1, '0');
  return places === 0 ? text : text.slice(0, -places) + '.' + text.slice(-places);
}

function capDraft({ cap }: { cap: Limits | null }): Draft {
  if (!cap) return { currency: '', daily: '', weekly: '', monthly: '' };
  const currency = cap.daily.currency;
  const places = digits({ currency });
  return { currency, daily: amountText({ amount: cap.daily, places }), weekly: amountText({ amount: cap.weekly, places }),
    monthly: amountText({ amount: cap.monthly, places }) };
}

function amountInput({ text, places, currency }: { text: string; places: number; currency: string }): Money | null {
  const match = /^(\d{1,16})(?:\.(\d{1,6}))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > places) return null;
  const minorUnits = Number(match[1] + fraction.padEnd(places, '0'));
  return Number.isSafeInteger(minorUnits) && minorUnits > 0 ? { currency, minorUnits } : null;
}

function capInput({ draft, revision }: { draft: Draft; revision: number }) {
  const currency = draft.currency.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) return null;
  const places = digits({ currency });
  const daily = amountInput({ text: draft.daily, places, currency });
  const weekly = amountInput({ text: draft.weekly, places, currency });
  const monthly = amountInput({ text: draft.monthly, places, currency });
  if (!daily || !monthly || daily.minorUnits > monthly.minorUnits) return null;
  if (draft.weekly.trim() && !weekly) return null;
  if (weekly && (weekly.minorUnits < daily.minorUnits || weekly.minorUnits > monthly.minorUnits)) return null;
  return { daily, weekly, monthly, revision };
}

export function useAdSpendCap(host: SettingsHost) {
  const operation = useAddonOperation(host);
  const [current, setCurrent] = useState<Limits | null>();
  const [draft, setDraft] = useState<Draft>();
  const [attempt, setAttempt] = useState(0);
  const [loadFailed, setLoadFailed] = useState(false);
  const [message, setMessage] = useState('');
  const [reading, setReading] = useState(false);
  const generation = useRef(0);
  const run = useRef(operation.run);
  run.current = operation.run;

  function show({ cap }: { cap: Limits | null }) {
    setCurrent(cap);
    setDraft(capDraft({ cap }));
  }

  useEffect(() => {
    let active = true;
    setCurrent(undefined);
    setDraft(undefined);
    setReading(true);
    setMessage('');
    void run.current({ name: 'om_ad_spend_cap_get', input: {}, schema: readReply }).catch(() => /* An unreadable cap is distinct from an unlimited cap. */ undefined).then(result => {
      if (!active) return;
      setReading(false);
      setLoadFailed(!result?.ok);
      if (result?.ok) show(result.value);
    });
    return () => { active = false; generation.current++; };
  }, [host.api, host.runtime, attempt]);

  const input = draft && capInput({ draft, revision: current?.revision ?? 0 });
  const canSave = !!input && !operation.waiting && JSON.stringify(draft) !== JSON.stringify(capDraft({ cap: current ?? null }));

  async function save() {
    if (!canSave || !input) return;
    setMessage('');
    const started = generation.current;
    const result = await operation.run({ name: 'om_ad_spend_cap_set', input, schema: writeReply }).catch(() => /* Reload the cap before treating the operation as confirmed. */ undefined);
    if (started !== generation.current) return;
    if (result?.ok) { show({ cap: result.value }); setMessage('Ad spend caps saved.'); return; }
    setMessage('Could not confirm the ad spend caps. Reload before trying again.');
  }

  const change = ({ key, limit }: { key: keyof Draft; limit: number }) => ({ value }: { value: string }) => {
    if (value.length <= limit) setDraft(previous => previous && { ...previous, [key]: value });
  };
  return { draft, canSave, message, loadFailed, reading, waiting: operation.waiting, loading: !draft && !loadFailed,
    reload: () => setAttempt(count => count + 1),
    currency: change({ key: 'currency', limit: 3 }), daily: change({ key: 'daily', limit: 20 }),
    weekly: change({ key: 'weekly', limit: 20 }), monthly: change({ key: 'monthly', limit: 20 }),
    submit(event: FormEvent<HTMLFormElement>) { event.preventDefault(); void save(); } };
}
