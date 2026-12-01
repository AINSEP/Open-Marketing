import { RemixIcon } from '@jini-ai/ui';
import type { UiKit } from '@jini-ai/ui';
import { useSecretReveal } from './StudioUiKit.hooks.js';

type SecretInputProps = React.ComponentProps<UiKit['components']['SecretInput']>;

function StudioSecretInput({ label, value, revealed, onRevealedChange, toggleLabels, toggleAttrs, ...input }: SecretInputProps) {
  const reveal = useSecretReveal({ value, labels: toggleLabels ?? { show: `Show ${label}`, hide: `Hide ${label}` } }, { revealed, onRevealedChange });
  return <span className="jini-secret-input">
    <input {...input} aria-label={input['aria-label'] ?? label} value={value} type={reveal.inputType} autoComplete="new-password" />
    <button {...toggleAttrs} aria-label={reveal.toggleLabel} type="button" onClick={reveal.toggle} disabled={input.disabled}>
      <RemixIcon name={reveal.revealed ? 'eye-off-line' : 'eye-line'} size={16} />
    </button>
  </span>;
}

/** Supply the controls and overlay target expected by Jini 0.7.4. */
export const studioUiKit: UiKit = {
  components: { SecretInput: StudioSecretInput },
  hooks: { useOverlayContainer: () => typeof document === 'undefined' ? null : document.body, useSecretReveal },
};
