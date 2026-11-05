import type { RefObject } from 'react';
import { useHeaderActionsMenu } from '@jini-ai/ui';

/** Jini still owns the file input, uploads, previews and removal; this menu only opens its picker.
 * Remove when Jini's attachment-only composer can display its native discovery dropdown.
 */
export function useChatAttachments(required: { panelRef: RefObject<HTMLElement | null> }) {
  const menu = useHeaderActionsMenu([]);
  const pick = (): void => {
    menu.close();
    required.panelRef.current?.querySelector<HTMLInputElement>('[data-testid="composer-attachment-input"]')?.click();
  };
  return { ...menu, pick };
}
