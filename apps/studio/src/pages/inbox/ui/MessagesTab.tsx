import { ViewerEmptyState, useT } from '@jini-ai/ui';

export function MessagesTab() {
  const t = useT();
  return <ViewerEmptyState><p>{t('No messages yet')}</p></ViewerEmptyState>;
}
