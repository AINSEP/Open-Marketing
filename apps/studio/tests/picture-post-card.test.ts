/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import type { ConfirmationCard } from '@open-marketing/contracts';
import { ApprovalCard } from '../src/features/approve/index.js';
import { DraftsAndReviews } from '../src/pages/addons/ui/DraftsAndReviews.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { sampleCards } from '../src/shared/api/sample-data.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);

const caption = 'Picture caption. '.repeat(200).trim();
const contentUrl = ({ id }: { id: string }) => '/api/media/' + id + '/content';

function pictureCard(required: { decision?: 'approved' } = {}) {
  const { runtime } = testRuntime();
  const sample = createSampleStudioApi({ runtime });
  const api = { ...sample, media: { ...sample.media, contentUrl } } as StudioApiPort;
  const card: ConfirmationCard = { ...sampleCards({ clock: runtime.clock })[1], ...required, classification: 'write',
    arguments: { tool: 'om_posts_schedule', input: {}, picture: { assetId: 'photo-1', sha256: 'a'.repeat(64), caption } },
    reviewTitle: 'Publish this post by itself at the scheduled time?',
    reviewFacts: [{ label: 'Post text', value: caption.slice(0, 2000) + ' … (full text in details)' },
      { label: 'Account', value: 'account-1 · Fixture feed' }, { label: 'Publishes at', value: 'Friday at 9:00 AM (UTC)' }] };
  return { api, runtime, card };
}

it.each([{}, { decision: 'approved' as const }])('shows the picture and the whole caption on a picture post card %#', required => {
  const { api, runtime, card } = pictureCard(required);
  render(createElement(ApprovalCard, { card, api, runtime, sample: false }));
  expect(screen.getByRole('img', { name: 'Image', hidden: true }).getAttribute('src')).toBe('/api/media/photo-1/content');
  expect(screen.getByText(caption, { selector: 'figcaption' })).toBeTruthy();
  expect(screen.queryByText(/full text in details/, { selector: 'dd' })).toBeNull();
  expect(screen.getByText('account-1 · Fixture feed')).toBeTruthy();
  expect(screen.getByText('Friday at 9:00 AM (UTC)')).toBeTruthy();
});

function reviews({ state }: { state: string }) {
  const { api: base, runtime, card } = pictureCard();
  const post = { scheduleId: 'picture', revision: 1, scheduledAt: 0, timeZone: 'UTC', state, imageMode: 'publish', destination: 'Fixture feed',
    image: { assetId: 'photo-1', title: 'Tune-up photo' }, publisher: { accountId: 'account-1', arguments: { text: 'Exact caption' } },
    reviewOperationId: card.operationId, ...(state === 'awaiting_approval' ? { cardId: card.cardId } : {}) };
  const api = { ...base, approvalCard: async () => ({ ok: true, value: card }),
    tool: async ({ call }: { call: { name: string } }) => ({ ok: true, value: { status: 'completed',
      output: { items: call.name === 'om_posts_list' ? [post] : [] } } }) } as unknown as StudioApiPort;
  render(createElement(DraftsAndReviews, { api, runtime, mail: {} } as unknown as Parameters<typeof DraftsAndReviews>[0]));
}

it('asks to allow, not to mark reviewed, on a due picture post', async () => {
  reviews({ state: 'awaiting_approval' });
  expect(await screen.findByRole('button', { name: 'Allow' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Mark reviewed' })).toBeNull();
});

it.each([
  ['scheduled', 'Scheduled to publish'],
  ['published', 'Published'],
])('describes a %s picture post as a publication, not a review', async (state, words) => {
  reviews({ state });
  expect(await screen.findByText(words)).toBeTruthy();
  expect(screen.getByText('Publishes at')).toBeTruthy();
});
