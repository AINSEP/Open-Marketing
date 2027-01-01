import { useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import type { RefObject } from 'react';
import type { useChatPane } from '@jini-ai/chat/react';
import { useComposerVoiceInput } from '@jini-ai/voice/react';
import type { ChatPaneProps } from '@jini-ai/chat/react/chat-pane';
import type { ChatState } from '../../features/chat-run/index.js';
import { chatAttachmentsSchema, chatMaxImages, idSchema, mayHoldToken } from '@open-marketing/contracts';
import { isSafeUiValue, type StudioRuntime } from '../../shared/api/index.js';
import { z } from 'zod';

// Jini's activity callback reports run startup. The rendered queue identifies pending follow-ups.
export const queuedMessageSelector = '[data-testid="chat-pane-queued"]';

/** Retain safe unsent text while the dock is closed.
 * History resets get a separate slot; token-shaped text is discarded before retention.
 */
export function useDockDraft(required: { state: ChatState; open: boolean; toggle(): void; panelRef: RefObject<HTMLElement | null>; prefill?: { text: string }; focusRequest?: number; available: boolean }) {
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

/** A route focus request waits for the workspace to load: before that the composer is disabled and boot
 * history still replaces it. */
function useComposerFocus({ focusRequest, open, panelRef, available }: { focusRequest?: number; open: boolean; panelRef: RefObject<HTMLElement | null>; available: boolean }) {
  const used = useRef(0);
  useEffect(() => {
    if (!open || !available || !focusRequest || used.current === focusRequest) return;
    const composer = panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input');
    if (!composer) return;
    composer.focus();
    used.current = focusRequest;
  }, [focusRequest, open, available, panelRef]);
}

/** Jini publishes its composer handle after mount. Each shortcut appends once to the editable draft.
 * The pane is keyed by the transcript, which boot hydration and history restore replace, so a shortcut
 * pressed before the workspace loads is held until then instead of being written into a doomed composer. */
function useDraftPrefill({ prefill, open, handle, panelRef, key, available }: {
  prefill?: { text: string }; open: boolean; available: boolean; handle: NonNullable<ChatPaneProps['composerHandle']>;
  panelRef: RefObject<HTMLElement | null>; key: string;
}) {
  const used = useRef<typeof prefill>(undefined);
  useEffect(() => {
    if (!open || !available || !prefill || used.current === prefill || !handle.current) return;
    used.current = prefill;
    if (prefill.text) handle.current.insertText(prefill.text);
    panelRef.current?.querySelector<HTMLTextAreaElement>('textarea.jini-composer-input')?.focus();
  }, [prefill, open, available, handle, panelRef, key]);
}
function safeDraft(required: { value: string }): boolean {
  return !mayHoldToken({ text: required.value }) && isSafeUiValue({ value: required.value, maxCharacters: 65536 });
}

type DraftStorage = NonNullable<StudioRuntime['draftStorage']>;
type SetDraft = ReturnType<typeof useChatPane>['composer']['setDraft'];
const draftKey = 'om.chat-draft.v2';
const legacyDraftKey = 'om.chat-draft.v1';
const pendingSlot = 'pending';
const chatPrefix = 'chat:';
const maxDrafts = 20;
const maxDraftLength = 65536;
// JSON can encode each UTF-16 code unit as a six-character escape.
const maxEncodedDraftLength = 6 * (maxDraftLength + 256) + 64;
const legacyDraftSchema = z.strictObject({ conversationId: idSchema, text: z.string().max(maxDraftLength) });
const storedDraftsSchema = z.strictObject({ drafts: z.record(z.string(), z.unknown()) });

function draftSlot({ conversationId }: { conversationId: string | null }): string | undefined {
  if (conversationId === null) return pendingSlot;
  return idSchema.safeParse(conversationId).success ? chatPrefix + conversationId : undefined;
}

function storedSlotIsValid({ slot }: { slot: string }): boolean {
  return slot === pendingSlot || (slot.startsWith(chatPrefix) && idSchema.safeParse(slot.slice(chatPrefix.length)).success);
}

function readDraftJson({ storage, key, limit }: { storage: DraftStorage; key: string; limit: number }): unknown {
  const raw = storage.getItem(key);
  if (!raw || raw.length > limit) return undefined;
  try { return JSON.parse(raw); }
  catch { /* Invalid drafts cannot be restored into the composer. */ return undefined; }
}

function readDrafts({ storage }: { storage: DraftStorage }): Record<string, string> {
  const parsed = storedDraftsSchema.safeParse(readDraftJson({ storage, key: draftKey, limit: maxDrafts * maxEncodedDraftLength }));
  const drafts: Record<string, string> = {};
  for (const [slot, text] of Object.entries(parsed.data?.drafts ?? {})) {
    if (storedSlotIsValid({ slot }) && typeof text === 'string' && text && safeDraft({ value: text })) drafts[slot] = text;
  }
  return migrateLegacyDraft({ storage, drafts });
}

function migrateLegacyDraft({ storage, drafts }: { storage: DraftStorage; drafts: Record<string, string> }): Record<string, string> {
  const legacy = legacyDraftSchema.safeParse(readDraftJson({ storage, key: legacyDraftKey, limit: maxEncodedDraftLength })).data;
  if (!legacy?.text || !safeDraft({ value: legacy.text })) return drafts;
  drafts[chatPrefix + legacy.conversationId] ??= legacy.text;
  try {
    writeDrafts({ storage, drafts });
    storage.removeItem(legacyDraftKey);
  } catch { /* Restore readable text even when the replacement cannot be persisted. */ }
  return drafts;
}

function writeDrafts({ storage, drafts }: { storage: DraftStorage; drafts: Record<string, string> }) {
  const entries = Object.entries(drafts).slice(-maxDrafts);
  if (!entries.length) { storage.removeItem(draftKey); return; }
  storage.setItem(draftKey, JSON.stringify({ drafts: Object.fromEntries(entries) }));
}

function saveDraft({ storage, drafts, slot, text }: { storage: DraftStorage; drafts: Record<string, string>; slot: string; text: string }) {
  delete drafts[slot]; drafts[slot] = text;
  writeDrafts({ storage, drafts });
}

type DraftVisit = { slot: string; text: string; storage: DraftStorage };

function reattachingText({ slot, text, previous, pending }: {
  slot: string; text: string; previous: DraftVisit | null; pending?: string;
}): string | undefined {
  if (slot === pendingSlot || previous?.slot !== pendingSlot || previous.text !== pending) return undefined;
  return !text || text === pending ? pending : undefined;
}

function restoreReattachedDraft({ storage, drafts, slot, pending, setDraft }: {
  storage: DraftStorage; drafts: Record<string, string>; slot: string; pending: string; setDraft: SetDraft;
}) {
  const own = drafts[slot];
  if (own !== undefined) { setDraft(own); return; }
  setDraft(pending);
  delete drafts[pendingSlot];
  saveDraft({ storage, drafts, slot, text: pending });
}

function syncDraft({ storage, slot, text, previous, setDraft }: {
  storage: DraftStorage; slot: string; text: string; previous: DraftVisit | null; setDraft: SetDraft;
}) {
  const drafts = readDrafts({ storage });
  const pending = reattachingText({ slot, text, previous, pending: drafts[pendingSlot] });
  if (pending !== undefined) { restoreReattachedDraft({ storage, drafts, slot, pending, setDraft }); return; }
  if (text && safeDraft({ value: text })) { saveDraft({ storage, drafts, slot, text }); return; }
  const own = drafts[slot];
  if (own === undefined) return;
  if (previous?.slot !== slot) { setDraft(own); return; }
  delete drafts[slot];
  writeDrafts({ storage, drafts });
}

/** Keep safe drafts per chat and workspace. The unbound slot survives a reload that reattaches a run
 * before its chat ID is known, and moves into that chat once the ID arrives. */
export function useConversationDraft({ storage: host, workspace, conversationId, draft, setDraft, files }: {
  storage?: DraftStorage; workspace?: string; conversationId: string | null; draft: string; setDraft: SetDraft; files?: DraftFiles;
}) {
  const storage = useMemo(() => {
    if (!host || !workspace) return host;
    const suffix = ':' + encodeURIComponent(workspace);
    return {
      getItem: (key: string) => host.getItem(key + suffix),
      setItem: (key: string, value: string) => host.setItem(key + suffix, value),
      removeItem: (key: string) => host.removeItem(key + suffix),
    };
  }, [host, workspace]);
  const last = useRef<DraftVisit | null>(null);
  const slot = draftSlot({ conversationId });
  useDraftFiles({ storage, slot, files });
  useLayoutEffect(() => {
    if (!storage || slot === undefined) return;
    const previous = last.current?.storage === storage ? last.current : null;
    if (previous?.slot === slot && previous.text === draft) return;
    last.current = { slot, text: draft, storage };
    try { syncDraft({ storage, slot, text: draft, previous, setDraft }); }
    catch { /* The mounted composer retains its draft when storage is blocked. */ }
  }, [storage, slot, draft, setDraft]);
}


type Composer = ReturnType<typeof useChatPane>['composer'];
type DraftFiles = Pick<Composer, 'attachments' | 'addAttachment'> & {
  reserve(input: { attachments: Composer['attachments'] }): void;
};
const fileKey = 'om.chat-draft-files.v1';
const fileDrafts = z.record(z.string(), chatAttachmentsSchema);

/** Store only the server references, under the same workspace and chat keys as the text.
 * The server still checks the files on send. No file bytes or browser paths are retained. */
function syncDraftFiles({ storage, slot, files, entering }: {
  storage: DraftStorage; slot: string; files: DraftFiles; entering: boolean;
}) {
  const parsed = fileDrafts.safeParse(readDraftJson({ storage, key: fileKey, limit: maxDrafts * maxEncodedDraftLength }));
  const drafts = parsed.data ?? {};
  if (entering && !files.attachments.length) {
    const attachments = drafts[slot];
    if (!attachments?.length || attachments.filter(file => file.kind === 'image').length > chatMaxImages) return;
    files.reserve({ attachments });
    for (const attachment of attachments) files.addAttachment(attachment);
    return;
  }
  delete drafts[slot];
  const staged = chatAttachmentsSchema.safeParse(files.attachments);
  if (staged.success && staged.data.length && staged.data.every(file => safeDraft({ value: file.name }))) drafts[slot] = staged.data;
  const entries = Object.entries(drafts).slice(-maxDrafts);
  if (entries.length) storage.setItem(fileKey, JSON.stringify(Object.fromEntries(entries)));
  else storage.removeItem(fileKey);
}

function useDraftFiles({ storage, slot, files }: { storage?: DraftStorage; slot?: string; files?: DraftFiles }) {
  const last = useRef<{ storage: DraftStorage; slot: string; attachments: Composer['attachments'] } | null>(null);
  useLayoutEffect(() => {
    if (!storage || !slot || !files) return;
    const previous = last.current;
    const entering = previous?.storage !== storage || previous.slot !== slot;
    if (!entering && previous.attachments === files.attachments) return;
    last.current = { storage, slot, attachments: files.attachments };
    try { syncDraftFiles({ storage, slot, files, entering }); }
    catch { /* Storage may be unavailable. Keep the staged files in the mounted composer. */ }
  }, [storage, slot, files]);
}
