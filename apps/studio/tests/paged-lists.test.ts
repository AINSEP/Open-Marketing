/** @vitest-environment jsdom */
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { createSampleStudioApi, type StudioApiPort } from '../src/shared/api/index.js';
import { useReports } from '../src/pages/reports/model/reports.hooks.js';
import { useDraftsAndReviews } from '../src/pages/addons/model/reviews.hooks.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

function post({ id, state = 'scheduled' }: { id: string; state?: string }) {
  return { scheduleId: id, revision: 1, scheduledAt: 0, timeZone: 'UTC', state, imageMode: 'publish',
    image: { assetId: id, title: id }, publisher: { accountId: 'account', arguments: { text: id } }, reviewOperationId: id };
}
function draft({ id }: { id: string }) {
  return { draftId: id, revision: 1, recipient: null, subject: id, body: id, state: 'draft' };
}
function report({ id }: { id: string }) {
  return { reportId: id, name: id, revision: 1, updatedAt: 1, spec: {} };
}
function fixture({ read }: { read(request: { name: string; cursor: unknown }): unknown }) {
  const host = testRuntime();
  const api: StudioApiPort = { ...createSampleStudioApi(host),
    async tool({ call }) {
      const output = read({ name: call.name, cursor: (call.input as { cursor?: string }).cursor });
      return { ok: true, value: { status: 'completed', output: output as never } };
    },
  };
  const props = { api, runtime: host.runtime, mail: {} } as Parameters<typeof useDraftsAndReviews>[0];
  return { props, host };
}

it('continues after a full page of reports and retains the first page', async () => {
  const { props } = fixture({ read: ({ cursor }) => cursor === 'older'
    ? { items: [report({ id: 'old' })], cursor: null }
    : { items: Array.from({ length: 50 }, (_, i) => report({ id: 'report-' + i })), cursor: 'older' } });
  const { result } = renderHook(() => useReports(props));
  await waitFor(() => expect(result.current.cards).toHaveLength(50));
  expect(result.current.hasMore).toBe(true);
  await act(async () => result.current.loadMore());
  expect(result.current.cards).toHaveLength(51);
  expect(result.current.cards.at(-1)?.report.reportId).toBe('old');
  expect(result.current.hasMore).toBe(false);
});

it('keeps separate cursors for drafts and image reviews across refresh', async () => {
  const { props } = fixture({ read: ({ name, cursor }) => {
    const row = name === 'om_posts_list' ? post : draft;
    return cursor === name ? { items: [row({ id: 'older' })], cursor: null }
      : { items: Array.from({ length: 20 }, (_, i) => row({ id: 'item-' + i })), cursor: name };
  } });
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

it.each(['mail', 'social'])('preserves the other list when %s fails', async failed => {
  const { props } = fixture({ read: ({ name }) => {
    const social = name === 'om_posts_list';
    if (social === (failed === 'social')) return null;
    return { items: [social ? post({ id: 'visible' }) : draft({ id: 'visible' })] };
  } });
  const { result } = renderHook(() => useDraftsAndReviews(props));
  await waitFor(() => expect(result.current.error).toBeTruthy());
  const rows = failed === 'mail' ? result.current.posts : result.current.drafts;
  expect(rows).toHaveLength(1);
  expect(result.current.mailError).toBe(failed === 'mail' ? result.current.error : '');
  expect(result.current.socialError).toBe(failed === 'social' ? result.current.error : '');
});

it.each(['scheduled', 'awaiting_approval', 'publishing', 'processing'])('polls %s until publication is terminal', async state => {
  let reads = 0;
  const { props, host } = fixture({ read: ({ name }) => name === 'om_posts_list'
    ? { items: [post({ id: 'pending', state: ++reads === 1 ? state : 'published' })] } : { items: [] } });
  const { result } = renderHook(() => useDraftsAndReviews(props));
  await waitFor(() => expect(result.current.posts[0]?.state).toBe(state));
  await act(async () => host.advance({ ms: 2000 }));
  expect(result.current.posts[0]?.state).toBe('published');
  expect(host.pending()).toBe(0);
});

it('continues polling after a temporary social read failure', async () => {
  let reads = 0;
  const { props, host } = fixture({ read: ({ name }) => {
    if (name !== 'om_posts_list') return { items: [] };
    if (++reads === 2) return null;
    return { items: [post({ id: 'pending', state: reads === 1 ? 'scheduled' : 'published' })] };
  } });
  const { result } = renderHook(() => useDraftsAndReviews(props));
  await waitFor(() => expect(result.current.posts[0]?.state).toBe('scheduled'));
  await act(async () => host.advance({ ms: 2000 }));
  expect(result.current.error).toBeTruthy();
  await act(async () => host.advance({ ms: 2000 }));
  expect(result.current.posts[0]?.state).toBe('published');
});
