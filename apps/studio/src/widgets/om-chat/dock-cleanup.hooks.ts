import { useCallback, useMemo, useState } from 'react';
import { defaultConversationListHooks } from '@jini-ai/chat/react';
import {
  cleanupErrorText, useChatListOverlay, useCleanupPreview, useSelectedDeletion,
  type ChatCleanupCopy, type WiredChatCleanup,
} from '@jini-ai/chat/react/chat-cleanup/chat-cleanup.hooks';
import { conversationListSchema, type ConversationSummary } from '@open-marketing/contracts';
import type { AssistantDockBinding } from '@jini-ai/admin/shell/components/AssistantDock/AssistantDock.binding';
import { useDockHostProps } from './dock-host.hooks.js';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { createDockCleanupClient } from './dock-cleanup.js';

type CleanupHook = AssistantDockBinding['pane']['hooks']['useDockChatCleanup'];
const kit = { Button: 'button' as const };

export function useDockChatCleanup(input: Parameters<CleanupHook>[0]): WiredChatCleanup {
  const { api, runtime, session } = useDockHostProps();
  const [open, setOpen] = useState(false);
  const [olderThanDays, setOlderThanDays] = useState(90);
  const [error, setError] = useState<string | null>(null);
  const copy = cleanupCopy(input);
  const client = useMemo(() => createDockCleanupClient({
    now: () => runtime.clock.now({}), nextId: () => runtime.ids.next({}),
    async read() {
      const rows = await readCleanupHistory({ api, runtime });
      return { rows, activeId: session.getSnapshot().conversationId };
    },
    async remove({ id }) {
      if (!await session.deleteConversation({ conversationId: id })) throw new Error('Chat deletion was not accepted');
    },
  }), [api, runtime, session]);
  const onError = (cause: unknown) => setError(cleanupErrorText({ error: cause, copy }));
  const clearError = () => setError(null);
  const { togglePin, hide, visibleConversations } = useChatListOverlay({ client, onError });
  const useDialog = useCleanupPreview({ client, copy, olderThanDays, hide, onError, clock: () => runtime.clock.now({}) });
  const { selectedIds, select, deleteSelected } = useSelectedDeletion({ client, copy, hide, onError, clearError });
  const setCleanupOpen = useCallback((next: boolean) => {
    if (!next) select({ ids: [] });
    setError(null);
    setOpen(next);
  }, [select]);
  return { kit, listHooks: defaultConversationListHooks, copy, open, setOpen: setCleanupOpen, olderThanDays, setOlderThanDays,
    selectedIds, select, togglePin, visibleConversations, useDialog, deleteSelected, error };
}

/** Scan owner history, but never present an incomplete scan as a complete age preview. */
async function readCleanupHistory({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }): Promise<ConversationSummary[]> {
  const signal = runtime.abort().signal;
  const rows: ConversationSummary[] = [];
  let cursor: string | undefined;
  const seen = new Set<string>();
  for (let page = 0; page < 40; page++) {
    const result = await api.conversations?.({ cursor, signal });
    if (!result?.ok) throw { code: 'NOT_CONFIGURED' };
    const parsed = conversationListSchema.safeParse(result.value);
    if (!parsed.success) throw new Error('Invalid chat history');
    rows.push(...parsed.data.items);
    if (!parsed.data.cursor) return rows;
    if (seen.has(parsed.data.cursor)) break;
    seen.add(parsed.data.cursor);
    cursor = parsed.data.cursor;
  }
  throw new Error('Incomplete chat history');
}

function cleanupCopy({ t, locale, untitled }: Parameters<CleanupHook>[0]): ChatCleanupCopy {
  const tr = (key: string) => t({ key });
  const numbers = new Intl.NumberFormat(locale);
  return {
    open: tr('Clean up chats'), done: tr('Done'), untitled,
    olderThan: tr('Delete chats older than this many days'),
    deleteSelected: ({ count }) => tr('Delete selected') + ' (' + numbers.format(count) + ')',
    deleteSelectedBody: tr('Delete the selected chats? This cannot be undone.'),
    reason: () => '',
    dialog: {
      preview: tr('Show what would be deleted'), confirm: tr('Delete these chats'),
      expired: tr('This preview expired. Choose again to see what would be deleted.'),
      choose: tr('Choose again'), partial: tr('More chats are left. Delete the next batch.'),
      count: ({ count }) => tr('Chats to delete') + ' · ' + numbers.format(count),
    },
    errors: { notConfigured: tr('Chat cleanup is not available on this site.'), invalid: tr('Choose between 1 and 365 days.'),
      failed: tr("Couldn't finish. Nothing else was deleted. Try again.") },
  };
}
