import { RetryButton } from './RetryButton.js';

/** A failed load shows one plain message and, when a new read is possible, "Try again". */
export function LoadFailure({ message, onRetry }: { message: string; onRetry?: () => void }) {
  return <div className="load-failure"><p role="alert" className="error-notice">{message}</p>{onRetry && <RetryButton onRetry={onRetry} />}</div>;
}
