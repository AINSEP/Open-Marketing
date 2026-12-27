import { createStreamingRedactor } from "@jini-ai/core/redaction";

/** Adapt the shared streaming redactor to the line-based log callback.
 * @example const lines = createRedactedLines({ redact, emit }); lines.push({ chunk: "token=ab" }); lines.push({ chunk: "c\n" });
 * @complexity O(n) per chunk, with only the shared redactor's bounded output prefix carried forward.
 */
export function createRedactedLines(required: { redact(required: { text: string }): string; emit(required: { line: string }): void }, optional: { maxChars?: number } = {}) {
 const redactor = createStreamingRedactor({ lines: true, maxHold: optional.maxChars ?? 4096, redactPii: false });
 let prefix = "";

 function emitLines({ text }: { text: string }): void {
  const lines = (prefix + text).split("\n");
  // The shared redactor can emit the safe prefix of a cut line before its newline arrives.
  prefix = lines.pop() ?? "";
  for (const text of lines) {
   // Keep the log's stricter URL and opaque value masking and omit blank records.
   const line = required.redact({ text });
   if (line) required.emit({ line });
  }
 }

 return {
  push: ({ chunk }: { chunk: string }) => emitLines({ text: redactor.push(chunk) }),
  flush: () => emitLines({ text: redactor.flush() + "\n" }),
 };
}
