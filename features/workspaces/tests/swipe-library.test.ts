import { expect, it } from 'vitest';
import { appendSwipeEntry, findSwipeEntries, swipeEntryLimit } from '../src/swipe-library.js';

const entry = { id: 'one', title: 'Café', sourceLink: 'https://example.test', note: 'Blue', tags: ['Retail'] };

it('combines normalized search with exact tag matching and preserves replay identity', () => {
  const entries = [entry];
  expect(findSwipeEntries({ entries, filter: { query: 'CAFE\u0301', tag: 'retail' } })).toEqual(entries);
  expect(findSwipeEntries({ entries, filter: { query: 'blue', tag: 'ret' } })).toEqual([]);
  const replay = appendSwipeEntry({ entries, entry });
  expect(replay.ok && replay.value).toBe(entries);
  expect(appendSwipeEntry({ entries, entry: { ...entry, note: 'Red' } })).toMatchObject({ error: { code: 'conflict' } });
});

it('limits both entry count and serialized UTF-8 bytes without mutating the snapshot', () => {
  const entries = Array.from({ length: swipeEntryLimit }, (_, index) => ({ ...entry, id: String(index) }));
  expect(appendSwipeEntry({ entries, entry })).toMatchObject({ error: { code: 'limit_exceeded' } });
  expect(appendSwipeEntry({ entries: entries.slice(0, 12), entry: { ...entry, note: '界'.repeat(1000) } }))
    .toMatchObject({ error: { code: 'limit_exceeded' } });
  expect(appendSwipeEntry({ entries: entries.slice(1), entry })).toEqual({ ok: true, value: [entry, ...entries.slice(1)] });
  expect(entries).toHaveLength(swipeEntryLimit);
});
