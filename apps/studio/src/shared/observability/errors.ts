import { redactSecrets } from '@jini-ai/core/redaction';
import { redactPageMessage } from '@jini-ai/observability/redaction/secrets-only';

/** A bounded, masked message and one code position for local diagnostics. */
export interface SafeError { readonly errorName: string; readonly location?: string; readonly errorMessage?: string }
export interface UncaughtError extends SafeError { readonly errorCode: 'uncaught_error' | 'unhandled_rejection' }

/** Error events that name no thrown object still carry the script position. */
interface ErrorPosition { readonly filename?: string; readonly lineno?: number; readonly colno?: number }

const reportLimit = 20;
const namePattern = /^[A-Za-z]{0,48}(?:Error|Exception)$/;
const framePattern = /\/([A-Za-z0-9._-]{1,80}\.(?:m?js|[jt]sx?))(?:\?[^:/)\s]{0,200})?:(\d{1,7}):(\d{1,7})\)?$/;
const frameStart = /^\s*at |@/;

function frameLocation(required: { line: string }): string | undefined {
  if (!frameStart.test(required.line)) return undefined;
  const match = framePattern.exec(required.line.trim());
  return match ? `${match[1]}:${match[2]}:${match[3]}` : undefined;
}

/** The message is cut out first, so a message that looks like a stack frame is never read as one. */
function stackLocation(required: { error: Error }): string | undefined {
  const { message, stack = '' } = required.error;
  const at = message ? stack.lastIndexOf(message) : -1;
  const frames = at < 0 ? stack : stack.slice(at + message.length);
  for (const line of frames.split('\n')) {
    const location = frameLocation({ line });
    if (location) return location;
  }
  return undefined;
}

function positionLocation({ filename, lineno, colno }: ErrorPosition): string | undefined {
  return filename ? frameLocation({ line: `at ${filename}:${lineno ?? 0}:${colno ?? 0}` }) : undefined;
}

function maskedMessage({ text }: { text: string }): string {
  if (text.length > 4096) return 'Error message exceeds the recording limit.';
  const message = redactPageMessage({ text, limit: 4096 });
  return redactSecrets({ input: message }).slice(0, 512).replace(/[\uD800-\uDBFF]$/u, '');
}

/** @example describeError({ error: new TypeError('Cannot read name') })
 * @complexity O(s) in the stack length. */
export function describeError(required: { error: unknown }, optional: ErrorPosition = {}): SafeError {
  const error = required.error instanceof Error ? required.error : undefined;
  const errorName = error && namePattern.test(error.name) ? error.name : 'Error';
  const location = (error && stackLocation({ error })) ?? positionLocation(optional);
  const errorMessage = error && maskedMessage({ text: error.message });
  return { errorName, ...(location && { location }), ...(errorMessage && { errorMessage }) };
}

/** Reports errors nothing else caught. Each distinct name and position is reported once, at most 20 per
 * page load, so an error loop (including one caused by reporting) cannot flood. Returns the stop function. */
export function watchUncaughtErrors(required: { host: Window; dropped?(): void; report(error: UncaughtError): void }): () => void {
  const { host, report } = required;
  const dropped = () => { try { required.dropped?.(); } catch { /* A failed counter must never reach the page. */ } };
  const seen = new Set<string>();
  function send(error: UncaughtError): void {
    const key = [error.errorCode, error.errorName, error.location].join(' ');
    if (seen.size >= reportLimit || seen.has(key)) return dropped();
    seen.add(key);
    try { report(error); } catch { /* A diagnostic destination cannot raise another error. */ dropped(); }
  }
  function failed(event: ErrorEvent): void {
    send({ errorCode: 'uncaught_error', ...describeError({ error: event.error }, event) });
  }
  function rejected(event: PromiseRejectionEvent): void {
    send({ errorCode: 'unhandled_rejection', ...describeError({ error: event.reason }) });
  }
  host.addEventListener('error', failed);
  host.addEventListener('unhandledrejection', rejected);
  return () => {
    host.removeEventListener('error', failed);
    host.removeEventListener('unhandledrejection', rejected);
  };
}
