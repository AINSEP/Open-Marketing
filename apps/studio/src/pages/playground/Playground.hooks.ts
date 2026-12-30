import { useCallback, useRef } from 'react';
import type { RefCallback } from 'react';
import { setPlaygroundRenderTarget } from '@jini-ai/admin/shell/lib/playground-render-target-bus';
import { useT } from '@jini-ai/ui';
import type { AssistantSettingsStatus } from '@open-marketing/contracts';
import { watchTableWidths } from './table-fit.rules.js';

/** Only a loaded status counts; while it is unknown nothing extra is said. */
export function aiMissing({ settings }: { settings?: AssistantSettingsStatus | null }): boolean {
  return Boolean(settings) && !(settings!.ready && settings!.settings.mode !== 'sandbox');
}

/** The callback ref mirrors Tovu's attach/detach lifecycle. Only the dock draws into this node. */
export function usePlaygroundCanvas(): { register: RefCallback<HTMLDivElement>; clear: () => void } {
  const target = useRef<HTMLDivElement | null>(null);
  const unwatch = useRef<(() => void) | null>(null);
  const register = useCallback<RefCallback<HTMLDivElement>>(node => {
    target.current = node;
    unwatch.current?.();
    unwatch.current = node ? watchTableWidths({ root: node }) : null;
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

/** The empty board's starter drafts a concrete request in the owner's language; the owner still presses Send. */
export function usePlaygroundStarter({ onPrompt }: { onPrompt: (input: { text: string }) => void }): () => void {
  const t = useT();
  return useCallback(() => { onPrompt({ text: t('Draw a chart of my marketing results from the last 30 days.') }); }, [onPrompt, t]);
}
