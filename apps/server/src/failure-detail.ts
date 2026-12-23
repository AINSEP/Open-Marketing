import { stripVTControlCharacters } from 'node:util';
import { assistantFailureDetailMaxChars, browserLogCause, type CallContext, type ObserverPort } from '@open-marketing/contracts';
import { redactSecrets } from '@jini-ai/core/redaction';

export function redactFailureText({ text = '', exactSecrets = [], maxChars = assistantFailureDetailMaxChars }: { text?: string; exactSecrets?: readonly string[]; maxChars?: number }): string {
 const plain = diagnosticText({ text });
 const escaped = exactSecrets.flatMap(secret => [diagnosticText({ text: secret }), JSON.stringify(secret).slice(1, -1)]);
 return redactSecrets({ input: plain }, { exactSecrets: [...exactSecrets, ...escaped], policy: 'aggressive' })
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


/** Keep the cause of a degraded operation on the server, outside its reply or tool result. */
export function observeFailureCause({ observer, context, operation, error }: {
 observer: ObserverPort; context: CallContext; operation: string; error: unknown;
}, options?: { credentialRead?: true }): undefined {
 const name = error instanceof Error && /^[A-Za-z]{1,48}(?:Error|Exception)$|^Error$/.test(error.name) ? error.name : 'Error';
 const code = error instanceof Error && 'code' in error && typeof error.code === 'string' && /^[A-Z][A-Z0-9_]{1,39}$/.test(error.code) ? error.code : undefined;
 // Credential readers may throw arbitrary secret values; their error class and code are enough.
 const detail = !options?.credentialRead && error instanceof Error ? redactFailureText({ text: browserLogCause({ text: error.message }), maxChars: 400 }) : '';
 try {
  observer.observe({ operation, outcome: 'unavailable', correlationId: context.correlationId, traceId: context.traceId, runId: context.runId,
   vendorMessage: [name, code, detail].filter(Boolean).join(' ') });
 } catch { /* Diagnostics cannot break the operation reporting the error. */ }
 return undefined;
}
