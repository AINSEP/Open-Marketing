/** Media browser state and effects; MediaLibrary.tsx holds markup only. */
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, RefObject } from 'react';
import { useFileDropzone, useI18n } from '@jini-ai/ui';
import { useLightbox } from '@jini-ai/ui/admin-widgets';
import type { ConfirmationCard, MediaDetails, MediaItem, Outcome } from '@open-marketing/contracts';
import { useWatchSurface, type WatchMode } from '../../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

type Copy = Pick<ReturnType<typeof useI18n>, "locale" | "t">;
type MediaApi = NonNullable<StudioApiPort['media']>;
type Status = MediaItem['status'];
export interface MediaLibraryProps { readonly watch?: WatchMode; readonly api: StudioApiPort & { media: MediaApi }; readonly runtime: StudioRuntime }
const trashName = 'om_media_trash';
type TrashCall = Pick<Parameters<NonNullable<StudioApiPort['tool']>>[0], 'runId' | 'frontendSessionId' | 'watchToken'>;
function assetId({ input }: { input: unknown }): string | undefined {
  return input && typeof input === 'object' && 'assetId' in input && typeof input.assetId === 'string' ? input.assetId : undefined;
}
const emptyDetails: MediaDetails = { title: '', alt: '', caption: '', credit: '' };
const originLabels: Record<NonNullable<MediaItem['origin']>, string> = { upload: 'Uploaded', generated: 'Generated', url: 'Imported', 'picked-folder': 'Imported' };

/** Short facts under a picture; only what the record really knows. @example mediaFacts({ item }) */
export function mediaFacts(required: { item: MediaItem }, copy?: Copy): string {
  const { item } = required;
  const numbers = new Intl.NumberFormat(copy?.locale ?? 'en');
  const size = item.width && item.height ? numbers.format(item.width) + ' × ' + numbers.format(item.height) : '';
  const origin = item.origin ? originLabels[item.origin] : '';
  return [size, copy?.t(origin) ?? origin].filter(Boolean).join(' · ');
}
/** Case-insensitive match over the words a person can see. O(n). */
export function matchingMedia(required: { items: readonly MediaItem[]; search: string }): MediaItem[] {
  const term = required.search.trim().toLowerCase();
  return required.items.filter(item => (item.title + ' ' + (item.filename ?? '') + ' ' + item.alt + ' ' + item.caption).toLowerCase().includes(term));
}

/** Both lists stay loaded so a move between Library and Trash shows at once. Late replies are dropped. */
function useMediaLists(required: MediaLibraryProps) {
  const [lists, setLists] = useState<Record<Status, MediaItem[]>>({ active: [], trashed: [] });
  const [cursors, setCursors] = useState<Record<Status, string | null>>({ active: null, trashed: null });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const epoch = useRef(0);
  const load = async (): Promise<void> => {
    const current = ++epoch.current;
    setLoading(true);
    const [active, trashed] = await Promise.all([required.api.media.list({ status: 'active' }), required.api.media.list({ status: 'trashed' })]);
    if (current !== epoch.current) return;
    setLoading(false);
    if (!active.ok || !trashed.ok) { setError('Media could not be loaded. Refresh to try again.'); return; }
    setError('');
    setLists({ active: [...active.value.items], trashed: [...trashed.value.items] });
    setCursors({ active: active.value.cursor, trashed: trashed.value.cursor });
  };
  const more = async (input: { status: Status }): Promise<void> => {
    const cursor = cursors[input.status];
    if (!cursor) return;
    const current = epoch.current;
    const page = await required.api.media.list({ status: input.status, cursor });
    if (current !== epoch.current) return;
    if (!page.ok) { setError('More media could not be loaded.'); return; }
    setLists(previous => ({ ...previous, [input.status]: [...previous[input.status], ...page.value.items] }));
    setCursors(previous => ({ ...previous, [input.status]: page.value.cursor }));
  };
  useEffect(() => { void load(); return () => { epoch.current++; }; }, [required.api.media]);
  return { lists, cursors, loading, error, setError, load, more };
}

/** Native modal open/close follows React state; the browser owns focus and Escape. */
export function useModalDialog(required: { open: boolean; close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (required.open && !dialog.open) dialog.showModal?.();
    if (!required.open && dialog.open) dialog.close?.();
  }, [required.open]);
  const cancel = (event: FormEvent<HTMLDialogElement>): void => { event.preventDefault(); required.close(); };
  return { ref: ref as RefObject<HTMLDialogElement>, cancel, close: required.close };
}

/** One write at a time; each success reloads both lists. Writes are never retried. */
function useMediaWrites(required: { lists: ReturnType<typeof useMediaLists> }) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ message: string; count?: number } | null>(null);
  const lock = useRef(false);
  const write = async (input: { run: () => Promise<Outcome<unknown>>; message: string; count?: number }): Promise<boolean> => {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setNotice(null); required.lists.setError('');
    const result = await input.run();
    lock.current = false; setBusy(false);
    if (!result.ok) { required.lists.setError(result.error.message); return false; }
    setNotice({ message: input.message, count: input.count });
    await required.lists.load();
    return true;
  };
  return { busy, notice, write, setNotice };
}

function useMediaEditor(required: MediaLibraryProps & { write: ReturnType<typeof useMediaWrites>['write'] }) {
  const [item, setItem] = useState<MediaItem | null>(null);
  const [details, setDetails] = useState<MediaDetails>(emptyDetails);
  const open = (input: { item: MediaItem }): void => {
    setItem(input.item);
    setDetails({ title: input.item.title, alt: input.item.alt, caption: input.item.caption, credit: input.item.credit });
  };
  const close = (): void => { setItem(null); };
  const change = (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>): void => {
    const { name, value } = event.currentTarget;
    setDetails(previous => ({ ...previous, [name]: value }));
  };
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (!item) return;
    void required.write({ message: 'Details saved.', run: () => required.api.media.saveDetails({ id: item.id, details }) }).then(saved => { if (saved) close(); });
  };
  return { item, details, open, close, change, submit, dialog: useModalDialog({ open: item !== null, close }) };
}

function useMediaPurge(required: MediaLibraryProps & { write: ReturnType<typeof useMediaWrites>['write'] }) {
  const [item, setItem] = useState<MediaItem | null>(null);
  const close = (): void => { setItem(null); };
  const confirm = (): void => {
    if (!item) return;
    void required.write({ message: 'Deleted forever.', run: () => required.api.media.purge({ id: item.id }) }).then(close);
  };
  return { item, ask: (input: { item: MediaItem }): void => { setItem(input.item); }, close, confirm, dialog: useModalDialog({ open: item !== null, close }) };
}

/** Sequential uploads through the chat attachment route; the first refusal stops the batch. */
async function uploadAll(required: { files: readonly File[]; upload: NonNullable<StudioApiPort['attachments']>['upload']; signal: AbortSignal }): Promise<Outcome<void>> {
  for (const file of required.files) {
    const result = await required.upload({ file, signal: required.signal });
    if (!result.ok) return result;
  }
  return { ok: true, value: undefined };
}

/** Keep Jini's dialog lifecycle and navigation while formatting its counter for Studio's locale. */
export function useLocalizedMediaLightbox(input: Parameters<typeof useLightbox>[0]) {
  const { locale } = useI18n();
  const lightbox = useLightbox(input);
  const numbers = new Intl.NumberFormat(locale);
  const count = input.count ?? 0;
  const counter = count > 1 ? numbers.format((input.index ?? 0) + 1) + ' / ' + numbers.format(count) : '';
  return { ...lightbox, counter };
}

/** Viewer position follows the item, so a reload or filter cannot show the wrong picture. */
function useMediaViewer(required: { items: (input: { id: string }) => readonly MediaItem[] }) {
  const [id, setId] = useState<string | null>(null);
  const items = id ? required.items({ id }) : [];
  const index = items.findIndex(item => item.id === id);
  // Jini Lightbox passes a zero-based index.
  const navigate = (next => { setId(items[next]?.id ?? null); }) satisfies NonNullable<Parameters<typeof useLightbox>[0]['onNavigate']>;
  return { item: items[index] ?? null, index: Math.max(index, 0), count: items.length, open: (input: { id: string }): void => { setId(input.id); }, close: (): void => { setId(null); }, navigate };
}

function useMediaTrash(required: MediaLibraryProps & {
  lists: ReturnType<typeof useMediaLists>; active: readonly MediaItem[];
  working: boolean; dirty: boolean; selected?: string; closeViewer(): void; applied(): Promise<void>;
}) {
  const { api, lists, runtime, watch } = required;
  const [manualCard, setManualCard] = useState<ConfirmationCard | null>(null);
  const [pending, setPending] = useState(false);
  const operation = useRef<string | null>(null);
  const watchedCard = useWatchSurface({ name: trashName, watch, dirty: () => required.dirty,
    screen: () => ({ assetId: required.selected }), prepare: required.closeViewer,
    inspect: ({ call }) => {
      const id = assetId({ input: call.input });
      if (pending || required.working) return;
      return id && required.active.some(item => item.id === id) ? { assetId: id } : null;
    },
  });
  const card = watchedCard ?? manualCard;
  const target = assetId({ input: card?.arguments.input });
  const item = lists.lists.active.find(item => item.id === target);

  async function readTrashCard({ id, cardId }: { id: string; cardId?: string }): Promise<void> {
    if (!cardId) return;
    const found = await api.approvalCard?.({ cardId });
    if (found?.ok && found.value.operationId === id && found.value.cardId === cardId) setManualCard(found.value);
  }

  async function reconcile({ id, watched }: { id: string; watched?: boolean }): Promise<void> {
    const activeWatch = watched ? watch : undefined;
    const result = await api.operation?.({ operationId: id });
    const state = result?.ok && result.value.operationId === id ? result.value : undefined;
    if (!state || state.status === 'unknown') {
      lists.setError('Outcome unresolved. Refresh before another submission.');
      activeWatch?.decided({ operationId: id, status: 'Outcome unknown' });
      return;
    }
    if (state.status === 'pending') {
      if (!watched) await readTrashCard({ id, cardId: state.cardId });
      return;
    }
    operation.current = null; setPending(false); setManualCard(null);
    if (state.status === 'completed') await required.applied();
    activeWatch?.decided({ operationId: id, status: state.status === 'completed' ? 'Applied' : '' });
  }

  async function request(input: { id: string; operationId?: string; continuation?: TrashCall }): Promise<void> {
    if (!api.tool || operation.current) return;
    const id = input.operationId ?? runtime.ids.next({});
    operation.current = id; setPending(true); lists.setError('');
    const result = await api.tool({ ...input.continuation, call: { name: trashName, input: { assetId: input.id }, operationId: id } });
    if (result.ok || input.continuation) await reconcile({ id, watched: !!input.continuation });
    else lists.setError(result.error.message);
  }
  return { card, item, pending,
    trash({ item }: { item: MediaItem }) {
      required.closeViewer();
      if (watch?.watched({ name: trashName })) {
        watch.submit({ name: trashName, value: { assetId: item.id }, work: prepared => request({ id: item.id, ...prepared }) });
        return;
      }
      void request({ id: item.id });
    },
    decided({ recorded }: { recorded: boolean }) {
      if (recorded && card) void reconcile({ id: card.operationId, watched: !!watchedCard });
    },
    refresh() {
      if (operation.current) void reconcile({ id: operation.current });
      else void lists.load();
    },
  };
}

export function useMediaLibrary(required: MediaLibraryProps) {
  const i18n = useI18n();
  const lists = useMediaLists(required);
  const { busy, notice, write, setNotice } = useMediaWrites({ lists });
  const editor = useMediaEditor({ ...required, write });
  const purge = useMediaPurge({ ...required, write });
  const [search, setSearch] = useState('');
  const visible = { active: matchingMedia({ items: lists.lists.active, search }), trashed: matchingMedia({ items: lists.lists.trashed, search }) };
  const viewer = useMediaViewer({ items: ({ id }) => visible.active.some(item => item.id === id) ? visible.active : visible.trashed });
  const review = useMediaTrash({ ...required, lists, active: visible.active, working: busy || lists.loading,
    dirty: !!editor.item || !!purge.item, selected: viewer.item?.id, closeViewer: viewer.close, applied: async () => {
      setNotice({ message: 'Moved to trash.' }); await lists.load();
    } });
  const upload = ({ files }: { files: File[] }): void => {
    const attachments = required.api.attachments;
    if (!attachments || !files.length) return;
    void write({ message: files.length === 1 ? 'Uploaded {count} image.' : 'Uploaded {count} images.', count: files.length, run: () => uploadAll({ files, upload: attachments.upload, signal: required.runtime.abort().signal }) });
  };
  const drop = useFileDropzone({ onFiles: files => upload({ files }) });
  const choose = (event: ChangeEvent<HTMLInputElement>): void => { upload({ files: Array.from(event.currentTarget.files ?? []) }); event.currentTarget.value = ''; };
  const restore = (input: { item: MediaItem }): void => { viewer.close(); void write({ message: 'Restored.', run: () => required.api.media.restore({ id: input.item.id }) }); };
  const askPurge = (input: { item: MediaItem }): void => { viewer.close(); purge.ask(input); };
  const edit = (input: { item: MediaItem }): void => { viewer.close(); editor.open(input); };
  const row = (item: MediaItem) => ({ item, facts: mediaFacts({ item }, i18n), url: required.api.media.contentUrl({ id: item.id }), busy,
    open: (): void => { viewer.open({ id: item.id }); }, edit: (): void => { edit({ item }); }, trash: (): void => { review.trash({ item }); }, trashDisabled: busy || review.pending || !!review.card || !required.api.tool,
    restore: (): void => { restore({ item }); }, purge: (): void => { askPurge({ item }); } });
  return { busy, loading: lists.loading, error: lists.error && i18n.t(lists.error), notice: mediaNotice({ notice, ...i18n }), search, drop, choose, editor, purge, review,
    canUpload: Boolean(required.api.attachments),
    changeSearch: (event: ChangeEvent<HTMLInputElement>): void => { setSearch(event.currentTarget.value); },
    refresh: review.refresh,
    rows: { active: visible.active.map(row), trashed: visible.trashed.map(row) },
    totals: { active: lists.lists.active.length, trashed: lists.lists.trashed.length },
    more: { active: lists.cursors.active ? (): void => { void lists.more({ status: 'active' }); } : null, trashed: lists.cursors.trashed ? (): void => { void lists.more({ status: 'trashed' }); } : null },
    viewer: { ...viewer, row: viewer.item ? row(viewer.item) : null },
  };
}
function mediaNotice({ notice, locale, t }: Copy & { notice: ReturnType<typeof useMediaWrites>['notice'] }) {
  if (!notice) return '';
  const vars = notice.count === undefined ? undefined : { count: new Intl.NumberFormat(locale).format(notice.count) };
  return t(notice.message, vars);
}

export type MediaLibraryModel = ReturnType<typeof useMediaLibrary>;
export type MediaRow = MediaLibraryModel['rows']['active'][number];
