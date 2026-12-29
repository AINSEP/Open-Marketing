import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';
import { classifyAgentServiceFailure } from '@jini-ai/agent-runtime';
import { createStreamingRedactor, redactSecrets, type StreamingRedactor } from '@jini-ai/core/redaction';
import { assistantFailureDetailMaxChars } from '@open-marketing/contracts';
import type { CliFailure, ServiceFailure } from '@open-marketing/contracts';
import { z } from 'zod';

export type Failure = Pick<CliFailure, 'category' | 'detail'>;
export type Failed = (required: Failure) => void;

/** Keep credentials scoped to the active attempt, including its bridge token once prepared. */
export function createCliFailureSecrets() {
 const values = new Map<string, readonly string[]>();
 return {
  readExactSecrets({ runId }: { runId: string }): readonly string[] {
   const owned = values.get(runId);
   if (!owned) throw new Error('Run diagnostic redaction values are unavailable');
   return owned;
  },
  retain({ runId, exactSecrets }: { runId: string; exactSecrets: readonly string[] }): () => void {
   values.set(runId, exactSecrets);
   return () => { if (values.get(runId) === exactSecrets) values.delete(runId); };
  },
 };
}

const tailBytes = 2048;
const nativeErrorSchema = z.object({ message: z.string(), code: z.string().regex(/^[A-Z0-9_]{1,64}$/u).optional().catch(undefined) });

/** Only message and a conventional error code cross from Node's error object. */
export function nativeErrorText({ error }: { error: unknown }): string | undefined {
 const parsed = nativeErrorSchema.safeParse(error);
 if (!parsed.success) return;
 const { code, message } = parsed.data;
 return code && !message.includes(code) ? code + ': ' + message : message;
}

const errorEventSchema = z.object({ message: z.string().catch(''), code: z.string().optional().catch(undefined),
 error: z.object({ code: z.string() }).optional().catch(undefined) });

/** Jini's reading of an error or failed-run text. Never give it reply text or Open Marketing's own messages. */
export function serviceFailure({ text }: { text?: string }): ServiceFailure | undefined {
 return (text && classifyAgentServiceFailure({ text })) || undefined;
}

/** An error event names its cause in the message, a vendor code, or both. CLI events nest the code;
 * Jini's HTTP providers send it beside the message, though ProviderTurnEvent does not declare it. */
export function errorEventFailure({ payload }: { payload: unknown }): ServiceFailure | undefined {
 const event = errorEventSchema.safeParse(payload).data;
 return serviceFailure({ text: [event?.code, event?.error?.code, event?.message].filter(Boolean).join(' ') });
}

/** Launches Jini refuses before anything starts. It puts the code on the run's own stream and then throws it, so both readers use this. */
const launchRefusals = { FILESYSTEM_POLICY_UNSUPPORTED: 'unsupported_policy', FILESYSTEM_POLICY_INVALID: 'unsupported_policy',
 NATIVE_TOOL_POLICY_UNSUPPORTED: 'unsupported_policy', NATIVE_TOOL_APPROVAL_REQUIRED: 'unsupported_policy', AGENT_PERMISSION_MODE_INVALID: 'unsupported_policy',
 AGENT_MODEL_UNRESOLVED: 'unsupported_model', AGENT_BINARY_NOT_RESOLVED: 'missing_executable' } as const;

export function launchRefusal({ code }: { code?: string }): CliFailure['category'] | undefined {
 return code && Object.hasOwn(launchRefusals, code) ? launchRefusals[code as keyof typeof launchRefusals] : undefined;
}

/** The refusal an error event carries, if it is one. */
export function errorEventRefusal({ payload }: { payload: unknown }): CliFailure['category'] | undefined {
 return launchRefusal({ code: errorEventSchema.safeParse(payload).data?.error?.code });
}

/** A closing `|<epoch seconds>` is a limit's reset time, but its ten digits alone read as a phone number. */
const resetStamp = /\|[12]\d{9}$/u;

export function redactCliDetail({ text, exactSecrets }: { text?: string; exactSecrets: readonly (string | undefined)[] }): string | undefined {
 if (!text) return;
 const plain = diagnosticText({ text }).trimEnd();
 const stamp = resetStamp.exec(plain)?.[0] ?? '';
 const normalized = exactSecrets.map(secret => secret && diagnosticText({ text: secret }));
 const redacted = redactSecrets({ input: plain.slice(0, plain.length - stamp.length) }, { exactSecrets: normalized, policy: 'aggressive' });
 return (redacted + stamp).trim() || undefined;
}

/** The service's own wording from an error event, redacted and bounded. Without it a refusal Jini cannot
 * classify (a rejected request body, say) reached chat with no cause at all. */
export function errorEventDetail({ payload, exactSecrets }: { payload: unknown; exactSecrets: readonly (string | undefined)[] }): string | undefined {
 const text = errorEventSchema.safeParse(payload).data?.message;
 return redactCliDetail({ text, exactSecrets })?.slice(0, assistantFailureDetailMaxChars);
}

/** Redacted text of a caught error, so the detail says what stopped the answer. */
export function redactedErrorText({ error, exactSecrets }: { error: unknown; exactSecrets: readonly (string | undefined)[] }): string | undefined {
 return redactCliDetail({ text: nativeErrorText({ error }), exactSecrets });
}

function diagnosticText({ text }: { text: string }): string {
 return stripVTControlCharacters(text).replace(/\p{Cc}/gu, ' ');
}

/** Mask exact values across writes before retaining a bounded diagnostic tail. */
export function nativeProcessFailure({ exactSecrets }: { exactSecrets: readonly (string | undefined)[] }) {
 const decoder = new StringDecoder('utf8');
 let redactor: StreamingRedactor | undefined;
 let stderr = Buffer.alloc(0);
 let clipped = false;
 let exit: string | undefined;
 function keep({ text }: { text: string }) {
  const bytes = Buffer.from(text);
  clipped ||= stderr.length + bytes.length > tailBytes;
  stderr = bytes.length >= tailBytes ? Buffer.from(bytes.subarray(-tailBytes))
   : Buffer.concat([stderr.subarray(Math.max(0, stderr.length + bytes.length - tailBytes)), bytes]);
 }
 return {
  stderr({ chunk }: { chunk: Buffer | string }) {
   redactor ??= createStreamingRedactor({ policy: 'exact-only', exactSecrets });
   keep({ text: redactor.push(decoder.write(typeof chunk === 'string' ? Buffer.from(chunk) : chunk)) });
  },
  endStderr() {
   if (redactor) keep({ text: redactor.push(decoder.end()) + redactor.flush() });
  },
  exited({ code, signal }: { code: number | null; signal: string | null }) {
   exit ??= signal ? 'Signal ' + signal : code ? 'Exit code ' + code : undefined;
  },
  detail({ message }: { message?: string }): string | undefined {
   const raw = stderr.toString('utf8');
   // The first token may have been clipped mid-credential.
   const text = clipped ? raw.replace(/^\S+/u, '') : raw;
   const tail = redactCliDetail({ text, exactSecrets });
   const summary = [exit && exit + '.', message].filter(Boolean).join(' ');
   return boundedDetail({ summary, tail });
  },
 };
}

/** Reserve room for the process status, then keep the newest stderr that fits. */
function boundedDetail({ summary, tail }: { summary: string; tail?: string }): string | undefined {
 const space = summary ? ' ' : '';
 const room = assistantFailureDetailMaxChars - summary.length - space.length;
 const suffix = room > 0 && tail ? space + tail.slice(-room).replace(/^[\uDC00-\uDFFF]/u, '') : '';
 return (summary + suffix).slice(0, assistantFailureDetailMaxChars).replace(/[\uD800-\uDBFF]$/u, '').trim() || undefined;
}
