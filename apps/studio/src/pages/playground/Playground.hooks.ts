import { useCallback, useRef } from 'react';
import type { RefCallback } from 'react';
import { setPlaygroundRenderTarget } from '@jini-ai/admin/shell/lib/playground-render-target-bus';

/** The callback ref mirrors Tovu's attach/detach lifecycle. Only the dock draws into this node. */
export function usePlaygroundCanvas(): { register: RefCallback<HTMLDivElement>; clear: () => void } {
  const target = useRef<HTMLDivElement | null>(null);
  const register = useCallback<RefCallback<HTMLDivElement>>(node => {
    target.current = node;
    setPlaygroundRenderTarget({ node });
  }, []);
  // Jini owns the drawn surfaces; its corner control is the only supported removal path.
  const clear = useCallback(() => {
    const node = target.current;
    if (!node) return;
    for (const dismiss of Array.from(node.querySelectorAll<HTMLButtonElement>('.playground-drawn-surface-dismiss'))) dismiss.click();
  }, []);
  return { register, clear };
}
