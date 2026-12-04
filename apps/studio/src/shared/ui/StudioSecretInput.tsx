import { secretControlAttrs } from '@jini-ai/core/agent-handles';
import { RemixIcon, useT, type UiKit } from '@jini-ai/ui';
import type { ComponentProps } from 'react';
import { useSecretInputReset, useStudioSecretReveal } from './studio-ui-kit.hooks.js';

type Props = ComponentProps<UiKit['components']['SecretInput']>;

export function StudioSecretInput({ label, toggleLabels, toggleAttrs, revealed, onRevealedChange, ref, ...input }: Props) {
  const t = useT();
  const visibility = useStudioSecretReveal(
    { value: input.value, labels: toggleLabels ?? { show: t('Show {label}', { label }), hide: t('Hide {label}', { label }) } },
    { revealed, onRevealedChange },
  );
  const inputRef = useSecretInputReset({ ref, hide: visibility.hide });
  return <span className="jini-secret">
    <input {...secretControlAttrs({ attrs: input })} data-agent-private="true" ref={inputRef} aria-label={input['aria-label'] ?? label} type={visibility.inputType} autoComplete={input.autoComplete ?? 'new-password'} spellCheck={false} />
    <button {...secretControlAttrs({ attrs: toggleAttrs ?? {} })} data-agent-private="true" type="button" className="jini-secret-toggle"
      aria-label={visibility.toggleLabel} title={visibility.toggleLabel} disabled={input.disabled} onClick={visibility.toggle}>
      <RemixIcon name={visibility.revealed ? 'eye-off-line' : 'eye-line'} size={18} />
    </button>
  </span>;
}
