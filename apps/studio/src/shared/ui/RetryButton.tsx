import { useT } from '@jini-ai/ui';
import { Button } from '@jini-ai/ui-kit/react';

/** The "Try again" action beside a failure message rendered by its panel. */
export function RetryButton({ onRetry }: { onRetry(): void }) {
  const t = useT();
  return <Button variant="secondary" onPress={onRetry}>{t('Try again')}</Button>;
}
