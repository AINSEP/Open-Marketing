import { redactSecrets } from '@jini-ai/core/redaction';
import { redactPageMessage } from '@jini-ai/observability/redaction/secrets-only';

/** A bounded, masked message and one code position for local diagnostics. */
export interface SafeError { readonly errorName: string; readonly location?: string; readonly errorMessage?: string }
export interface UncaughtError extends SafeError { readonly errorCode: 'uncaught_error' | 'unhandled_rejection' }

/** Error events that name no thrown object still carry the script position. */
interface ErrorPosition { readonly message?: string; readonly filename?: string; readonly lineno?: number; readonly colno?: number }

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
  try {
    const message = redactPageMessage({ text, limit: 4096 });
    return redactSecrets({ input: message }).slice(0, 512).replace(/[\uD800-\uDBFF]$/u, '');
  } catch { /* Text that cannot be masked is not sent. */ return 'The error message could not be masked.'; }
}

/** What was thrown, read by shape: a value from another frame is no `Error` of this one, and code may throw a plain
 * string. Reading it can throw too. */
function thrownText({ error }: { error: unknown }): { name?: string; message?: string } {
  if (typeof error === 'string') return { message: error };
  try {
    const { name, message } = (error ?? {}) as { name?: unknown; message?: unknown };
    return { ...(typeof name === 'string' && { name }), ...(typeof message === 'string' && { message }) };
  } catch { /* A thrown object can refuse to be read, and that must not hide the first error. */ return {}; }
}

/** @example describeError({ error: new TypeError('Cannot read name') })
 * @complexity O(s) in the stack length. */
export function describeError(required: { error: unknown }, optional: ErrorPosition = {}): SafeError {
  const error = required.error instanceof Error ? required.error : undefined;
  const thrown = thrownText(required);
  const errorName = thrown.name && namePattern.test(thrown.name) ? thrown.name : 'Error';
  const location = (error && stackLocation({ error })) ?? positionLocation(optional);
  const text = thrown.message || optional.message;
  const errorMessage = text && maskedMessage({ text });
  return { errorName, ...(location && { location }), ...(errorMessage && { errorMessage }) };
}

const firstWaitMs = 1000;
const longestWaitMs = 60_000;
/** One distinct error: `retryAt` is set while it waits after a failed report, and unset once it is on its way or kept. */
interface Reported { failures: number; retryAt?: number }

/** Which errors may be reported now. A delivered one never again; one whose report failed waits longer each
 * time, up to a minute, and then gives up its place to another error if every place is taken. */
function createReportLimit({ now }: { now(): number }) {
  const known = new Map<string, Reported>();
  const due = (entry: Reported): boolean => entry.retryAt !== undefined && entry.retryAt <= now();
  function hasRoom(): boolean {
    if (known.size < reportLimit) return true;
    const spare = [...known].find(([, entry]) => due(entry));
    return spare !== undefined && known.delete(spare[0]);
  }
  return {
    admit({ key }: { key: string }): boolean {
      const before = known.get(key);
      if (before ? !due(before) : !hasRoom()) return false;
      known.set(key, { failures: before?.failures ?? 0 });
      return true;
    },
    failed({ key }: { key: string }): void {
      const failures = (known.get(key)?.failures ?? 0) + 1;
      known.set(key, { failures, retryAt: now() + Math.min(longestWaitMs, firstWaitMs * 2 ** (failures - 1)) });
    },
  };
}

/** Reports errors nothing else caught. Each distinct name and position (or message, without a position) is kept
 * once, at most 20 per page load, so an error loop (including one caused by reporting) cannot flood. `undelivered`
 * lets a report that was lost be made again when the error next happens. Returns the stop function. */
export function watchUncaughtErrors(required: { host: Window; dropped?(): void;
  report(error: UncaughtError, optional: { undelivered(): void }): void }): () => void {
  const { host, report } = required;
  const dropped = () => { try { required.dropped?.(); } catch { /* A failed counter must never reach the page. */ } };
  const limit = createReportLimit({ now: () => host.performance.now() });
  function send(error: UncaughtError): void {
    const key = [error.errorCode, error.errorName, error.location ?? error.errorMessage].join(' ');
    if (!limit.admit({ key })) return dropped();
    try { report(error, { undelivered: () => limit.failed({ key }) }); }
    catch { /* A diagnostic destination cannot raise another error. */ limit.failed({ key }); dropped(); }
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
