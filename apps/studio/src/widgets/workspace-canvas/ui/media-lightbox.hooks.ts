import { createElement, useEffect } from 'react';
import { closeLightboxDialog, Lightbox, useLightbox, type LightboxHookInput, type LightboxProps } from '@jini-ai/ui/admin-widgets';

/** Keep Jini's preview controls. Remove this binding when Lightbox can open modelessly. */
export function MediaLightbox(props: LightboxProps) {
  return createElement(Lightbox, { ...props, useLightboxHook: useModelessLightbox });
}

function useModelessLightbox({ open, onClose, ...input }: LightboxHookInput) {
  // Jini still owns previous/next, backdrop dismissal and button focus on navigation.
  // Do not start its modal lifecycle or its document-wide arrow handler.
  const lightbox = useLightbox({ ...input, open: false, onClose });
  const { dialogRef, closeRef, previous, next } = lightbox;
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (!open) { closeLightboxDialog(dialog); return; }
    if (!dialog.open) dialog.show();
    closeRef.current?.focus({ preventScroll: true });
  }, [open, dialogRef, closeRef]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog || !open) return;
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (event.key === 'Escape') { event.preventDefault(); onClose(); return; }
      if (event.target instanceof HTMLVideoElement) return;
      if (event.key === 'ArrowLeft') { event.preventDefault(); previous(); }
      if (event.key === 'ArrowRight') { event.preventDefault(); next(); }
    };
    dialog.addEventListener('keydown', key);
    return () => dialog.removeEventListener('keydown', key);
  }, [open, dialogRef, onClose, previous, next]);
  return lightbox;
}
