import type { FormEvent } from 'react';
import type { CredentialCard } from '@open-marketing/contracts';

/** Read declared names, omit blanks and reset synchronously before dispatch; O(f) time/space, f <=16. */
export function readCardForm(required: { event: FormEvent<HTMLFormElement>; card: CredentialCard }) {
  required.event.preventDefault();
  const data = new FormData(required.event.currentTarget);
  required.event.currentTarget.reset();
  const fields = required.card.saveKind === 'plugin-secret' ? required.card.secretFields ?? [] : [...(required.card.fields ?? []), ...(required.card.secretFields ?? [])];
  const values = Object.fromEntries(fields.map(field => [field.name, data.get(field.name)]).filter((entry): entry is [string, string] => typeof entry[1] === 'string' && entry[1] !== ''));
  return { values, connectionId: String(data.get('connectionId') ?? '') };
}
/** Only structured connection fields coerce integers; OAuth extras always remain strings. */
export function connectionPlaintext(required: { card: CredentialCard; values: Record<string, string> }): string | null {
  if (required.card.saveKind === 'api-key') return required.values.token ?? '';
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
export function cardFields(required: { card: CredentialCard; busy: boolean }) {
  const fields = required.card.saveKind === 'plugin-secret' ? [] : required.card.fields ?? [];
  return [...fields.map(field => ({ ...field, inputType: field.type === 'integer' ? 'number' : 'text', maxLength: 2048 })),
    ...(required.card.secretFields ?? []).map(field => ({ ...field, inputType: 'password', maxLength: required.card.saveKind === 'api-key' ? 65536 : 8192 }))]
    .map(field => ({ ...field, id: required.card.pluginId + '-' + required.card.target + '-' + field.name, busy: required.busy }));
}
