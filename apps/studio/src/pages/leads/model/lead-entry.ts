import { manualLeadAddSchema } from '@open-marketing/contracts';

export const leadConsentCopy = { unknown: 'Consent not known', not_granted: 'Consent not granted', reported_granted: 'Consent reported, not verified' } as const;

export function readLeadEntry({ form }: { form: HTMLFormElement }) {
  const data = new FormData(form);
  const email = data.get('email') || undefined;
  const phone = data.get('phone') || undefined;
  const kind = data.get('kind');
  const at = kind && kind !== 'manual' ? data.get('enquiredAt') : null;
  const date = at ? new Date(String(at)) : null;
  // A nonexistent local time can be normalized by Date. Let the schema reject it without an offset.
  const enquiredAt = date && Number.isFinite(date.getTime()) && localDateTime({ date }) === at ? date.toISOString() : at;
  return manualLeadAddSchema.safeParse({ name: data.get('name'), ...(email ? { email } : {}), ...(phone ? { phone } : {}),
    source: data.get('source'), consent: data.get('consent'),
    ...(kind && kind !== 'manual' ? { kind, ...(enquiredAt ? { enquiredAt } : {}) } : {}) });
}

/** The value a datetime-local field takes: the user's own wall-clock time, to the minute. */
export function localDateTime({ date }: { date: Date }) {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
