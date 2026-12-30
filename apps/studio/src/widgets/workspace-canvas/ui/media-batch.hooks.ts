import { useState } from 'react';
import { useT } from '@jini-ai/ui';
import { useFetchQuery, useFetchQueryScope, useInvalidate } from '@jini-ai/ui/fetch-query';
import { appErrorSchema, idSchema } from '@open-marketing/contracts';
import { z } from 'zod';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { listMediaStatus, type OwnerMediaApi } from './media-admin-port.js';

const failed = z.array(z.strictObject({ id: idSchema, name: z.string(), error: appErrorSchema.pick({ code: true, message: true }) })).max(100);
const moveReceipt = z.strictObject({ moved: z.array(idSchema).max(100), failed });
const emptyReceipt = z.strictObject({ removed: z.array(idSchema).max(100), failed });

export function useMediaBatch({ api, runtime }: { api: StudioApiPort & { media: OwnerMediaApi }; runtime: StudioRuntime }) {
  const t = useT();
  const operation = useAddonOperation({ api, runtime });
  const invalidate = useInvalidate();
  const [selecting, setSelecting] = useState(false);
  const [ids, setIds] = useState<string[]>([]);
  const [notice, setNotice] = useState('');
  const scope = useFetchQueryScope({ owner: api });
  const items = useFetchQuery({ key: ['media', 'batch', scope], fetch: () => listMediaStatus({ api: api.media, status: 'active' }) },
    { enabled: selecting, staleTime: 0 });
  /* Newest first, the order the library opens with. */
  const rows = [...(items.data ?? [])].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const selection = rows.filter(item => ids.includes(item.id));
  const valid = selection.length === ids.length && ids.length >= 2;
  const document = selection[0]?.contentType === 'application/pdf';
  const choices = rows.map(item => ({
    id: item.id,
    /* Two files can share a name, so each choice shows the file itself. */
    image: item.contentType?.startsWith('image/') ? api.media.contentUrl({ id: item.id }) : null,
    video: item.contentType?.startsWith('video/') ? api.media.contentUrl({ id: item.id }) : null,
    label: item.title || item.filename || t('Untitled media'), checked: ids.includes(item.id),
    disabled: operation.waiting || (!ids.includes(item.id) && (ids.length >= 100 || (ids.length > 0 && (item.contentType === 'application/pdf') !== document))),
    onCheckedChange: ({ checked }: { checked: boolean }) => setIds(old => checked ? [...old, item.id] : old.filter(id => id !== item.id)),
  }));

  function toggle() { setSelecting(!selecting); setIds([]); setNotice(''); }

  async function change({ empty }: { empty: boolean }) {
    if (operation.waiting || (!empty && !valid)) return;
    setNotice('');
    const result = empty
      ? await operation.run({ name: 'om_media_empty_trash', input: {}, schema: emptyReceipt })
      : await operation.run({ name: 'om_media_trash_batch', input: { assetIds: ids }, schema: moveReceipt });
    if (!result.ok) {
      if (result.error.code !== 'cancelled') setNotice(result.error.message);
      return;
    }
    setIds([]);
    setSelecting(false);
    if (result.value.failed.length) setNotice(t('Could not change these items: {items}', { items: result.value.failed.map(item => item.name).join(', ') }));
    await invalidate({ key: ['media'] });
  }

  return { available: Boolean(api.tool), selecting, choices, valid, busy: operation.waiting, notice, toggle,
    loading: items.status === 'loading', error: items.error?.message,
    move: () => change({ empty: false }), empty: () => change({ empty: true }) };
}

/** The toolbar's search narrows the tiles the same way it narrows the library. */
export function matchingChoices<T extends { label: string }>({ choices, search }: { choices: T[]; search: string }): T[] {
  const query = search.trim().toLocaleLowerCase();
  return choices.filter(choice => choice.label.toLocaleLowerCase().includes(query));
}
