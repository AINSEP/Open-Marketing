import { ViewerEmptyState, useT } from '@jini-ai/ui';

export function PrivacyTab() {
  const t = useT();
  return <ViewerEmptyState><p>{t('No privacy activity yet')}</p></ViewerEmptyState>;
}
