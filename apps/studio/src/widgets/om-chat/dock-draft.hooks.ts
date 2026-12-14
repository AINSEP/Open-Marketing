import { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import type { RefObject } from 'react';
import type { useChatPane } from '@jini-ai/chat/react';
import { useComposerVoiceInput } from '@jini-ai/voice/react';
import type { ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import type { ChatState } from '../../features/chat-run/index.js';
import { idSchema, mayHoldToken } from '@open-marketing/contracts';
import { isSafeUiValue, type StudioRuntime } from '../../shared/api/index.js';
import { z } from 'zod';

// Jini's activity callback reports run startup. The rendered queue identifies pending follow-ups.
export const queuedMessageSelector = '[data-testid="chat-pane-queued"]';

/** Retain safe unsent text while the dock is closed.
 * History resets get a separate slot; token-shaped text is discarded before retention.
 */
export function useDockDraft(required: { state: ChatState; open: boolean; toggle(): void; panelRef: RefObject<HTMLElement | null>; prefill?: { text: string }; focusRequest?: number }) {
  const saved = useRef<{ key: string; text: string } | null>(null);
  const voice = useComposerVoiceInput<NonNullable<NonNullable<ChatPaneProps['composerHandle']>['current']>>();
  const handle = voice.composerHandle;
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
  useComposerFocus(required);
  const toggle = (): void => {
    if (required.open) {
      const value = required.panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input')?.value ?? '';
      saved.current = safeDraft({ value }) ? { key, text: value } : null;
    }
    required.toggle();
  };
  return { text, handle, voice, toggle, hasInput };
}

/** A route focus request waits for the shared dock's composer to mount. */
function useComposerFocus({ focusRequest, open, panelRef }: { focusRequest?: number; open: boolean; panelRef: RefObject<HTMLElement | null> }) {
  const used = useRef(0);
  useEffect(() => {
    if (!open || !focusRequest || used.current === focusRequest) return;
    const composer = panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input');
    if (!composer) return;
    composer.focus();
    used.current = focusRequest;
  }, [focusRequest, open, panelRef]);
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
    if (prefill.text) handle.current.insertText(prefill.text);
    panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input')?.focus();
  }, [prefill, open, handle, panelRef, key]);
}
function safeDraft(required: { value: string }): boolean {
  return !mayHoldToken({ text: required.value }) && isSafeUiValue({ value: required.value, maxCharacters: 65536 });
}

type DraftStorage = NonNullable<StudioRuntime['draftStorage']>;
type SetDraft = ReturnType<typeof useChatPane>['composer']['setDraft'];
const draftKey = 'om.chat-draft.v1';
const draftSchema = z.strictObject({ conversationId: idSchema, text: z.string().max(65536) });

function readDraft({ storage }: { storage: DraftStorage }) {
  const raw = storage.getItem(draftKey);
  if (!raw || raw.length > 66048) return undefined;
  return draftSchema.safeParse(JSON.parse(raw)).data;
}

function syncDraft({ storage, conversationId, text, restore, setDraft }: {
  storage: DraftStorage; conversationId: string; text: string; restore: boolean; setDraft: SetDraft;
}) {
  if (text && safeDraft({ value: text })) {
    storage.setItem(draftKey, JSON.stringify({ conversationId, text }));
    return;
  }
  const saved = readDraft({ storage });
  if (saved?.conversationId !== conversationId) return;
  if (restore && !text && safeDraft({ value: saved.text })) setDraft(saved.text);
  else storage.removeItem(draftKey);
}

/** Keep one safe draft in the tab and restore it only after the server confirms its chat ID. */
export function useConversationDraft({ storage, conversationId, draft, setDraft }: {
  storage?: DraftStorage; conversationId: string | null; draft: string; setDraft: SetDraft;
}) {
  const last = useRef<{ conversationId: string; text: string } | null>(null);
  useLayoutEffect(() => {
    if (!storage || !conversationId) return;
    const previous = last.current;
    if (previous?.conversationId === conversationId && previous.text === draft) return;
    last.current = { conversationId, text: draft };
    try { syncDraft({ storage, conversationId, text: draft, restore: previous?.conversationId !== conversationId, setDraft }); }
    catch { /* The mounted composer retains its draft when storage is blocked. */ }
  }, [storage, conversationId, draft, setDraft]);
}

