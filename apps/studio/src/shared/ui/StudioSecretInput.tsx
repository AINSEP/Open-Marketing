import { secretControlAttrs } from '@jini-ai/core/agent-handles';
import { RemixIcon, type UiKit } from '@jini-ai/ui';
import type { ComponentProps } from 'react';
import { useStudioSecretReveal } from './studio-ui-kit.hooks.js';

type Props = ComponentProps<UiKit['components']['SecretInput']>;

export function StudioSecretInput({ label, toggleLabels, toggleAttrs, revealed, onRevealedChange, ref, ...input }: Props) {
  const visibility = useStudioSecretReveal(
    { value: input.value, labels: toggleLabels ?? { show: 'Show ' + label, hide: 'Hide ' + label } },
    { revealed, onRevealedChange },
  );
  return <span className="jini-secret">
    <input {...secretControlAttrs({ attrs: input })} ref={ref} type={visibility.inputType} spellCheck={false} />
    <button {...secretControlAttrs({ attrs: toggleAttrs ?? {} })} type="button" className="jini-secret-toggle"
      aria-label={visibility.toggleLabel} title={visibility.toggleLabel} disabled={input.disabled} onClick={visibility.toggle}>
      <RemixIcon name={visibility.revealed ? 'eye-off-line' : 'eye-line'} size={18} />
    </button>
  </span>;
}
