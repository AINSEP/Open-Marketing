import { useLayoutEffect, useRef, type FormEvent } from 'react';

/** Native dialogs own the focus trap and restore focus when closed. */
export function useModalDialog(required: { open: boolean; close?: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!dialog || !required.open) return;
    dialog.showModal?.();
    return () => { if (dialog.open) dialog.close?.(); };
  }, [required.open]);
  const cancel = (event: FormEvent<HTMLDialogElement>): void => { event.preventDefault(); required.close?.(); };
  return { ref, cancel, close: required.close };
}
