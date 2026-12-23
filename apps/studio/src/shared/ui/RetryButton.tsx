import { useT } from '@jini-ai/ui';
import { Button } from '@jini-ai/ui-kit/react';

/** The one "Try again" beside a page's failure text; Jini's kits ship no error-with-retry piece Studio can use alone. */
export function RetryButton({ onRetry }: { onRetry(): void }) {
  const t = useT();
  return <Button variant="secondary" onPress={onRetry}>{t('Try again')}</Button>;
}
