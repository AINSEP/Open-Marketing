import { useEffect } from 'react';
import { useConfirmRequest } from '@jini-ai/admin/react';
import type { ConversationListProps, ConversationTitleProps } from '@jini-ai/chat/react';
import type { I18nContextValue } from '@jini-ai/ui';
import type { ChatSession, ChatState } from '../../features/chat-run/index.js';
import { useDockChatI18n } from './dock-chrome.hooks.js';

/** Jini's positional callback ABI wraps the session's object-shaped history commands. */
export function useOMChatHistory(required: { state: ChatState; session: ChatSession; busy: boolean; open: boolean; loading: boolean }) {
  const { t } = useDockChatI18n();
  const deletion = useConfirmRequest({});
  useEffect(() => {
    if (!required.open && deletion.dialog.open) deletion.dialog.onCancel();
  }, [required.open, deletion.dialog.open, deletion.dialog.onCancel]);
  const canChange = () => {
    const live = required.session.getSnapshot();
    return required.open && !required.busy && !live.settingsPending && !['starting', 'running', 'cancelling'].includes(live.status);
  };
  const item = (conversation: ChatState['conversations'][number]) => conversationItem({ conversation, t });
  const items = required.state.conversations.map(item);
  const select: ConversationListProps['onSelect'] = id => { if (canChange()) void required.session.selectConversation({ conversationId: id }); };
  const create: ConversationListProps['onCreate'] = async () => { if (canChange()) await required.session.newConversation(); };
  const rename: ConversationListProps['onRename'] = async (id, title) => { if (canChange()) await required.session.renameConversation({ conversationId: id, title }); };
  const renameActive: ConversationTitleProps['onRename'] = async title => {
    if (required.state.conversationId) await rename(required.state.conversationId, title);
  };
  const remove: ConversationListProps['onDelete'] = async id => { if (canChange()) await required.session.deleteConversation({ conversationId: id }); };
  const confirmDelete: NonNullable<ConversationListProps['confirmDelete']> = item => canChange() && deletion.confirm({ dialog: {
    title: t('Delete conversation'), body: t('Delete "{title}"? This cannot be undone.', { title: item.title ?? t('Untitled') }),
    confirmLabel: t('Delete conversation'), cancelLabel: t('Cancel'), tone: 'danger',
  } });
  const search: NonNullable<ConversationListProps['onSearch']> = async query => (await required.session.searchConversations({ query })).map(item);
  const title = required.state.activeConversation?.title;
  const emptyState = required.state.historyStatus === 'failed' ? t('Chat history could not be loaded.')
    : required.loading && required.state.historyStatus === 'loading' ? t('Loading chat history…') : undefined;
  return { items, select, create, rename, renameActive, remove, confirmDelete, deleteDialog: deletion.dialog, search, title: title === 'New chat' ? null : title ?? null, emptyState };
}
function conversationItem({ conversation, t }: { conversation: ChatState['conversations'][number]; t: I18nContextValue['t'] }) {
  return { id: conversation.conversationId, title: conversation.title === 'New chat' ? t('New chat') : conversation.title,
    updatedAt: conversation.updatedAt, messageCount: conversation.messageCount };
}
