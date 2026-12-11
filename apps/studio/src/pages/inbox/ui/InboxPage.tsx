import { useT } from '@jini-ai/ui';
import { PageTabs } from '../../../shared/ui/index.js';
import { CommentsTab } from './CommentsTab.js';
import { MessagesTab } from './MessagesTab.js';

export function InboxPage() {
  const t = useT();
  return <PageTabs page="/inbox" tabs={[
    { id: 'comments', label: t('Comments'), content: <CommentsTab /> },
    { id: 'messages', label: t('Messages'), content: <MessagesTab /> },
  ]} />;
}
