import { redactValue } from '@jini-ai/core/redaction';
import { z } from 'zod';
import { redactFailureText } from '../failure-detail.js';

export type ModelFailure = { status?: number; vendorMessage: string };

const messageSchema = z.object({ message: z.string().optional(), type: z.string().optional(),
 error: z.union([z.string(), z.object({ message: z.string().optional() })]).optional() });

function parseMessage({ text }: { text: string }) {
 try { return messageSchema.safeParse(JSON.parse(text)).data; }
 catch { /* Non-JSON messages carry no structured model error. */ return undefined; }
}

function messageText({ error, message }: z.infer<typeof messageSchema>): string | undefined {
 return (typeof error === 'string' ? error : error?.message) ?? message;
}

function fallbackText({ text, exactSecrets }: { text: string; exactSecrets: readonly string[] }): string {
 try { return JSON.stringify(redactValue({ value: JSON.parse(text) }, { exactSecrets, policy: 'aggressive' })); }
 catch { /* Plain text remains useful when the payload is not JSON. */ return text; }
}

/** The caller owns cancellation. Keep at most 4 KiB and discard a token cut by the limit. */
async function readFailureBody({ reader }: { reader?: ReadableStreamDefaultReader<Uint8Array> }): Promise<string> {
 const decoder = new TextDecoder();
 let text = '';
 let remaining = 4096;
 while (reader && remaining > 0) {
  const chunk = await reader.read();
  if (chunk.done) return text + decoder.decode();
  const part = chunk.value.subarray(0, remaining);
  text += decoder.decode(part, { stream: true });
  remaining -= part.length;
 }
 return text.replace(/\S+$/u, '');
}

export async function vendorFailure({ status, reader, exactSecrets }: {
 status: number; reader?: ReadableStreamDefaultReader<Uint8Array>; exactSecrets: readonly string[];
}): Promise<ModelFailure> {
 try {
  const text = await readFailureBody({ reader });
  const parsed = parseMessage({ text });
  const message = (parsed && messageText(parsed)) ?? fallbackText({ text, exactSecrets });
  return { status, vendorMessage: redactFailureText({ text: message, exactSecrets, maxChars: 4096 }) || 'The model provider did not return an event stream.' };
 } catch (error) {
  return { ...transportFailure({ error, exactSecrets, timedOut: false }), status };
 }
}

export function vendorFrameFailure({ event, data, status, exactSecrets }: { event: string | null; data: string; status: number; exactSecrets: readonly string[] }): ModelFailure | undefined {
 const parsed = parseMessage({ text: data });
 if (event !== 'error' && parsed?.type !== 'error' && !parsed?.error) return;
 const text = (parsed && messageText(parsed)) ?? fallbackText({ text: data, exactSecrets });
 return { status, vendorMessage: redactFailureText({ text, exactSecrets, maxChars: 4096 }) || 'The model provider reported a stream error.' };
}

const transportErrorSchema = z.object({ message: z.string().optional(), code: z.string().optional() });
export function transportFailure({ error, exactSecrets, timedOut }: { error: unknown; exactSecrets: readonly string[]; timedOut: boolean }): ModelFailure {
 if (timedOut) return { vendorMessage: 'The model provider did not respond before the deadline.' };
 const cause = transportErrorSchema.safeParse(error instanceof Error ? error.cause : undefined).data;
 const outer = transportErrorSchema.safeParse(error).data;
 const text = cause?.message || cause?.code || outer?.message || outer?.code || 'The connection to the model provider failed.';
 return { vendorMessage: redactFailureText({ text, exactSecrets, maxChars: 4096 }) };
}
