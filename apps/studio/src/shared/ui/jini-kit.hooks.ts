import { createContext, useEffect, useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';
import type { UiKit } from '@jini-ai/ui';

export const StudioOverlayHost = createContext<HTMLElement | null>(null);

/** Anchor popovers to the document that owns the chat, including when Studio is embedded. */
export function useStudioOverlay({ anchor }: { anchor: RefObject<HTMLElement | null> }): HTMLElement | null {
  const [overlay, setOverlay] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => { setOverlay(anchor.current?.ownerDocument.body ?? null); }, [anchor]);
  return overlay;
}

export const useSecretReveal: UiKit['hooks']['useSecretReveal'] = ({ value, labels }, options = {}) => {
  const [shown, setShown] = useState(false);
  useEffect(() => { if (value === '') setShown(false); }, [value]);
  const revealed = value !== '' && (options.revealed ?? shown);
  const toggle = () => {
    setShown(!revealed);
    options.onRevealedChange?.(!revealed);
  };
  return { revealed, inputType: revealed ? 'text' : 'password', toggleLabel: revealed ? labels.hide : labels.show, toggle };
};
