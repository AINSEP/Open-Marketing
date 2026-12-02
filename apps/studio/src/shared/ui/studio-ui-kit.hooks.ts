import { useEffect, useState } from 'react';
import type { UiKit } from '@jini-ai/ui';

export const useStudioSecretReveal: UiKit['hooks']['useSecretReveal'] = (required, optional) => {
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (required.value === '') setVisible(false);
  }, [required.value]);
  const revealed = required.value !== '' && (optional?.revealed ?? visible);
  const toggle = () => {
    setVisible(!revealed);
    optional?.onRevealedChange?.(!revealed);
  };
  return {
    revealed,
    inputType: revealed ? 'text' : 'password',
    toggleLabel: revealed ? required.labels.hide : required.labels.show,
    toggle,
  };
};
