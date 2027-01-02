import type { FormEvent } from 'react';
import { flushSync } from 'react-dom';
import type { CredentialCard } from '@open-marketing/contracts';

export function resetCredentialForm(required: { form: HTMLFormElement | null }) {
  flushSync(() => required.form?.reset());
}

/** An API key card has one secret field. `token` is its usual name, and the card decides. */
export function apiKeyValue(required: { card: CredentialCard; values: Record<string, string> }): string {
  return required.values[apiKeyField(required)] ?? '';
}
export function apiKeyField({ card }: { card: CredentialCard }): string { return card.secretFields?.[0]?.name ?? 'token'; }

/** Read declared names, omit blanks and reset synchronously before dispatch; O(f) time/space, f <=16. */
export function readCardForm(required: { event: FormEvent<HTMLFormElement>; card: CredentialCard }) {
  required.event.preventDefault();
  const form = required.event.currentTarget;
  const data = new FormData(form);
  resetCredentialForm({ form });
  const fields = cardFields({ card: required.card, busy: false });
  const values = Object.fromEntries(fields.map(field => [field.name, data.get(field.name)]).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''));
  const pattern = required.card.tokenPattern;
  return { values, valid: fields.every(field => validCredentialField({ field, value: values[field.name] }))
      && (!pattern || new RegExp('^(?:' + pattern + ')$').test(apiKeyValue({ card: required.card, values }))) };
}

function validCredentialField(required: { field: ReturnType<typeof cardFields>[number]; value?: string }): boolean {
  const { field, value } = required;
  if (value === undefined) return !field.required;
  return value.length <= field.maxLength && (field.inputType !== 'number' || Number.isSafeInteger(Number(value)));
}

export function submitOAuthClient(required: { card: CredentialCard; saveClient(input: { client: unknown }): void }) {
  return (event: FormEvent<HTMLFormElement>): void => {
    const { valid, values } = readCardForm({ event, card: required.card });
    required.saveClient({ client: valid ? values : undefined });
  };
}
/** Only structured connection fields coerce integers; OAuth extras always remain strings. */
export function connectionPlaintext(required: { card: CredentialCard; values: Record<string, string> }): string | null {
  if (required.card.saveKind === 'api-key') return apiKeyValue(required);
  const values: Record<string, string | number> = { ...required.values };
  for (const field of required.card.fields ?? []) {
    if (field.type !== 'integer' || !(field.name in values)) continue;
    const value = Number(values[field.name]);
    if (!Number.isSafeInteger(value)) return null;
    values[field.name] = value;
  }
  return Object.keys(values).length ? JSON.stringify(values) : null;
}
/** Prepare field attributes in the hook layer; secret fields always render as private passwords. */
export function cardFields(required: { card: CredentialCard; busy: boolean; prefix?: string }) {
  const fields = required.card.saveKind === 'plugin-secret' ? [] : required.card.fields ?? [];
  return [...fields.map(field => ({ ...field, inputType: field.type === 'integer' ? 'number' : 'text', maxLength: 2048 })),
    ...(required.card.secretFields ?? []).map(field => ({ ...field, inputType: 'password', maxLength: required.card.saveKind === 'api-key' ? 65536 : 8192 }))]
    .map(field => ({ ...field, id: (required.prefix ?? '') + required.card.pluginId + '-' + required.card.target + '-' + field.name, busy: required.busy }));
}
