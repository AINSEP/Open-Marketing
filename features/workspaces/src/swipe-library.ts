import { z } from 'zod';
import { idSchema, type Outcome } from '@open-marketing/contracts';

export const swipeEntryLimit = 16;
// The existing workspace settings row has the same 4 KiB UTF-8 bound.
const libraryBytes = 4096;
const tag = z.string().trim().min(1).max(40);
const link = z.url({ protocol: /^https?$/ }).max(1024).refine(value => {
  const url = URL.parse(value);
  return url !== null && !url.username && !url.password;
});

export const swipeAddInput = z.strictObject({
  title: z.string().trim().min(1).max(120).describe('Title supplied by the user.'),
  sourceLink: link.describe('HTTP or HTTPS source link supplied by the user.'),
  note: z.string().min(1).max(1000).describe('The user’s own note.'),
  tags: z.array(tag).max(8).default([]).describe('Up to eight tags supplied by the user.'),
});
export const swipeSearchInput = z.strictObject({
  query: z.string().trim().min(1).max(120).optional().describe('Case-insensitive text to match in the title, source link, note or tags.'),
  tag: tag.optional().describe('Exact tag match, case-insensitive.'),
});
export const swipeRemoveInput = z.strictObject({ id: idSchema.describe('Entry ID from the swipe library.') });

const swipeEntry = swipeAddInput.extend({ id: idSchema });
export const swipeEntries = z.array(swipeEntry).max(swipeEntryLimit);
export type SwipeEntry = z.infer<typeof swipeEntry>;
export type SwipeAddInput = z.infer<typeof swipeAddInput>;
export type SwipeSearchInput = z.infer<typeof swipeSearchInput>;

const normalized = ({ text }: { text: string }) => text.normalize('NFC').toLowerCase();

export function findSwipeEntries({ entries, filter }: { entries: SwipeEntry[]; filter: SwipeSearchInput }) {
  const query = normalized({ text: filter.query ?? '' });
  const tag = normalized({ text: filter.tag ?? '' });
  return entries.filter(entry => {
    if (tag && !entry.tags.some(text => normalized({ text }) === tag)) return false;
    return !query || [entry.title, entry.sourceLink, entry.note, ...entry.tags].some(text => normalized({ text }).includes(query));
  });
}

function sameEntry({ left, right }: { left: SwipeEntry; right: SwipeEntry }): boolean {
  return left.title === right.title && left.sourceLink === right.sourceLink && left.note === right.note
    && JSON.stringify(left.tags) === JSON.stringify(right.tags);
}

/** Check capacity and replay before publishing a new snapshot. An unchanged replay does not write. */
export function appendSwipeEntry({ entries, entry }: { entries: SwipeEntry[]; entry: SwipeEntry }): Outcome<SwipeEntry[]> {
  const prior = entries.find(item => item.id === entry.id);
  if (prior) return sameEntry({ left: prior, right: entry }) ? { ok: true, value: entries }
    : { ok: false, error: { code: 'conflict', message: 'This swipe entry ID is already in use.', retryable: false } };
  const next = [entry, ...entries];
  if (next.length > swipeEntryLimit || new TextEncoder().encode(JSON.stringify(next)).length > libraryBytes)
    return { ok: false, error: { code: 'limit_exceeded', message: 'The swipe library is full. Remove an entry before adding another.', retryable: false } };
  return { ok: true, value: next };
}
