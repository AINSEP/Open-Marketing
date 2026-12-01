import { useEffect, useState } from 'react';
import type { UiKit } from '@jini-ai/ui';

/** Jini delegates portal ownership and secret input state to the Studio host. */
export const useOverlayContainer: UiKit['hooks']['useOverlayContainer'] = () => typeof document === 'undefined' ? null : document.body;
export const useSecretReveal: UiKit['hooks']['useSecretReveal'] = ({ value, labels }, options) => {
  const [local, setLocal] = useState(false);
  useEffect(() => { if (value === '') setLocal(false); }, [value]);
  const revealed = options?.revealed ?? local;
  const toggle = (): void => {
    if (options?.revealed === undefined) setLocal(!revealed);
    options?.onRevealedChange?.(!revealed);
  };
  return { revealed, toggle, inputType: revealed ? 'text' : 'password', toggleLabel: revealed ? labels.hide : labels.show };
};
