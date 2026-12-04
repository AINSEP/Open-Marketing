import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { RefCallback, RefObject } from 'react';
import type { ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import type { ChatState } from '../../features/chat-run/index.js';
import { mayHoldToken } from '@open-marketing/contracts';
import { isSafeUiValue } from '../../shared/api/index.js';

// Jini's activity callback reports run startup. The rendered queue identifies pending follow-ups.
export const queuedMessageSelector = '[data-testid="chat-pane-queued"]';

/** Retain safe unsent text only while the dock is closed. No browser or Jini draft storage.
 * History resets get a separate slot; token-shaped text is discarded before retention.
 */
export function useDockDraft(required: { state: ChatState; open: boolean; toggle(): void; panelRef: RefObject<HTMLElement | null>; prefill?: { text: string } }) {
  const saved = useRef<{ key: string; text: string } | null>(null);
  const handle = useRef<NonNullable<ChatPaneProps['composerHandle']>['current']>(null);
  const key = required.state.conversationId ?? 'new:' + required.state.transcriptVersion;
  const text = saved.current?.key === key ? saved.current.text : '';
  const hasInput = useCallback(() => {
    const panel = required.panelRef.current;
    const draft = saved.current?.key === key ? saved.current.text : '';
    return Boolean(draft || panel?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input')?.value
      || panel?.querySelector('[data-testid="composer-attachment-tray"] [data-attachment-kind], ' + queuedMessageSelector));
  }, [key, required.panelRef]);
  useLayoutEffect(() => {
    if (!required.open || !text) return;
    const composer = required.panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input');
    if (composer?.value === '') handle.current?.insertText(text);
    saved.current = null;
  }, [required.open, key, text, required.panelRef]);
  useDraftPrefill({ ...required, handle, key });
  const toggle = (): void => {
    if (required.open) {
      const value = required.panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input')?.value ?? '';
      saved.current = safeDraft({ value }) ? { key, text: value } : null;
    }
    required.toggle();
  };
  return { text, handle, toggle, hasInput };
}

/** Jini publishes its composer handle after mount. Each shortcut appends once to the editable draft. */
function useDraftPrefill({ prefill, open, handle, panelRef, key }: {
  prefill?: { text: string }; open: boolean; handle: NonNullable<ChatPaneProps['composerHandle']>;
  panelRef: RefObject<HTMLElement | null>; key: string;
}) {
  const used = useRef<typeof prefill>(undefined);
  useEffect(() => {
    if (!open || !prefill || used.current === prefill || !handle.current) return;
    used.current = prefill;
    handle.current.insertText(prefill.text);
    panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input')?.focus();
  }, [prefill, open, handle, panelRef, key]);
}
function safeDraft(required: { value: string }): boolean {
  return !mayHoldToken({ text: required.value }) && isSafeUiValue({ value: required.value, maxCharacters: 65536 });
}

/** Native ref callback ABI. The fallback editor exists only after an Overview shortcut. */
export const focusShortcutDraft: RefCallback<HTMLTextAreaElement> = field => {
  field?.focus();
};
