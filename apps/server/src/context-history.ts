/** Fit saved chat history into the run context's byte budget. The saved chat is never changed. */
import { assistantContextMaxBytes, assistantHistoryBytes, assistantHistoryMessages, type AssistantContext } from '@open-marketing/contracts';

type Message = AssistantContext['messages'][number];
const maxMessageChars = 65_536;
/** Room for what acceptance adds after history is chosen. */
const workspaceTimeBytes = 512;
const attachmentBytes = 2048;
const shortenedMarker = '\n\n[... part of this message was left out to fit the size limit ...]\n\n';

/** Newest messages first until the budget is spent, returned in chat order. The newest one is
 * shortened rather than dropped when it cannot fit alone. @complexity O(history bytes * log n).
 */
export function fitContext(required: { context: Omit<AssistantContext, 'messages'>; history: Message[] }, options: { attachmentCount?: number; historyBytes?: number } = {}) {
 const { context, history } = required;
 const envelope = encodedBytes({ value: { ...context, messages: [], earlierOmitted: true } });
 const reserved = workspaceTimeBytes + (options.attachmentCount ?? 0) * attachmentBytes;
 const budget = Math.min(options.historyBytes ?? assistantHistoryBytes, assistantContextMaxBytes);
 const messages = newestThatFit({ messages: history.slice(-assistantHistoryMessages), maxBytes: budget - envelope - reserved });
 return { ...context, messages, ...(messages.length < history.length ? { earlierOmitted: true as const } : {}) };
}

function newestThatFit(required: { messages: Message[]; maxBytes: number }): Message[] {
 const kept: Message[] = [];
 let remaining = required.maxBytes;
 for (const message of required.messages.toReversed()) {
  // One byte for the array separator.
  const size = encodedBytes({ value: message }) + 1;
  if (size > remaining) {
   if (!kept.length) kept.push(shorten({ message, maxBytes: remaining - 1 }));
   break;
  }
  kept.push(message);
  remaining -= size;
 }
 return kept.reverse();
}

/** Keep the longest start and end of the text whose encoded message fits. */
function shorten(required: { message: Message; maxBytes: number }): Message {
 let low = 0;
 let high = Math.min(required.message.text.length, maxMessageChars - shortenedMarker.length);
 while (low < high) {
  const middle = Math.ceil((low + high) / 2);
  if (encodedBytes({ value: clip({ message: required.message, keep: middle }) }) <= required.maxBytes) low = middle;
  else high = middle - 1;
 }
 return clip({ message: required.message, keep: low });
}

/** Neither cut leaves half of a surrogate pair. */
function clip(required: { message: Message; keep: number }): Message {
 const { text } = required.message;
 const head = text.slice(0, Math.ceil(required.keep / 2)).replace(/[\uD800-\uDBFF]$/, '');
 const tail = text.slice(text.length - Math.floor(required.keep / 2)).replace(/^[\uDC00-\uDFFF]/, '');
 return { ...required.message, text: head + shortenedMarker + tail };
}

function encodedBytes(required: { value: object }): number {
 return Buffer.byteLength(JSON.stringify(required.value));
}
