import { useEffect, useState } from 'react';
import type { UiKit } from '@jini-ai/ui';

export const useSecretReveal: UiKit['hooks']['useSecretReveal'] = (required, optional) => {
  const [shown, setShown] = useState(false);
  const revealed = optional?.revealed ?? (required.value !== '' && shown);
  useEffect(() => { if (required.value === '') setShown(false); }, [required.value]);
  function toggle() {
    if (optional?.revealed === undefined) setShown(!revealed);
    optional?.onRevealedChange?.(!revealed);
  }
  return { revealed, inputType: revealed ? 'text' : 'password', toggleLabel: revealed ? required.labels.hide : required.labels.show, toggle };
};
