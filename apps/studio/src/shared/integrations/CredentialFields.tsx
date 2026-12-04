import { SecretInput } from '@jini-ai/ui/react-kit';
import { useT } from '@jini-ai/ui';
import type { FocusEventHandler, InputHTMLAttributes } from 'react';
import { useCredentialSecret } from './credential-fields.hooks.js';
import type { cardFields } from './credential-form.js';

type Field = ReturnType<typeof cardFields>[number];
type Options = { masked?: boolean; onBlur?: FocusEventHandler<HTMLInputElement> };

/** Keep manifest constraints native and the entire field subtree private. */
export function CredentialFields({ fields, ...options }: Options & { fields: readonly Field[] }) {
  return <>{fields.map(renderField.bind(null, options))}</>;
}

function renderField(options: Options, field: Field) {
  const hintId = field.hint ? field.id + '-hint' : undefined;
  const input = { id: field.id, name: field.name, maxLength: field.maxLength, required: field.required,
    disabled: field.busy, spellCheck: false, 'aria-describedby': hintId, className: 'jini-input' };
  return <div key={field.id} className="credential-field" data-agent-private="true">
    <label htmlFor={field.id}>{field.label}</label>
    {field.inputType === 'password'
      ? <CredentialSecret input={input} label={field.label} {...options} />
      : <input {...input} type={field.inputType} autoComplete="off" />}
    {field.hint && <span id={hintId} className="muted">{field.hint}</span>}
  </div>;
}

function CredentialSecret({ input, label, masked, onBlur }: Options & { input: InputHTMLAttributes<HTMLInputElement>; label: string }) {
  const t = useT();
  const secret = useCredentialSecret();
  return <SecretInput {...input} {...secret} label={label} autoComplete="new-password" data-private="true"
    revealed={masked ? false : undefined} onBlur={onBlur}
    toggleLabels={{ show: t('Show {label}', { label }), hide: t('Hide {label}', { label }) }} />;
}
