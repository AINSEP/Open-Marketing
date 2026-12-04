import { SecretInput, useT } from '@jini-ai/ui';
import type { FocusEventHandler } from 'react';
import type { cardFields } from './credential-form.js';

export type CredentialFieldProps = {
  field: ReturnType<typeof cardFields>[number] & { defaultValue?: string; nonSecret?: boolean };
  masked?: boolean;
  onBlur?: FocusEventHandler<HTMLInputElement>;
};

/** Render manifest fields with a separate label so the reveal button keeps its own accessible name. */
export function CredentialField({ field, masked, onBlur }: CredentialFieldProps) {
  const t = useT();
  const hintId = field.hint ? field.id + '-hint' : undefined;
  const input = { id: field.id, name: field.name, maxLength: field.maxLength, required: field.required, disabled: field.busy,
    spellCheck: false, 'aria-describedby': hintId, 'data-private': !field.nonSecret || undefined, 'data-agent-private': !field.nonSecret || undefined };
  return <div className="credential-field">
    <label htmlFor={field.id}>{field.label}</label>
    {field.inputType === 'password'
      ? <SecretInput {...input} label={field.label} autoComplete="new-password" revealed={masked ? false : undefined} onBlur={onBlur}
          toggleLabels={{ show: t('Show {label}', { label: field.label }), hide: t('Hide {label}', { label: field.label }) }} />
      : <input {...input} type={field.inputType} autoComplete="off" defaultValue={field.defaultValue} />}
    {field.hint && <span id={hintId} className="muted">{field.hint}</span>}
  </div>;
}
