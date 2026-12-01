import { useContext } from 'react';
import type { ComponentProps } from 'react';
import { secretControlAttrs } from '@jini-ai/core/agent-handles';
import { RemixIcon } from '@jini-ai/ui';
import type { UiKit } from '@jini-ai/ui';

import { StudioOverlayHost, useSecretReveal } from './jini-kit.hooks.js';

function SecretInput({ label, toggleLabels, toggleAttrs, revealed, onRevealedChange, ...input }: ComponentProps<UiKit['components']['SecretInput']>) {
  const reveal = useSecretReveal({ value: input.value, labels: toggleLabels ?? { show: 'Show ' + label, hide: 'Hide ' + label } }, { revealed, onRevealedChange });
  return <span className="jini-secret">
    <input aria-label={label} {...secretControlAttrs({ attrs: input })} type={reveal.inputType} autoComplete="new-password" spellCheck={false} />
    <button {...secretControlAttrs({ attrs: toggleAttrs ?? {} })} type="button" className="jini-secret-toggle" disabled={input.disabled} aria-label={reveal.toggleLabel} title={reveal.toggleLabel} onClick={reveal.toggle}>
      <RemixIcon name={reveal.revealed ? 'eye-off-line' : 'eye-line'} size={18} />
    </button>
  </span>;
}

export const studioJiniKit: UiKit = {
  components: { SecretInput },
  hooks: { useOverlayContainer: () => useContext(StudioOverlayHost), useSecretReveal },
};
