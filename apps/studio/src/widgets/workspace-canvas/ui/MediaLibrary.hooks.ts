import { useMemo, useRef, useState } from 'react';
import type { ComponentProps, SyntheticEvent } from 'react';
import type { MediaItem } from '@open-marketing/contracts';
import { useT } from '@jini-ai/ui';
import type { FindBar } from '@jini-ai/ui/find-bar';
import type { WatchMode } from '../../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { createMediaAdminPort, type OwnerMediaApi } from './media-admin-port.js';
import { mediaPermissions, useMediaAdmin } from './media-admin.hooks.js';
import { useMediaTrash } from './media-trash.hooks.js';
import { useMediaUpload } from './media-upload.hooks.js';
import { useMediaBatch } from './media-batch.hooks.js';

export interface MediaLibraryProps {
  readonly watch?: WatchMode;
  readonly api: StudioApiPort & { media: OwnerMediaApi };
  readonly runtime: StudioRuntime;
}

type MediaFindBarProps = ComponentProps<typeof FindBar>;

export interface MediaLibraryModel {
  admin: ReturnType<typeof useMediaAdmin>;
  rows: Map<string, MediaItem>;
  review: ReturnType<typeof useMediaTrash>;
  upload: ReturnType<typeof useMediaUpload>;
  findBar: MediaFindBarProps;
  libraryPermissions: readonly string[];
  batch: ReturnType<typeof useMediaBatch>;
}

function useMediaFindBar(): MediaFindBarProps {
  const [query, setQuery] = useState('');
  const input = useRef<HTMLInputElement | null>(null);
  const t = useT();
  const field = t('Search media');
  const close = t('Clear search');
  const previous = t('Previous');
  const next = t('Next');
  const inputRef: MediaFindBarProps['find']['inputRef'] = node => {
    input.current = node;
    if (!node) return;
    node.placeholder = t('Search by name, description or folder');
    node.dataset.agentElement = 'media-search';
  };
  return { labels: { field, close, closeTip: close, previous, previousTip: previous, next, nextTip: next }, find: { open: true, query, countLabel: '', inputRef,
    setQuery: ({ text }) => setQuery(text), close() { input.current?.focus(); setQuery(''); }, next() {}, previous() {} } };
}

/** Use the host poster in both views. Only the lightbox exposes playback controls. */
export function attachVideoPoster(event: SyntheticEvent<HTMLElement>): void {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement)) return;
  if (video.closest('[data-jini-part="media.preview.frame"]')) video.controls = false;
  if (video.poster) return;
  const src = video.getAttribute('src');
  if (src && /^\/api\/media\/[^/]+\/content$/.test(src)) video.poster = src.replace(/\/content$/, '/poster');
}

export function useMediaLibrary(props: MediaLibraryProps): MediaLibraryModel {
  const rows = useRef(new Map<string, MediaItem>()).current;
  const review = useMediaTrash({ ...props, rows });
  const currentTrash = useRef(review.trash);
  currentTrash.current = review.trash;
  const api = useMemo(() => createMediaAdminPort({ api: props.api.media, rows, trash: (input, options) => currentTrash.current(input, options) }), [props.api.media, rows]);
  return { admin: useMediaAdmin({ api }), rows, review, findBar: useMediaFindBar(),
    batch: useMediaBatch(props),
    upload: useMediaUpload({ api, available: Boolean(props.api.media.upload) }),
    libraryPermissions: mediaPermissions({ canTrash: Boolean(props.api.tool) }) };
}
