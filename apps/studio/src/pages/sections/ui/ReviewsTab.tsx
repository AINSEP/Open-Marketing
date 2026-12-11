import { ViewerEmptyState, useT } from '@jini-ai/ui';

export function ReviewsTab() {
  const t = useT();
  return <ViewerEmptyState><p>{t('No reviews yet')}</p></ViewerEmptyState>;
}
