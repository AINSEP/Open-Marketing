/** Splits a diagnostic stream into redacted whole lines, so a secret split across chunks is still caught.
 * A line over the cap is cut at the last space before the cap, so no partial secret is ever written.
 * @example const lines = createRedactedLines({ redact, emit }); lines.push({ chunk: "token=ab" }); lines.push({ chunk: "c\n" });
 * @complexity O(n) time per chunk, at most `maxChars` buffered.
 */
export function createRedactedLines(required: { redact(required: { text: string }): string; emit(required: { line: string }): void }, optional: { maxChars?: number } = {}) {
 const maxChars = optional.maxChars ?? 4096;
 let pending = "";
 let cut = false;

 function append(input: { text: string }): void {
  if (cut) return;
  cut = pending.length + input.text.length > maxChars;
  pending += input.text.slice(0, maxChars - pending.length);
 }

 function flush(): void {
  const text = cut ? `${pending.replace(/\S*$/, "")}[line truncated]` : pending;
  pending = "";
  cut = false;
  const line = required.redact({ text });
  if (line) required.emit({ line });
 }

 function push(input: { chunk: string }): void {
  const [first = "", ...rest] = input.chunk.split("\n");
  append({ text: first });
  for (const part of rest) { flush(); append({ text: part }); }
 }

 return { push, flush };
}
