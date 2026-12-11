import { ViewerEmptyState, useT } from '@jini-ai/ui';

export function CommentsTab() {
  const t = useT();
  return <ViewerEmptyState><p>{t('No comments yet')}</p></ViewerEmptyState>;
}
