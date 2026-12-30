/** Moves screens out of a reply's text into Jini extension events, one render slot per screen. */
import type { AgentEvent } from '@jini-ai/chat';
import { createReplySplitter, splitReply, type ReplyPiece } from './reply.js';

export const screenSlotName = 'om.screen';
export type ScreenEvent = Extract<ReplyPiece, { kind: 'open' | 'source' | 'close' }>;

function pieceEvent({ piece }: { piece: ReplyPiece }): AgentEvent {
  if (piece.kind === 'text') return { kind: 'text', text: piece.text };
  return { kind: 'ext', name: screenSlotName, data: piece };
}

export function screenSlotKey({ data }: { data: unknown }): string | undefined {
  const index = (data as { index?: unknown } | null)?.index;
  return typeof index === 'number' ? 'screen-' + index : undefined;
}

/** The screen one slot's events describe. `closed` is false for a reply that ended inside the fence. */
export function foldScreen({ events }: { events: readonly unknown[] }) {
  const screen = { engine: { id: '', version: '' }, source: '', closed: false };
  for (const event of events as readonly ScreenEvent[]) {
    if (event.kind === 'open') screen.engine = event.engine;
    // Written by position, so a replay that cuts the reply differently overwrites instead of repeating.
    else if (event.kind === 'source') screen.source = screen.source.slice(0, event.at) + event.text + screen.source.slice(event.at + event.text.length);
    else screen.closed = true;
  }
  return screen;
}

/** A finished event list. Neighbouring text is joined again so the reply reads as it was written. */
export function splitEvents({ events }: { events: readonly AgentEvent[] }): AgentEvent[] {
  const splitter = createReplySplitter();
  const out: AgentEvent[] = [];
  for (const event of events) {
    if (event.kind === 'text') append({ out, pieces: splitter.push({ text: event.text }) });
    else out.push(event);
  }
  append({ out, pieces: splitter.end() });
  return out;
}

function append({ out, pieces }: { out: AgentEvent[]; pieces: ReplyPiece[] }): void {
  for (const piece of pieces) {
    const last = out.at(-1);
    if (piece.kind === 'text' && last?.kind === 'text') out[out.length - 1] = { kind: 'text', text: last.text + piece.text };
    else out.push(pieceEvent({ piece }));
  }
}

/** The reply's words without its screens, or null when it has none. */
export function textWithoutScreens({ text }: { text: string }): string | null {
  const pieces = splitReply({ text });
  if (!pieces.some(piece => piece.kind === 'open')) return null;
  return pieces.flatMap(piece => piece.kind === 'text' ? [piece.text] : []).join('');
}

export function liveSplitter() {
  const splitter = createReplySplitter();
  return {
    push: ({ text }: { text: string }) => splitter.push({ text }).map(piece => pieceEvent({ piece })),
    end: () => splitter.end().map(piece => pieceEvent({ piece })),
  };
}
