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
  findBar: MediaFindBarProps;
  libraryPermissions: readonly string[];
}

function useMediaFindBar(): MediaFindBarProps {
  const [query, setQuery] = useState('');
  const t = useT();
  const field = t('Search media');
  const close = t('Clear search');
  const previous = t('Previous');
  const next = t('Next');
  const inputRef: MediaFindBarProps['find']['inputRef'] = node => {
    if (!node) return;
    node.placeholder = t('Search by name or description');
    node.dataset.agentElement = 'media-search';
  };
  return { labels: { field, close, closeTip: close, previous, previousTip: previous, next, nextTip: next }, find: { open: true, query, countLabel: '', inputRef,
    setQuery: ({ text }) => setQuery(text), close: () => setQuery(''), next() {}, previous() {} } };
}

/** The player owns playback. OM supplies the optional authenticated poster when a video element loads. */
export function attachVideoPoster(event: SyntheticEvent<HTMLElement>): void {
  const video = event.target;
  if (!(video instanceof HTMLVideoElement) || video.poster) return;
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
    libraryPermissions: mediaPermissions({ canUpload: Boolean(props.api.media.upload), canTrash: Boolean(props.api.tool) }) };
}
