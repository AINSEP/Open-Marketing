import { getSystemErrorMap, stripVTControlCharacters } from 'node:util';
import { assistantFailureDetailMaxChars, browserLogCause, type CallContext, type ObserverPort } from '@open-marketing/contracts';
import { redactSecrets } from '@jini-ai/core/redaction';
import { internationalPhone, maskErrorText } from './observability/error-text.js';

export function redactFailureText({ text = '', exactSecrets = [], maxChars = assistantFailureDetailMaxChars }: { text?: string; exactSecrets?: readonly string[]; maxChars?: number }): string {
 const plain = diagnosticText({ text });
 const escaped = exactSecrets.flatMap(secret => [diagnosticText({ text: secret }), JSON.stringify(secret).slice(1, -1)]);
 return redactSecrets({ input: plain }, { exactSecrets: [...exactSecrets, ...escaped], policy: 'aggressive', extraPatterns: [internationalPhone] })
  .trim().slice(0, maxChars).replace(/[\uD800-\uDBFF]$/u, '').trim();
}

function diagnosticText({ text }: { text: string }): string {
 return stripVTControlCharacters(text).replace(/\p{Cc}/gu, ' ');
}

/** Boot credentials and secret-valued environment bindings are already known to this host. */
export function serverFailureSecrets({ env, ownerToken, sessionTokens }: {
    env: Readonly<Record<string, string | undefined>>; ownerToken: string; sessionTokens: readonly string[];
}): string[] {
    const secrets = Object.entries(env).flatMap(([name, value]) =>
        value && /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD)(?:_|$)/i.test(name) ? [value] : []);
    return [...new Set([ownerToken, ...sessionTokens, ...secrets])];
}


const knownErrorNames = new Set(['Error', 'TypeError', 'RangeError', 'SyntaxError', 'ReferenceError',
 'JobStoreError', 'AggregateError', 'AbortError', 'TimeoutError', 'ZodError', 'SqliteError']);
const knownErrorCodes = new Set([...Array.from(getSystemErrorMap().values(), ([code]) => code),
 'unavailable', 'ABORT_ERR', 'SQLITE_BUSY', 'SQLITE_LOCKED', 'SQLITE_CONSTRAINT', 'ERR_ENCODING_INVALID_ENCODED_DATA']);

/** For paths that may receive personal data or secrets, record only known error classes and codes. */
export function failureCauseClass({ error }: { error: unknown }): string {
 try {
  const outer = classAndCode({ error });
  return error instanceof Error && error.cause !== undefined ? outer + ' <- ' + classAndCode({ error: error.cause }) : outer;
 } catch { /* Foreign errors may have throwing getters. */ return 'Error'; }
}

function classAndCode({ error }: { error: unknown }): string {
 if (!(error instanceof Error)) return 'Error';
 const name = knownErrorNames.has(error.name) ? error.name : 'Error';
 const code = 'code' in error && typeof error.code === 'string' && knownErrorCodes.has(error.code) ? error.code : '';
 return code ? name + ' ' + code : name;
}

/** Only source coordinates, without directories, arguments or the exception's first line. */
function causeFrames({ error }: { error: unknown }): string {
 if (!(error instanceof Error)) return '';
 const frames = error.stack?.split('\n').slice(1, 9).flatMap(line => {
  const source = /^\s+at .*[/\\]([\w.-]{1,96}\.[cm]?[jt]sx?:\d+:\d+)\)?$/.exec(line);
  return source ? ['at ' + source[1]] : [];
 });
 return maskErrorText({ text: frames?.join(' ') ?? '' });
}

const systemMessages = new Map(getSystemErrorMap().values());

/** Private exceptions may contain arbitrary user text. Use the system's own description
 * and source coordinates only in the local log. Keep ordinary observer receipts unchanged. */
export function privateCause({ observer, error }: { observer: ObserverPort & { includeMaskedCause?: true }; error: unknown }) {
 const vendorMessage = failureCauseClass({ error });
 if (!observer.includeMaskedCause) return { vendorMessage };
 const code = vendorMessage.split(' ')[1];
 const message = (code && systemMessages.get(code)) || '[private message]';
 return { vendorMessage, cause: { message, stack: causeFrames({ error }) } };
}

/** Keep the cause of a degraded operation on the server, outside its reply or tool result. */
export function observeFailureCause({ observer, context, operation, error }: {
 observer: ObserverPort; context: Pick<CallContext, 'correlationId' | 'traceId' | 'runId'>; operation: string; error: unknown;
}, options?: { classOnly?: true }): undefined {
 try {
  if (options?.classOnly) {
   observer.observe({ operation, outcome: 'unavailable', correlationId: context.correlationId, traceId: context.traceId, runId: context.runId,
    ...privateCause({ observer, error }) });
   return undefined;
  }
  const name = error instanceof Error && /^[A-Za-z]{1,48}(?:Error|Exception)$|^Error$/.test(error.name) ? error.name : 'Error';
  const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(error.code) ? error.code : undefined;
  const detail = error instanceof Error ? redactFailureText({ text: maskErrorText({ text: browserLogCause({ text: error.message }) }), maxChars: 400 }) : '';
  observer.observe({ operation, outcome: 'unavailable', correlationId: context.correlationId, traceId: context.traceId, runId: context.runId,
   vendorMessage: [name, code, detail, causeFrames({ error })].filter(Boolean).join(' ') });
 } catch { /* Diagnostics cannot break the operation reporting the error. */ }
 return undefined;
}
