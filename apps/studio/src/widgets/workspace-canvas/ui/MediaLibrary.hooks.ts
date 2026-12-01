/** Media browser state and effects; MediaLibrary.tsx holds markup only. */
import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, RefObject } from 'react';
import { useFileDropzone } from '@jini-ai/ui';
import type { LightboxProps } from '@jini-ai/ui/admin-widgets';
import type { MediaDetails, MediaItem, Outcome } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

type MediaApi = NonNullable<StudioApiPort['media']>;
type Status = MediaItem['status'];
export interface MediaLibraryProps { readonly api: StudioApiPort & { media: MediaApi }; readonly runtime: StudioRuntime }
const emptyDetails: MediaDetails = { title: '', alt: '', caption: '', credit: '' };
const originLabels: Record<NonNullable<MediaItem['origin']>, string> = { upload: 'Uploaded', generated: 'Generated', url: 'Imported', 'picked-folder': 'Imported' };

/** Short facts under a picture; only what the record really knows. @example mediaFacts({ item }) */
export function mediaFacts(required: { item: MediaItem }): string {
  const { item } = required;
  const size = item.width && item.height ? item.width + ' × ' + item.height : '';
  return [size, item.origin ? originLabels[item.origin] : ''].filter(Boolean).join(' · ');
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
  const [notice, setNotice] = useState('');
  const lock = useRef(false);
  const write = async (input: { run: () => Promise<Outcome<unknown>>; message: string }): Promise<boolean> => {
    if (lock.current) return false;
    lock.current = true; setBusy(true); setNotice(''); required.lists.setError('');
    const result = await input.run();
    lock.current = false; setBusy(false);
    if (!result.ok) { required.lists.setError(result.error.message); return false; }
    setNotice(input.message);
    await required.lists.load();
    return true;
  };
  return { busy, notice, write };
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

/** Viewer position follows the item, so a reload or filter cannot show the wrong picture. */
function useMediaViewer(required: { active: readonly MediaItem[]; trashed: readonly MediaItem[] }) {
  const [id, setId] = useState<string | null>(null);
  const items = id ? required.active.some(item => item.id === id) ? required.active : required.trashed : [];
  const index = items.findIndex(item => item.id === id);
  const navigate: NonNullable<LightboxProps['onNavigate']> = next => { setId(items[next]?.id ?? null); };
  return { item: items[index] ?? null, index: Math.max(index, 0), count: items.length, open: (input: { id: string }): void => { setId(input.id); }, close: (): void => { setId(null); }, navigate };
}

export function useMediaLibrary(required: MediaLibraryProps) {
  const lists = useMediaLists(required);
  const { busy, notice, write } = useMediaWrites({ lists });
  const editor = useMediaEditor({ ...required, write });
  const purge = useMediaPurge({ ...required, write });
  const [search, setSearch] = useState('');
  const visible = { active: matchingMedia({ items: lists.lists.active, search }), trashed: matchingMedia({ items: lists.lists.trashed, search }) };
  const viewer = useMediaViewer(visible);
  const upload = ({ files }: { files: File[] }): void => {
    const attachments = required.api.attachments;
    if (!attachments || !files.length) return;
    const noun = files.length === 1 ? 'image' : 'images';
    void write({ message: 'Uploaded ' + files.length + ' ' + noun + '.', run: () => uploadAll({ files, upload: attachments.upload, signal: required.runtime.abort().signal }) });
  };
  const drop = useFileDropzone({ onFiles: files => upload({ files }) });
  const choose = (event: ChangeEvent<HTMLInputElement>): void => { upload({ files: Array.from(event.currentTarget.files ?? []) }); event.currentTarget.value = ''; };
  const trash = (input: { item: MediaItem }): void => { viewer.close(); void write({ message: 'Moved to trash.', run: () => required.api.media.trash({ id: input.item.id }) }); };
  const restore = (input: { item: MediaItem }): void => { viewer.close(); void write({ message: 'Restored.', run: () => required.api.media.restore({ id: input.item.id }) }); };
  const askPurge = (input: { item: MediaItem }): void => { viewer.close(); purge.ask(input); };
  const edit = (input: { item: MediaItem }): void => { viewer.close(); editor.open(input); };
  const row = (item: MediaItem) => ({ item, facts: mediaFacts({ item }), url: required.api.media.contentUrl({ id: item.id }), busy,
    open: (): void => { viewer.open({ id: item.id }); }, edit: (): void => { edit({ item }); }, trash: (): void => { trash({ item }); },
    restore: (): void => { restore({ item }); }, purge: (): void => { askPurge({ item }); } });
  return { busy, loading: lists.loading, error: lists.error, notice, search, drop, choose, editor, purge,
    canUpload: Boolean(required.api.attachments),
    changeSearch: (event: ChangeEvent<HTMLInputElement>): void => { setSearch(event.currentTarget.value); },
    refresh: (): void => { void lists.load(); },
    rows: { active: visible.active.map(row), trashed: visible.trashed.map(row) },
    totals: { active: lists.lists.active.length, trashed: lists.lists.trashed.length },
    more: { active: lists.cursors.active ? (): void => { void lists.more({ status: 'active' }); } : null, trashed: lists.cursors.trashed ? (): void => { void lists.more({ status: 'trashed' }); } : null },
    viewer: { ...viewer, row: viewer.item ? row(viewer.item) : null },
  };
}
export type MediaLibraryModel = ReturnType<typeof useMediaLibrary>;
export type MediaRow = MediaLibraryModel['rows']['active'][number];
