import type { ReactNode } from 'react';
import { RemixIcon } from '@jini-ai/ui';
import { UiKitProvider } from '@jini-ai/ui/react-kit';
import type { KitSecretInputProps, UiKit } from '@jini-ai/ui/react-kit';
import { secretControlAttrs } from '@jini-ai/core/agent-handles';
import { useSecretReveal } from './studio-ui.hooks.js';

function StudioSecretInput({ label, toggleLabels, toggleAttrs, revealed, onRevealedChange, ...input }: KitSecretInputProps) {
  const reveal = useSecretReveal({ value: input.value, labels: toggleLabels ?? { show: 'Show ' + label, hide: 'Hide ' + label } }, { revealed, onRevealedChange });
  return <span className="jini-secret">
    <input {...secretControlAttrs({ attrs: input })} aria-label={input['aria-label'] ?? label} type={reveal.inputType} autoComplete="new-password" spellCheck={false} />
    <button {...secretControlAttrs({ attrs: toggleAttrs ?? {} })} type="button" className="jini-secret-toggle" aria-label={reveal.toggleLabel} title={reveal.toggleLabel} disabled={input.disabled} onClick={reveal.toggle}>
      <RemixIcon name={reveal.revealed ? 'eye-off' : 'eye'} size={18} />
    </button>
  </span>;
}

const kit: UiKit = {
  components: { SecretInput: StudioSecretInput },
  hooks: { useOverlayContainer: () => typeof document === 'undefined' ? null : document.body, useSecretReveal },
};

/** Studio owns the implementation that Jini's select and credential surfaces render through. */
export function StudioUiProvider({ children }: { children: ReactNode }) {
  return <UiKitProvider kit={kit}>{children}</UiKitProvider>;
}
