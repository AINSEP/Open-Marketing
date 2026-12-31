/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { useReports } from '../src/pages/reports/model/reports.hooks.js';
import { useDraftsAndReviews } from '../src/pages/addons/model/reviews.hooks.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

function post(id: string, state = 'scheduled') {
  return { scheduleId: id, revision: 1, scheduledAt: 0, timeZone: 'UTC', state, imageMode: 'publish',
    image: { assetId: id, title: id }, publisher: { accountId: 'account', arguments: { text: id } }, reviewOperationId: id };
}
function draft(id: string) {
  return { draftId: id, revision: 1, recipient: null, subject: id, body: id, state: 'draft' };
}
function report(id: string) {
  return { reportId: id, name: id, revision: 1, updatedAt: 1, spec: {} };
}
function fixture(read: (name: string, cursor: unknown) => unknown) {
  const host = testRuntime();
  const api: StudioApiPort = { ...createSampleStudioApi(host),
    async tool({ call }) {
      const output = read(call.name, (call.input as { cursor?: string }).cursor);
      return { ok: true, value: { status: 'completed', output: output as never } };
    },
  };
  const props = { api, runtime: host.runtime, mail: {} } as Parameters<typeof useDraftsAndReviews>[0];
  return { props, host };
}

it('continues after a full page of reports and retains the first page', async () => {
  const { props } = fixture((_, cursor) => cursor === 'older'
    ? { items: [report('old')], cursor: null }
    : { items: Array.from({ length: 50 }, (_, i) => report('report-' + i)), cursor: 'older' });
  const { result } = renderHook(() => useReports(props));
  await waitFor(() => expect(result.current.cards).toHaveLength(50));
  expect(result.current.hasMore).toBe(true);
  await act(async () => result.current.loadMore());
  expect(result.current.cards).toHaveLength(51);
  expect(result.current.cards.at(-1)?.report.reportId).toBe('old');
  expect(result.current.hasMore).toBe(false);
});

it('keeps separate cursors for drafts and image reviews across refresh', async () => {
  const { props } = fixture((name, cursor) => {
    const row = name === 'om_posts_list' ? post : draft;
    return cursor === name ? { items: [row('older')], cursor: null }
      : { items: Array.from({ length: 20 }, (_, i) => row('item-' + i)), cursor: name };
  });
  const { result } = renderHook(() => useDraftsAndReviews(props));
  await waitFor(() => expect(result.current.posts).toHaveLength(20));
  expect(result.current.hasMorePosts).toBe(true);
  await act(async () => result.current.loadMorePosts());
  expect(result.current.posts.at(-1)?.scheduleId).toBe('older');
  expect(result.current.drafts).toHaveLength(20);
  expect(result.current.hasMoreDrafts).toBe(true);
  await act(async () => result.current.loadMoreDrafts());
  await act(async () => result.current.refresh());
  expect(result.current.drafts.at(-1)?.draftId).toBe('older');
  expect(result.current.posts).toHaveLength(21);
  expect(result.current.hasMorePosts).toBe(false);
});

