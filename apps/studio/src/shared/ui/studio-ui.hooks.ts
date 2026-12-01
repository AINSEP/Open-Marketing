import { useEffect, useRef, useState } from 'react';
import type { UiKit } from '@jini-ai/ui/react-kit';

/** Mask secrets by default and after a cleared value. The caller may own the reveal state. */
export const useSecretReveal: UiKit['hooks']['useSecretReveal'] = ({ value, labels }, options) => {
  const [shown, setShown] = useState(false);
  const wasEmpty = useRef(value === '');
  const revealed = options?.revealed ?? shown;
  const report = options?.onRevealedChange;
  useEffect(() => {
    const cleared = value === '' && !wasEmpty.current;
    wasEmpty.current = value === '';
    if (!cleared || !revealed) return;
    if (options?.revealed === undefined) setShown(false);
    report?.(false);
  }, [value, revealed, options?.revealed, report]);
  const toggle = () => {
    if (options?.revealed === undefined) setShown(!revealed);
    report?.(!revealed);
  };
  return { revealed, inputType: revealed ? 'text' : 'password', toggleLabel: revealed ? labels.hide : labels.show, toggle };
};
