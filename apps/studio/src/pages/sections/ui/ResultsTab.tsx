import { ViewerEmptyState, useT } from '@jini-ai/ui';

export function ResultsTab() {
  const t = useT();
  return <ViewerEmptyState><p>{t('No results yet')}</p></ViewerEmptyState>;
}
