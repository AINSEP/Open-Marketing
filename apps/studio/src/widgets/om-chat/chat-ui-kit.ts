import type { KitSecretInputProps, UiKit } from '@jini-ai/ui/react-kit';
import { secretControlAttrs } from '@jini-ai/core/agent-handles';
import { createElement, useEffect, useState } from 'react';

const useSecretReveal: UiKit['hooks']['useSecretReveal'] = ({ value, labels }, options) => {
  const [local, setLocal] = useState(false);
  const revealed = value !== '' && (options?.revealed ?? local);
  useEffect(() => { if (value === '') setLocal(false); }, [value]);
  function toggle() {
    if (options?.revealed === undefined) setLocal(!revealed);
    options?.onRevealedChange?.(!revealed);
  }
  return { revealed, toggle, inputType: revealed ? 'text' : 'password', toggleLabel: revealed ? labels.hide : labels.show };
};

function StudioSecretInput({ label, toggleLabels, toggleAttrs, revealed, onRevealedChange, ...input }: KitSecretInputProps) {
  const reveal = useSecretReveal({ value: input.value, labels: toggleLabels ?? { show: 'Show ' + label, hide: 'Hide ' + label } }, { revealed, onRevealedChange });
  return createElement('span', { className: 'jini-secret' },
    createElement('input', { ...secretControlAttrs({ attrs: input }), type: reveal.inputType, 'aria-label': label, autoComplete: 'new-password', spellCheck: false }),
    createElement('button', { ...secretControlAttrs({ attrs: toggleAttrs ?? {} }), type: 'button', className: 'jini-secret-toggle',
      onClick: reveal.toggle, disabled: input.disabled }, reveal.toggleLabel));
}

/** Jini 0.7.4 asks the host for the runtime picker's portal and the kit's native controls. */
export function createChatUiKit({ doc }: { doc?: Document }): UiKit {
  return {
    components: { SecretInput: StudioSecretInput },
    hooks: {
      useOverlayContainer: () => doc?.body ?? (typeof document === 'undefined' ? null : document.body),
      useSecretReveal,
    },
  };
}
