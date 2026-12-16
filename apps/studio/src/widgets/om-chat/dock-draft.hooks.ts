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
const draftKey = 'om.chat-draft.v2';
const legacyDraftKey = 'om.chat-draft.v1';
const pendingSlot = 'pending';
const maxDrafts = 20;
const maxDraftLength = 65536;
const legacyDraftSchema = z.strictObject({ conversationId: idSchema, text: z.string().max(maxDraftLength) });
const storedDraftsSchema = z.strictObject({ drafts: z.record(z.string().max(80), z.string().max(maxDraftLength)) });

/** A draft belongs to its chat once known; before that it waits in one tab-scoped slot. */
function draftSlot({ conversationId }: { conversationId: string | null }): string {
  return conversationId ? 'chat:' + conversationId : pendingSlot;
}

function readDrafts({ storage }: { storage: DraftStorage }): Record<string, string> {
  const raw = storage.getItem(draftKey);
  if (raw && raw.length <= maxDrafts * maxDraftLength * 2) {
    const parsed = storedDraftsSchema.safeParse(JSON.parse(raw));
    if (parsed.success) return parsed.data.drafts;
  }
  return migrateLegacyDraft({ storage });
}

function migrateLegacyDraft({ storage }: { storage: DraftStorage }): Record<string, string> {
  const raw = storage.getItem(legacyDraftKey);
  if (!raw) return {};
  storage.removeItem(legacyDraftKey);
  if (raw.length > 66048) return {};
  const legacy = legacyDraftSchema.safeParse(JSON.parse(raw)).data;
  if (!legacy) return {};
  const drafts = { ['chat:' + legacy.conversationId]: legacy.text };
  writeDrafts({ storage, drafts });
  return drafts;
}

function writeDrafts({ storage, drafts }: { storage: DraftStorage; drafts: Record<string, string> }) {
  const entries = Object.entries(drafts).filter(([, text]) => text).slice(-maxDrafts);
  if (!entries.length) { storage.removeItem(draftKey); return; }
  storage.setItem(draftKey, JSON.stringify({ drafts: Object.fromEntries(entries) }));
}

function saveDraft({ storage, drafts, slot, text }: { storage: DraftStorage; drafts: Record<string, string>; slot: string; text: string }) {
  delete drafts[slot]; drafts[slot] = text;
  if (slot !== pendingSlot) delete drafts[pendingSlot];
  writeDrafts({ storage, drafts });
}

function restoreDraft({ storage, drafts, slot, saved, pending, setDraft }: {
  storage: DraftStorage; drafts: Record<string, string>; slot: string; saved: string; pending?: string; setDraft: SetDraft;
}) {
  if (pending !== undefined) { delete drafts[pendingSlot]; drafts[slot] = pending; writeDrafts({ storage, drafts }); }
  setDraft(saved);
}

/** Save one safe draft per chat. An empty composer adopts its pending draft only when the chat ID
 * arrives or the dock mounts, and never deletes a pending draft it did not own.
 */
function syncDraft({ storage, slot, text, restore, adopt, setDraft }: {
  storage: DraftStorage; slot: string; text: string; restore: boolean; adopt: boolean; setDraft: SetDraft;
}) {
  const drafts = readDrafts({ storage });
  if (text && safeDraft({ value: text })) { saveDraft({ storage, drafts, slot, text }); return; }
  const own = drafts[slot];
  const pending = adopt && slot !== pendingSlot ? drafts[pendingSlot] : undefined;
  const saved = own ?? pending;
  if (saved === undefined) return;
  if (restore && safeDraft({ value: saved })) { restoreDraft({ storage, drafts, slot, saved, pending, setDraft }); return; }
  if (own === undefined) return;
  delete drafts[slot];
  writeDrafts({ storage, drafts });
}

/** Keep safe drafts per chat in the tab. The unbound slot survives a reload that reattaches a run
 * before its chat ID is known, and moves into that chat once the ID arrives. */
export function useConversationDraft({ storage, conversationId, draft, setDraft }: {
  storage?: DraftStorage; conversationId: string | null; draft: string; setDraft: SetDraft;
}) {
  const last = useRef<{ slot: string; text: string } | null>(null);
  const slot = draftSlot({ conversationId });
  useLayoutEffect(() => {
    if (!storage) return;
    const previous = last.current;
    if (previous?.slot === slot && previous.text === draft) return;
    last.current = { slot, text: draft };
    const adopt = slot !== pendingSlot && (previous === null || previous.slot === pendingSlot);
    try { syncDraft({ storage, slot, text: draft, restore: previous?.slot !== slot, adopt, setDraft }); }
    catch { /* The mounted composer retains its draft when storage is blocked. */ }
  }, [storage, slot, draft, setDraft]);
}

