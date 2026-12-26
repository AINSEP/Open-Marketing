import { useT } from '@jini-ai/ui';
import { LoadFailureNotice } from '@jini-ai/ui/panel-kit';

/** A failed load shows one plain message and, when a new read is possible, "Try again". */
export function LoadFailure({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const t = useT();
  if (!onRetry) return <p role="alert" className="error-notice">{message}</p>;
  return <LoadFailureNotice message={message} onRetry={onRetry} retryLabel={t('Try again')} retryingLabel={t('Loading…')} />;
}
