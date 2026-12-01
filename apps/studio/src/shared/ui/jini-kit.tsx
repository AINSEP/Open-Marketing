import type { ComponentProps } from 'react';
import type { UiKit } from '@jini-ai/ui';
import { useOverlayContainer, useSecretReveal } from './jini-kit.hooks.js';

function NativeSecretInput({ label, toggleLabels, toggleAttrs, revealed, onRevealedChange, ...input }: ComponentProps<UiKit['components']['SecretInput']>) {
  const secret = useSecretReveal({ value: input.value, labels: toggleLabels ?? { show: 'Show ' + label, hide: 'Hide ' + label } }, { revealed, onRevealedChange });
  return <span className="jini-secret">
    <input {...input} type={secret.inputType} data-private="true" data-agent-private="true" />
    {(revealed === undefined || onRevealedChange) && <button {...toggleAttrs} type="button" onClick={secret.toggle} disabled={input.disabled}>{secret.toggleLabel}</button>}
  </span>;
}

export const studioJiniKit: UiKit = { components: { SecretInput: NativeSecretInput }, hooks: { useOverlayContainer, useSecretReveal } };
