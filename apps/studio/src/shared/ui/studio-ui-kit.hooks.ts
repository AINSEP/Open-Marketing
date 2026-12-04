import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import type { UiKit } from '@jini-ai/ui';

export const useStudioSecretReveal = (...[required, optional]: Parameters<UiKit['hooks']['useSecretReveal']>) => {
  const [visible, setVisible] = useState(false);
  const hide = useCallback(() => setVisible(false), []);
  useEffect(() => {
    if (required.value === '') hide();
  }, [required.value, hide]);
  const revealed = required.value !== '' && (optional?.revealed ?? visible);
  const toggle = () => {
    if (optional?.revealed === undefined) setVisible(!revealed);
    optional?.onRevealedChange?.(!revealed);
  };
  return {
    revealed,
    inputType: revealed ? 'text' : 'password',
    toggleLabel: revealed ? required.labels.hide : required.labels.show,
    toggle,
    hide,
  } as const;
};

/** An uncontrolled password resets its DOM value and the local reveal state together. */
export function useSecretInputReset({ ref, hide }: { ref?: Ref<HTMLInputElement>; hide(): void }) {
  const input = useRef<HTMLInputElement>(null);
  useImperativeHandle(ref, () => input.current!, []);
  useEffect(() => {
    const form = input.current?.form;
    form?.addEventListener('reset', hide);
    return () => form?.removeEventListener('reset', hide);
  }, [hide]);
  return input;
}
