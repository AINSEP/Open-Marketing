/**
 * How a drawn screen sits in a reply. The fence is OM's own, not an engine's, so a saved chat can name
 * the engine and version a screen needs without loading any engine:
 *
 *   ```om-screen openui@1
 *   ...engine source...
 *   ```
 */
import type { ScreenEngineRef } from './contract.js';
import { screenOpenMark } from './slot.js';

export type ReplyPiece =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'open'; readonly index: number; readonly engine: ScreenEngineRef }
  /** `at` is where the text sits in the screen. It also keeps two equal pieces from being equal events:
   * Jini drops an extension event that is a copy of an earlier one in the same reply. */
  | { readonly kind: 'source'; readonly index: number; readonly at: number; readonly text: string }
  | { readonly kind: 'close'; readonly index: number };

const openLine = /^```om-screen ([a-z0-9-]{1,40})@([a-z0-9.-]{1,20})[ \t]*\r?$/;
const closeLine = /^```[ \t]*\r?$/;
const codeFence = /^ {0,3}(?:(`{3,})([^`]*)|(~{3,})(.*))$/;

export function screenFence({ id, version }: ScreenEngineRef): string { return screenOpenMark + id + '@' + version; }

interface SplitState { inScreen: boolean; count: number; length: number; held: string; midLine: boolean; out: ReplyPiece[];
  /** The line of ordinary text being read, and the fence of the ordinary code block it is in. */
  current: string; code: string }

/** Splits a reply that arrives in pieces. Only the start of a line that could still open or close a
 * screen is held back, so ordinary text is passed on as it arrives. Nothing is held inside an ordinary
 * code block: text held there would come out after later events and draw a second, empty block.
 * @complexity O(characters) across all pushes.
 */
export function createReplySplitter() {
  const state: SplitState = { inScreen: false, count: 0, length: 0, held: '', midLine: false, out: [], current: '', code: '' };
  const drain = (): ReplyPiece[] => state.out.splice(0);
  return {
    push({ text }: { text: string }): ReplyPiece[] {
      for (const chunk of text.split(/(?<=\n)/)) take({ state, chunk });
      return drain();
    },
    /** The reply ended: whatever was held is either a closing fence or ordinary content. */
    end(): ReplyPiece[] {
      if (state.held) line({ state, line: state.held, newline: '' });
      state.held = '';
      return drain();
    },
  };
}

function take({ state, chunk }: { state: SplitState; chunk: string }): void {
  if (!chunk) return;
  const ends = chunk.endsWith('\n');
  if (state.midLine) { content({ state, text: chunk }); state.midLine = !ends; return; }
  state.held += chunk;
  if (ends) {
    const whole = state.held.slice(0, -1);
    state.held = '';
    line({ state, line: whole, newline: '\n' });
    return;
  }
  if (mayBeFence({ state, start: state.held })) return;
  content({ state, text: state.held });
  state.held = '';
  state.midLine = true;
}

function mayBeFence({ state, start }: { state: SplitState; start: string }): boolean {
  if (state.inScreen) return '```'.startsWith(start) || /^```[ \t]*\r?$/.test(start);
  return !state.code && (screenOpenMark.startsWith(start) || start.startsWith(screenOpenMark));
}

function line({ state, line: text, newline }: { state: SplitState; line: string; newline: string }): void {
  const opened = state.inScreen || state.code ? null : openLine.exec(text);
  if (opened) {
    state.inScreen = true;
    state.length = 0;
    state.out.push({ kind: 'open', index: state.count, engine: { id: opened[1]!, version: opened[2]! } });
    return;
  }
  if (state.inScreen && closeLine.test(text)) {
    state.inScreen = false;
    state.out.push({ kind: 'close', index: state.count++ });
    return;
  }
  content({ state, text: text + newline });
}

function content({ state, text }: { state: SplitState; text: string }): void {
  if (!state.inScreen) {
    state.out.push({ kind: 'text', text });
    state.current += text;
    if (!text.endsWith('\n')) return;
    state.code = fenceAfter({ open: state.code, line: state.current.slice(0, -1).replace(/\r$/, '') });
    state.current = '';
    return;
  }
  state.out.push({ kind: 'source', index: state.count, at: state.length, text });
  state.length += text.length;
}

/** The open code fence once this line is read. A block closes on its own mark, at least as long. */
function fenceAfter({ open, line: text }: { open: string; line: string }): string {
  const found = codeFence.exec(text);
  const mark = found?.[1] ?? found?.[3];
  if (!mark) return open;
  if (!open) return mark;
  return mark.startsWith(open) && !(found?.[2] ?? found?.[4])?.trim() ? '' : open;
}

/** A whole, saved reply. */
export function splitReply({ text }: { text: string }): ReplyPiece[] {
  const splitter = createReplySplitter();
  return [...splitter.push({ text }), ...splitter.end()];
}
