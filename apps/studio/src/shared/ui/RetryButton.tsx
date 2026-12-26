import { useT } from '@jini-ai/ui';
import { Button } from '@jini-ai/ui-kit/react';

/** Standalone retry action for layouts that render their own failure message. */
export function RetryButton({ onRetry }: { onRetry(): void }) {
  const t = useT();
  return <Button variant="secondary" onPress={onRetry}>{t('Try again')}</Button>;
}
