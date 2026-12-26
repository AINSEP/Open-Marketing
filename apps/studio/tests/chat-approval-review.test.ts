/** @vitest-environment jsdom */
import { createElement } from 'react';
import { cleanup, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { browserCommitSchema, campaignActivationName, campaignActivationReviewSchema, type ConfirmationCard } from '@open-marketing/contracts';
import { ApprovalCard } from '../src/features/approve/index.js';
import { ChatApproval } from '../src/widgets/om-chat/ChatApproval.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import { renderWithStudioUi as render } from './support/render.js';
import { testRuntime } from './support/runtime.js';

afterEach(cleanup);
const exact = ['allow', 'cancel'] as const;
const expiresAt = 301000;

function showReview({ args, classification }: { args: ConfirmationCard['arguments']; classification: ConfirmationCard['classification'] }) {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const card: ConfirmationCard = { cardId: 'review-card', operationId: 'review-operation', argumentsDigest: 'a'.repeat(64), expiresAt,
    arguments: args, classification, allowedChoices: [...exact] };
  render(createElement(ChatApproval, { card, api, runtime, sample: false }));
  return screen.getByRole('article');
}

const operations: { args: ConfirmationCard['arguments']; classification: ConfirmationCard['classification']; title: string; visible: string[] }[] = [
  { args: { tool: 'om_conversations_delete', input: { conversationId: 'old-conversation' } },
    classification: 'destructive', title: 'Delete this conversation?', visible: ['old-conversation'] },
  { args: { tool: 'om_media_purge', input: { assetId: 'discarded-image' } },
    classification: 'destructive', title: 'Delete this media permanently?', visible: ['discarded-image'] },
  { args: { tool: 'om_media_trash', input: { assetId: 'unused-image' } },
    classification: 'destructive', title: 'Move this media to Trash?', visible: ['unused-image'] },
  { args: { tool: 'om_creative_generate', input: { prompt: 'Draw a sunrise', model: 'sandbox', surface: 'image', rightsEvidenceId: 'rights', deadlineAt: expiresAt } },
    classification: 'generation', title: 'Generate this creative?', visible: ['Draw a sunrise', 'sandbox'] },
  { args: { tool: 'vendor_example_write', input: { target: 'record' }, review: 'Rename the saved report.' },
    classification: 'write', title: 'Approve this action?', visible: ['Rename the saved report.'] },
];

it.each(operations)('summarizes $args.tool using the frozen server review', ({ args, classification, title, visible }) => {
  const article = showReview({ args, classification });
  expect(within(article).getByRole('heading', { name: title })).toBeTruthy();
  for (const text of visible) expect(article.querySelector('header')?.textContent).toContain(text);
  expect(article.querySelector('details')?.open).toBe(false);
});

it.each([
  { tool: 'om_media_trash_batch', title: 'Move these items to Trash?', description: 'You can restore these items from Trash.', field: 'trashBatch' },
  { tool: 'om_media_empty_trash', title: 'Empty Trash permanently?', description: 'These items will be permanently deleted.', field: 'emptyTrash' },
])('shows one exact review with count and every item name for $tool', ({ tool, title, description, field }) => {
  const ids = ['id-1', 'id-2', 'id-3'];
  const names = ['Spring banner', 'Summer banner', 'Autumn banner'];
  const input: ConfirmationCard['arguments'] = field === 'trashBatch' ? { assetIds: ids } : {};
  const article = showReview({ args: { tool, input, [field]: { ids, names } }, classification: 'destructive' });
  expect(within(article).getByRole('heading', { name: title })).toBeTruthy();
  expect(article.querySelector('header')?.textContent).toContain('Count: 3');
  expect(article.querySelector('header')?.textContent).toContain(description);
  // The names the person reads sit on the card itself; Details keeps the full inputs, closed.
  expect(within(article.querySelector<HTMLElement>(':scope > ul')!).getAllByRole('listitem').map(item => item.textContent)).toEqual(names);
  for (const name of names) expect(within(article).getAllByText(name, { exact: true })).toHaveLength(1);
  expect(article.querySelector('details')?.open).toBe(false);
  expect(within(article).getAllByRole('button')).toHaveLength(2);
});

it.each([
  { kind: 'delete', title: 'Delete in the browser?', label: 'Delete draft', summary: 'Delete the November draft.' },
  { kind: 'submit', title: 'Submit in the browser?', label: 'Send request', summary: 'Submit the membership form.' },
  { kind: 'script', title: 'Run a browser script?', label: 'Send preview report', summary: 'Read the title of the current tab.' },
  { kind: 'credential', title: 'Create or reveal a credential?', label: 'Share API credential', summary: 'Create a key on the integrations page.' },
] as const)('shows the site, browser target and summary for $kind', ({ kind, title, label, summary }) => {
  const input = { operationId: 'review-operation', ...browserCommitSchema.parse({ kind, label, summary, tabId: 'tab-1',
    action: kind === 'script' ? { kind: 'script', source: 'document.title' } : { kind: 'click', ref: 'target-1' } }) };
  const article = showReview({ args: { tool: 'om_browser_commit', input, origin: 'https://example.test' },
    classification: kind === 'delete' ? 'destructive' : 'write' });
  expect(within(article).getByRole('heading', { name: title })).toBeTruthy();
  for (const text of [label, summary, 'example.test']) expect(article.querySelector('header')?.textContent).toContain(text);
  expect(article.querySelector('details')?.open).toBe(false);
});

it('lists the inputs readably and keeps the exact arguments in Details when there is no review', () => {
  const input = { targetName: 'record', notify: false, budget: { minorUnits: 500, currency: 'USD' }, body: 'long '.repeat(100) + 'end' };
  const article = showReview({ args: { tool: 'vendor_example_write', input }, classification: 'write' });
  const list = article.querySelector('dl.approval-arguments')!;
  expect(list.closest('details')).toBeNull();
  for (const text of ['Tool', 'Vendor example write', 'Target name', 'record', 'Notify', 'False', '$5.00', 'Show all', input.body]) expect(list.textContent).toContain(text);
  const args = within(article).getByLabelText('Exact arguments');
  expect(args.textContent).toContain('"targetName": "record"');
  expect(args.closest('details')?.open).toBe(false);
});

function activationCard() {
  const campaignId = 'spring-campaign';
  const deploymentOperationId = 'spring-deployment';
  const amount = { currency: 'USD', minorUnits: 1500 };
  const args = { tool: campaignActivationName, input: { campaignId, deploymentOperationId },
    activation: campaignActivationReviewSchema.parse({ name: 'Spring launch', campaignId, deploymentOperationId, pluginId: 'example-ads',
      connectionId: 'east-connection', accountId: 'account-42', entities: [
        { entityId: campaignId, kind: 'campaign', parentId: null, configured: 'paused', effective: 'PAUSED' },
        { entityId: 'spring-adset', kind: 'adset', parentId: campaignId, configured: 'paused', effective: 'PAUSED' },
        { entityId: 'spring-ad', kind: 'ad', parentId: 'spring-adset', configured: 'paused', effective: 'PAUSED' }],
      coverage: { start: 1000, end: 86401000 }, timezone: 'UTC', configuredBudget: amount, dailyCeiling: amount, flightCeiling: amount,
      accountLimit: { scope: 'account', semantics: 'resettable_cumulative', cap: amount, room: amount, observedAt: 1000 },
      draftDigest: 'a'.repeat(64), materialDigest: 'b'.repeat(64), workspaceDailyCap: null, workspaceDailyRoom: null }) };
  return showReview({ args, classification: 'spend' });
}

it('keeps the activation destination visible outside Details in chat', () => {
  const review = within(activationCard()).getByRole('region', { name: 'Exact launch review' });
  const destination = within(review).getByText(/^Campaign spring-campaign/);
  expect(destination.textContent).toContain('Example Ads east-connection / account-42');
  expect(destination.textContent).toContain('spring-deployment');
  expect(within(review).getByText('Jan 1, 1970 → Jan 2, 1970 · UTC')).toBeDefined();
});

it('keeps the activation-specific choice in chat', () => {
  const article = within(activationCard());
  expect(article.getByRole('button', { name: 'Approve and launch' })).toBeTruthy();
  expect(article.queryByRole('button', { name: 'Always allow' })).toBeNull();
});

it('shows the server post review on the shared approval surface', () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const card = { cardId: 'review-card', operationId: 'review-operation', argumentsDigest: 'a'.repeat(64), expiresAt,
    arguments: { tool: 'om_post_guard', input: { origin: 'https://x.com', observedAccount: { handle: '@alice', label: 'Alice' },
      destination: 'Profile', content: 'The first line\nAnd the second line', media: ['photo.png'] } },
    classification: 'write', allowedChoices: [...exact], reviewTitle: 'Post to X as @alice?',
    reviewFacts: [{ label: 'Account check', value: 'Is Alice (@alice) the right account for x.com?' }],
  } satisfies Omit<ConfirmationCard, 'classification'> & { classification: 'write'; reviewTitle: string; reviewFacts: { label: string; value: string }[] };
  render(createElement(ApprovalCard, { card, api, runtime, sample: false }));
  const article = screen.getByRole('article', { name: 'Post to X as @alice?' });
  const scope = within(article);
  for (const text of ['Is Alice (@alice) the right account for x.com?', /The first line And the second line/, 'photo.png']) {
    expect(scope.getByText(text).closest('details')).toBeNull();
  }
  expect(scope.getByRole('button', { name: 'Allow' })).toBeTruthy();
  expect(scope.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  expect(article.querySelector('details')?.open).toBe(false);
  expect(scope.getByLabelText('Exact arguments').closest('details')).toBeTruthy();
  expect(scope.queryByText('Only the choices offered by the server are available.')).toBeNull();
});

it('keeps a server-readable review for a non-post tool instead of the chat summary', () => {
  const { runtime } = testRuntime();
  const api = createSampleStudioApi({ runtime });
  const card = { cardId: 'review-card', operationId: 'review-operation', argumentsDigest: 'a'.repeat(64), expiresAt,
    arguments: { tool: 'vendor_example_write', input: { target: 'record' } }, classification: 'write', allowedChoices: [...exact],
    reviewTitle: 'Send the report as Alice?', reviewFacts: [{ label: 'Name', value: 'Alice' }],
  } satisfies Omit<ConfirmationCard, 'classification'> & { classification: 'write'; reviewTitle: string; reviewFacts: { label: string; value: string }[] };
  render(createElement(ChatApproval, { card, api, runtime, sample: false }));
  const article = screen.getByRole('article', { name: 'Send the report as Alice?' });
  const scope = within(article);
  expect(scope.getByText('Name')).toBeTruthy();
  expect(scope.getByText('Alice')).toBeTruthy();
  expect(scope.getByRole('button', { name: 'Allow once' })).toBeTruthy();
  expect(scope.getByLabelText('Exact arguments').closest('details')).toBeTruthy();
  expect(article.querySelector('details')?.open).toBe(false);
});

it('shows the scheduled time, account, caption and file on the exact browser post card', () => {
  const summary = 'Schedule for January 5 at 10:30 AM America/New_York.';
  const posting = { accountRef: 'account-ref', destination: 'Profile', content: 'A short caption', media: ['launch.mp4'] };
  const input = { operationId: 'review-operation', ...browserCommitSchema.parse({ kind: 'post', label: 'Schedule', summary, tabId: 'tab-1',
    action: { kind: 'click', ref: 'schedule' }, posting }) };
  const article = showReview({ args: { tool: 'om_browser_commit', input, posting: { origin: 'https://social.example',
    observed: { handle: '@publisher', label: 'Publisher' }, expected: null } }, classification: 'write' });
  const scope = within(article);
  expect(scope.getByRole('heading', { name: 'Post to social.example as @publisher?' })).toBeTruthy();
  for (const text of [summary, posting.content, ...posting.media]) {
    expect(scope.queryByText((value, node) => value.includes(text) && !node?.closest('details'))).toBeTruthy();
  }
  expect(scope.getByRole('button', { name: 'Allow once' })).toBeTruthy();
  expect(scope.getByRole('button', { name: 'Cancel' })).toBeTruthy();
  expect(scope.queryByRole('button', { name: 'Always allow' })).toBeNull();
});
