import { stripVTControlCharacters } from 'node:util';
import { assistantFailureDetailMaxChars } from '@open-marketing/contracts';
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
