import type { ToolResultPayload } from '@open-marketing/contracts';

type Output = Extract<ToolResultPayload['result'], { status: 'completed' }>['output'];

/** Half of a run's saved history. The rest stays free for text, tool requests and notices. */
const wholeOutputBytes = 1048576;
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
 const bytes = jsonBytes({ output: payload.result.output });
 if (bytes <= smallOutputBytes || usedBytes + bytes <= wholeOutputBytes) return { payload, bytes };
 const output = shortenOutput({ output: payload.result.output });
 return { payload: { ...payload, result: { status: 'completed', output } }, bytes: jsonBytes({ output }) };
}

/** Prefer the original shape with its long text cut. Data that is still too big becomes a preview. */
function shortenOutput({ output }: { output: Output }): Output {
 const shortened = shortenStrings({ value: output });
 return jsonBytes({ output: shortened }) <= shortenedOutputBytes ? shortened : { preview: shortenText({ text: JSON.stringify(output) }) };
}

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

function jsonBytes({ output }: { output: Output }): number { return Buffer.byteLength(JSON.stringify(output)); }
