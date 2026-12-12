import { useEffect, useRef, useState } from 'react';
import { useT } from '@jini-ai/chat/react';
import type { WiredChatCleanup } from '@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks';
import { conversationListSchema, type ConversationDisposition, type ConversationList } from '@open-marketing/contracts';
import { useDockHost, useDockHostProps } from './dock-host.hooks.js';

const failureText = 'Chat history could not be updated. Try again.';

export function useArchiveSelected({ cleanup }: { cleanup: WiredChatCleanup }) {
  const { session, api } = useDockHostProps();
  const { busy } = useDockHost();
  const { selectedIds, select } = cleanup;
  const t = useT();
  const pending = useRef(false);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  async function archive() {
    if (pending.current || busy || !selectedIds.length || selectedIds.length > 100) return;
    pending.current = true;
    setWorking(true);
    setError('');
    let archived = 0;
    try {
      for (const conversationId of selectedIds) {
        if (!await session.archiveConversation({ conversationId })) break;
        archived++;
      }
    } catch { /* The failure stays visible with the unarchived selection. */ }
    finally {
      select({ ids: selectedIds.slice(archived) });
      setError(archived === selectedIds.length ? '' : t(failureText));
      pending.current = false;
      setWorking(false);
    }
  }
  return {
    enabled: Boolean(api.moveConversation), error, disabled: busy || working || !selectedIds.length || selectedIds.length > 100,
    label: t('Archive selected ({count})', { count: new Intl.NumberFormat().format(selectedIds.length) }), archive,
  };
}

type HistoryPage = ConversationList & { disposition: ConversationDisposition };
const restoreMoves = { archived: 'restore_archive', trashed: 'restore_trash' } as const;

export function useDispositionHistory() {
  const { api, runtime, session } = useDockHostProps();
  const t = useT();
  const current = useRef<AbortController | null>(null);
  const [page, setPage] = useState<HistoryPage>();
  const [waiting, setWaiting] = useState(false);
  const [error, setError] = useState(false);
  useEffect(() => () => current.current?.abort(), []);
  async function load({ disposition, append = false }: { disposition: ConversationDisposition; append?: boolean }) {
    current.current?.abort();
    const controller = runtime.abort();
    current.current = controller;
    setWaiting(true);
    setError(false);
    try {
      const response = await api.conversations?.({ disposition, cursor: append ? page?.cursor ?? undefined : undefined, signal: controller.signal });
      if (controller.signal.aborted) return;
      const parsed = conversationListSchema.safeParse(response?.ok ? response.value : undefined);
      if (!parsed.success) { setError(true); return; }
      const items = append ? [...(page?.items ?? []), ...parsed.data.items] : parsed.data.items;
      setPage({ disposition, cursor: parsed.data.cursor, items });
    } catch { if (!controller.signal.aborted) setError(true); }
    finally { if (!controller.signal.aborted) setWaiting(false); }
  }

  async function restore({ conversationId, disposition }: { conversationId: string; disposition: ConversationDisposition }) {
    if (waiting) return;
    setWaiting(true);
    setError(false);
    try {
      const result = await api.moveConversation?.({ conversationId, move: restoreMoves[disposition] });
      if (!result?.ok) { setError(true); return; }
      setPage(previous => previous && { ...previous, items: previous.items.filter(row => row.conversationId !== conversationId) });
      await session.refreshHistory();
    } catch { setError(true); }
    finally { setWaiting(false); }
  }

  return {
    enabled: Boolean(api.conversations && api.moveConversation), page, waiting, error: error ? t(failureText) : '',
    archive: () => load({ disposition: 'archived' }), trash: () => load({ disposition: 'trashed' }),
    more: () => page && load({ disposition: page.disposition, append: true }), restore,
  };
}

export function dispositionRowProps({ page, waiting, restore, t }: {
  page: HistoryPage; waiting: boolean; restore: ReturnType<typeof useDispositionHistory>['restore']; t: ReturnType<typeof useT>;
}) {
  return page.items.map(({ conversationId, title }) => ({
    id: conversationId, onPress: () => restore({ conversationId, disposition: page.disposition }),
    label: t('Restore {title}', { title }), disabled: waiting,
  }));
}
