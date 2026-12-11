import { ViewerEmptyState, useT } from '@jini-ai/ui';

export function SavedTextTab() {
  const t = useT();
  return <ViewerEmptyState><p>{t('No saved text yet')}</p></ViewerEmptyState>;
}
