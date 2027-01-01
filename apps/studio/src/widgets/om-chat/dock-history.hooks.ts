import type { ConversationListProps } from '@jini-ai/chat/react';
import { waitingForCard } from '../../features/chat-run/index.js';
import type { ChatSession, ChatState } from '../../features/chat-run/index.js';
import { useDockChatI18n } from './dock-chrome.hooks.js';

/** The bound switcher reads the server-owned session and uses the same mutation guard as before. */
export function useOMChatHistory({ state, session, busy, open, loading }: {
  state: ChatState; session: ChatSession; busy: boolean; open: boolean; loading: boolean;
}) {
  const { t } = useDockChatI18n();
  const navigationDisabled = state.settingsPending || (busy && !waitingForCard({ state }));
  function canNavigate() {
    const live = session.getSnapshot();
    return canChange() || (open && !navigationDisabled && !live.settingsPending && waitingForCard({ state: live }));
  }
  function canChange() {
    const live = session.getSnapshot();
    return open && !busy && !live.settingsPending && !['starting', 'running', 'cancelling'].includes(live.status);
  }
  const item = (conversation: ChatState['conversations'][number]) => ({
    id: conversation.conversationId, title: conversation.title === 'New chat' ? null : conversation.title,
    titleSource: 'fallback' as const, createdAt: conversation.createdAt, updatedAt: conversation.updatedAt,
    messageCount: conversation.messageCount ?? 0,
  });
  const conversations = state.conversations.map(item);
  const active = state.activeConversation;
  if (active && !conversations.some(chat => chat.id === active.conversationId)) conversations.unshift(item(active));
  const emptyState = state.historyStatus === 'failed' ? t('Chat history could not be loaded.')
    : loading && state.historyStatus === 'loading' ? t('Loading chat history…') : undefined;
  const onSearch: NonNullable<ConversationListProps['onSearch']> = async query => (await session.searchConversations({ query })).map(conversation => historyTitle(item(conversation)));
  function historyTitle<Row extends { title: string | null }>(row: Row): Row {
    return row.title === null ? { ...row, title: t('New chat') } : row;
  }
  return {
    navigationDisabled, conversations, historyTitle, activeId: state.conversationId,
    paneKey: String(state.transcriptVersion), onSearch, emptyState,
    select({ id }: { id: string }) { if (canNavigate()) void session.selectConversation({ conversationId: id }); },
    async create() { if (canNavigate()) await session.newConversation(); },
    async rename({ id, title }: { id: string; title: string }) { if (canChange()) await session.renameConversation({ conversationId: id, title }); },
    async remove({ id }: { id: string }) { if (canChange()) await session.deleteConversation({ conversationId: id }); },
  };
}
