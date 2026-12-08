import { manualLeadAddSchema } from '@open-marketing/contracts';

export const leadConsentCopy = { unknown: 'Consent not known', not_granted: 'Consent not granted', reported_granted: 'Consent reported, not verified' } as const;

export function readLeadEntry({ form }: { form: HTMLFormElement }) {
  const data = new FormData(form);
  const email = data.get('email') || undefined;
  const phone = data.get('phone') || undefined;
  return manualLeadAddSchema.safeParse({ name: data.get('name'), ...(email ? { email } : {}), ...(phone ? { phone } : {}),
    source: data.get('source'), consent: data.get('consent') });
}
