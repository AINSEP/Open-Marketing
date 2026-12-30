import { useRef, useState } from 'react';
import type { ConfirmationCard, MediaItem } from '@open-marketing/contracts';
import { AdminApiError } from '@jini-ai/core/admin-runtime';
import type { MediaApiPort } from '@jini-ai/admin/media';
import { useInvalidate } from '@jini-ai/ui/fetch-query';
import { useWatchSurface, type WatchMode } from '../../../features/chat-run/index.js';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';

const name = 'om_media_trash';
type TrashCall = Pick<Parameters<NonNullable<StudioApiPort['tool']>>[0], 'runId' | 'frontendSessionId' | 'watchToken'>;
type Trash = NonNullable<MediaApiPort['trash']>;
type Pending = { id: string; item: MediaItem; result: PromiseWithResolvers<Awaited<ReturnType<Trash>>> };
function assetId({ input }: { input: unknown }): string | undefined {
  return input && typeof input === 'object' && 'assetId' in input && typeof input.assetId === 'string' ? input.assetId : undefined;
}

/** The Jini controller awaits the existing server-owned approval before reporting a move to Trash. */
export function useMediaTrash(required: { api: StudioApiPort; runtime: StudioRuntime; watch?: WatchMode; rows: Map<string, MediaItem> }) {
  const { api, runtime, watch, rows } = required;
  const pending = useRef<Pending | null>(null);
  const root = useRef<HTMLElement | null>(null);
  const [manualCard, setManualCard] = useState<ConfirmationCard | null>(null);
  const [error, setError] = useState('');
  const invalidate = useInvalidate();
  const watchedCard = useWatchSurface({
    name, watch, dirty: () => Boolean(root.current?.querySelector('[data-jini-part="media.editor"][open]')),
    screen: () => ({}),
    prepare: () => root.current?.querySelector<HTMLButtonElement>('[data-jini-part="media.lightbox"][open] [data-jini-part="media.lightbox.close"]')?.click(),
    inspect: ({ call }) => {
      const id = assetId({ input: call.input });
      return id && rows.get(id)?.status === 'active' ? { assetId: id } : undefined;
    },
  });
  const card = watchedCard ?? manualCard;
  const target = assetId({ input: card?.arguments.input });

  function settle(input: { current: Pending; completed: boolean; message?: string }) {
    pending.current = null;
    setManualCard(null);
    setError(input.message ?? '');
    const { result, item } = input.current;
    if (input.completed) result.resolve({ ...item, status: 'trashed', publicUrl: null, sha256: '', version: 1 });
    else result.reject(new AdminApiError({ status: 409, message: input.message ?? 'Media was kept in the library.' }));
  }

  async function reconcile(input: { current: Pending; watched?: boolean }) {
    const { current, watched } = input;
    const operation = await api.operation?.({ operationId: current.id });
    const state = operation?.ok && operation.value.operationId === current.id ? operation.value : undefined;
    if (!state || state.status === 'unknown') {
      setError('Outcome unresolved. Refresh before another submission.');
      return;
    }
    if (state.status === 'pending') {
      if (!watched && state.cardId) await showManualCard({ cardId: state.cardId, operationId: current.id });
      return;
    }
    const completed = state.status === 'completed';
    settle({ current, completed });
    if (watched) watch?.decided({ operationId: current.id, status: completed ? 'Applied' : '' });
  }

  async function showManualCard({ cardId, operationId }: { cardId: string; operationId: string }) {
    const found = await api.approvalCard?.({ cardId });
    if (found?.ok && found.value.operationId === operationId && pending.current?.id === operationId) setManualCard(found.value);
  }

  async function request(input: { current: Pending; continuation?: TrashCall }) {
    const { current, continuation } = input;
    setError('');
    const outcome = await api.tool?.({ ...continuation,
      call: { name, input: { assetId: current.item.id }, operationId: current.id } });
    if (outcome?.ok || continuation || outcome?.error.code === 'unavailable') {
      await reconcile({ current, watched: Boolean(continuation) });
    } else {
      settle({ current, completed: false, message: outcome?.error.message ?? 'Media catalog unavailable' });
    }
  }

  const trash: Trash = async ({ id }) => {
    const item = rows.get(id);
    if (!item || pending.current) throw new Error('A media action is already pending or the asset is unavailable.');
    const result = Promise.withResolvers<Awaited<ReturnType<Trash>>>();
    const current = { id: runtime.ids.next({}), item, result };
    pending.current = current;
    const dispatch = (input: Parameters<Parameters<NonNullable<typeof watch>['submit']>[0]['work']>[0]) => {
      current.id = input.operationId;
      return request({ current, continuation: input.continuation });
    };
    if (watch?.watched({ name })) {
      if (!watch.submit({ name, value: { assetId: id }, work: dispatch })) settle({ current, completed: false });
    } else {
      void request({ current });
    }
    return result.promise;
  };

  return { root, card, item: target ? rows.get(target) : undefined, trash, error,
    decided({ recorded }: { recorded: boolean }) {
      if (recorded && card && pending.current?.id === card.operationId) void reconcile({ current: pending.current, watched: Boolean(watchedCard) });
    },
    refresh() {
      if (pending.current) void reconcile({ current: pending.current, watched: Boolean(watchedCard) });
      void invalidate({ key: ['media'] });
    },
  };
}
