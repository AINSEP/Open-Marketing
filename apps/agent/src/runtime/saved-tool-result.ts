import { redactValue } from '@jini-ai/core/redaction';
import { secretFieldName, type ToolRequestedPayload, type ToolResultPayload } from '@open-marketing/contracts';

type Output = Extract<ToolResultPayload['result'], { status: 'completed' }>['output'];

/** Half of a run's saved history. The rest stays free for text, tool requests and notices. */
const wholeOutputBytes = 1048576;
/** Large display inputs share a quarter of history, leaving room for results and the reply. */
const wholeInputBytes = 524288;
/** Studio reads the shape of small results, so they stay whole however long the answer gets. */
const smallOutputBytes = 2048;
const shortenedOutputBytes = 4096;
const keptChars = 1024;

/** Save results whole while they fit, then shorten big ones so a long answer can finish.
 * Only saved history is shortened: the assistant always receives the full result.
 * @example savedToolResult({ payload, usedBytes: state.savedToolBytes });
 * @complexity O(b) in the size of one tool result.
 */
export function savedToolResult({ payload, usedBytes }: { payload: ToolResultPayload; usedBytes: number }): { payload: ToolResultPayload; bytes: number } {
 if (payload.result.status !== 'completed') return { payload, bytes: 0 };
 const bytes = jsonBytes({ value: payload.result.output });
 if (bytes <= smallOutputBytes || usedBytes + bytes <= wholeOutputBytes) return { payload, bytes };
 const output = shortenJson({ value: payload.result.output });
 return { payload: { ...payload, result: { status: 'completed', output } }, bytes: jsonBytes({ value: output }) };
}

/** Mask the timeline copy before shortening, which can split a key or remove its field name. */
export function savedToolRequest({ payload, usedBytes }: { payload: ToolRequestedPayload; usedBytes: number },
 { exactSecrets = [] }: { exactSecrets?: readonly (string | undefined)[] } = {}): { payload: ToolRequestedPayload; bytes: number } {
 const input = redactValue({ value: payload.call.input }, { exactSecrets, redactPii: false });
 const bytes = jsonBytes({ value: input });
 const saved = bytes <= smallOutputBytes || usedBytes + bytes <= wholeInputBytes ? input : shortenJson({ value: input });
 return { payload: { ...payload, call: { ...payload.call, input: saved } }, bytes: saved === input ? bytes : jsonBytes({ value: saved }) };
}

/** Prefer the original shape with its long text cut. Data that is still too big becomes a preview. */
function shortenJson({ value }: { value: Output }): Output {
 const shortened = shortenStrings({ value });
 if (jsonBytes({ value: shortened }) <= shortenedOutputBytes) return shortened;
 // A preview is one string, where Studio cannot see field names, so credential values must not enter it.
 return { preview: shortenText({ text: JSON.stringify(value, (key, item: unknown) => hideSecretField({ key, item })) }) };
}

function hideSecretField({ key, item }: { key: string; item: unknown }): unknown { return secretFieldName.test(key) ? '[hidden]' : item; }

function shortenStrings({ value }: { value: Output }): Output {
 if (typeof value === 'string') return shortenText({ text: value });
 if (Array.isArray(value)) return value.map(item => shortenStrings({ value: item }));
 if (value === null || typeof value !== 'object') return value;
 return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shortenStrings({ value: item })]));
}

function shortenText({ text }: { text: string }): string {
 if (text.length <= keptChars) return text;
 const kept = text.slice(0, keptChars).replace(/[\uD800-\uDBFF]$/u, '');
 return kept + '\n[Shortened in saved history: kept ' + formatted({ count: kept.length }) + ' of ' + formatted({ count: text.length }) + ' characters]';
}

function formatted({ count }: { count: number }): string { return count.toLocaleString('en-US'); }

function jsonBytes({ value }: { value: Output }): number { return Buffer.byteLength(JSON.stringify(value)); }
