/** @vitest-environment jsdom */
import { createElement } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { userEvent } from '@testing-library/user-event';
import { afterEach, expect, it, vi } from 'vitest';
import type { ApprovalResponse, ConfirmationCard, ToolOperation } from '@open-marketing/contracts';
import { ApprovalCard } from '../src/features/approve/index.js';
import { createSampleStudioApi } from '../src/shared/api/index.js';
import type { StudioApiPort } from '../src/shared/api/index.js';
import { sampleCards, sampleSnapshot } from '../src/shared/api/sample-data.js';
import { CampaignSafetyCanvas } from '../src/widgets/workspace-canvas/ui/CampaignSafetyCanvas.js';
import { testRuntime } from './support/runtime.js';
import { screenDriver } from './support/page-driver.js';
import { executePageCapability } from '@jini-ai/agentic';
import { I18nProvider } from '@jini-ai/ui';
import { studioDictionaries } from './support/words.js';

afterEach(cleanup);

function spendCard() {
  const host = testRuntime();
  const card = sampleCards({ clock: host.runtime.clock })[1];
  const api = createSampleStudioApi({ runtime: host.runtime });
  return { host, card, api, props: { card, api, runtime: host.runtime, sample: false } };
}

function groupedCard({ card, usd, jpy }: { card: ReturnType<typeof spendCard>['card']; usd: number; jpy: number }): ConfirmationCard {
  return { ...card, arguments: {
    tool: 'om_campaign_deploy_paused',
    campaign: { schemaVersion: 2, operationId: 'spring-launch', audience: { countries: ['US', 'JP'] }, creativeDigest: 'a'.repeat(64),
      name: 'Spring traffic', objective: 'traffic', schedule: { window: { start: Date.UTC(2026, 11, 14, 15), end: Date.UTC(2026, 11, 17, 15) }, timezone: 'Asia/Tokyo' },
      ads: [{ creativeId: 'spring-banner', destinationUrl: 'https://example.test/spring' }],
      targets: [
        { pluginId: 'google-ads', connectionId: 'west', accountId: 'display-us', dailyBudget: { minorUnits: usd, currency: 'USD' },
          expectedExposure: { minorUnits: usd * 2, currency: 'USD' } },
        { pluginId: 'linkedin-ads', connectionId: 'east', accountId: 'display-jp', dailyBudget: { minorUnits: jpy, currency: 'JPY' },
          expectedExposure: { minorUnits: jpy * 2, currency: 'JPY' } },
      ] },
    calls: [{ arguments: { audience: { excludedCountries: ['CA'] } } }, { arguments: { bid: 413, audience: { device: 'mobile' } } }],
    destinationReviews: [{ state: 'paused', dailyBudget: { minorUnits: usd, currency: 'USD' }, ages: { min: 23, max: 49 }, geography: 'US, excluding CA' }, null],
    validation: [],
  } };
}

function launch() {
  return within(screen.getByRole('region', { name: 'Grouped campaign launch' }));
}

function decisionStatus() {
  return screen.getByRole('status').textContent;
}

function choices() {
  return screen.getByRole<HTMLFieldSetElement>('group', { name: 'Approval choices' });
}

function choice({ name }: { name: 'Allow' | 'Cancel' }) {
  return within(choices()).getByRole('button', { name });
}

function exactDecision({ card, choice: answer }: { card: ReturnType<typeof spendCard>['card']; choice: ApprovalResponse['choice'] }) {
  return { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: answer };
}

function controlledApproval() {
  const fixture = spendCard();
  const receipts: ApprovalResponse[] = [];
  const approved = Promise.withResolvers<Awaited<ReturnType<StudioApiPort['approve']>>>();
  const signal = Promise.withResolvers<AbortSignal>();
  const approve: StudioApiPort['approve'] = input => {
    receipts.push(input.response);
    const expected = exactDecision({ card: fixture.card, choice: input.response.choice });
    expect(input.response).toEqual(expected);
    expect(['allow', 'cancel']).toContain(input.response.choice);
    signal.resolve(input.signal!);
    return approved.promise;
  };
  return { ...fixture, receipts, approved, signal, props: { ...fixture.props, api: { ...fixture.api, approve } } };
}

const recorded = { ok: true, value: { status: 'recorded' } } as const;
const failed = { ok: false, error: { code: 'unavailable', message: 'Disconnected before acknowledgement', retryable: true } } as const;

it('shows precise budgets and flight estimates on their own destination across seeded minor-unit amounts', () => {
  const { card, props } = spendCard();
  const view = render(createElement(ApprovalCard, { ...props, card: groupedCard({ card, usd: 1023, jpy: 481 }) }));
  let seed = 1201;
  for (let trial = 0; trial < 12; trial++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const usd = 101 + seed % 399;
    const jpy = 509 + (seed >>> 12) % 320;
    view.rerender(createElement(ApprovalCard, { ...props, card: groupedCard({ card, usd, jpy }) }));
    const [west, east] = launch().getAllByRole('listitem').map(item => item.textContent);
    expect(west).toBe(`Google AdsAccount display-usWestPaused · non-servingDaily budget: $${(usd / 100).toFixed(2)} · Nominal flight estimate: $${(usd * 2 / 100).toFixed(2)}Ages 23–49Geography: US, excluding CANot checked by the ad platform`);
    expect(east).toBe(`Linkedin AdsAccount display-jpEastPaused or draft · non-servingDaily budget: ¥${jpy} · Nominal flight estimate: ¥${(jpy * 2).toLocaleString('en-US')}Geography: US, JPNot checked by the ad platform`);
  }
});

it('keeps targeting attached to its destination and exposes the complete frozen arguments', () => {
  const { card, props } = spendCard();
  const grouped = groupedCard({ card, usd: 247, jpy: 302 });
  render(createElement(ApprovalCard, { ...props, card: grouped }));
  const [west, east] = launch().getAllByRole('listitem').map(item => within(item));
  expect(west.getByText(/^Ages /).textContent).toBe('Ages 23–49');
  expect(west.getByText(/^Geography: /).textContent).toBe('Geography: US, excluding CA');
  // An unreviewed destination shows the requested countries, never another destination's targeting.
  expect(east.queryByText(/^Ages /)).toBeNull();
  expect(east.getByText(/^Geography: /).textContent).toBe('Geography: US, JP');
  expect(screen.getByLabelText('Exact arguments').textContent).toBe(JSON.stringify(grouped.arguments, null, 2));
});

it('shows grouped schedule, expiry, creatives and the separate activation review in the named region', () => {
  const { card, props } = spendCard();
  const expiresAt = 301000;
  render(createElement(ApprovalCard, { ...props, card: { ...groupedCard({ card, usd: 247, jpy: 302 }), expiresAt } }));
  const summary = launch();
  expect(summary.getByRole('heading', { name: 'Spring traffic' }).textContent).toBe('Spring traffic');
  expect(summary.getByText(/^traffic/).textContent).toBe('traffic · 2 ad accounts');
  expect(summary.getByText('Dec 15, 2026 → Dec 18, 2026 · Asia/Tokyo')).toBeDefined();
  expect(summary.getByText(/^Images to send:/).textContent).toBe('Images to send: 1');
  expect(summary.getByText(/^Expires:/).textContent).toBe('Expires: ' + new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeStyle: 'long' }).format(301000));
  expect(summary.getByText(/Turning ads on/).textContent).toBe('The budgets shown are settings for later. Turning ads on requires a separate approval.');
});

it('uses the workspace language and campaign timezone for launch dates', () => {
  const { card, props } = spendCard();
  render(createElement(I18nProvider, { initialLocale: 'fr', dictionaries: studioDictionaries,
    children: createElement(ApprovalCard, { ...props, card: groupedCard({ card, usd: 247, jpy: 302 }) }) }));
  expect(screen.getByText('15 déc. 2026 → 18 déc. 2026 · Asia/Tokyo')).toBeDefined();
});

it('writes the card expiry in the language of the person reading it', () => {
  const { card, props } = spendCard();
  // Midday in the middle of June 2090: the month and year are the same in every time zone.
  const expiresAt = Date.UTC(2090, 5, 15, 12);
  render(createElement(I18nProvider, { initialLocale: 'fr', dictionaries: studioDictionaries,
    children: createElement(ApprovalCard, { ...props, card: { ...groupedCard({ card, usd: 247, jpy: 302 }), expiresAt } }) }));
  const region = within(screen.getByRole('region', { name: 'Lancement groupé de la campagne' }));
  expect(region.getByText(/^Expiration\s:/).textContent).toMatch(/^Expiration\s:\s1[56] juin 2090/);
});

it('shows the exact review to the owner and publishes only public state to page tools', async () => {
  const f = controlledApproval(); const card = { ...f.card, arguments: { target: 'private-review-fixture' } };
  const { container } = render(createElement('section', { 'data-agent-element': 'review-panel' }, createElement(ApprovalCard, { ...f.props, card })));
  const article = within(screen.getByRole('article', { name: 'Exact spend approval' }));
  expect(article.queryByRole('region', { name: 'Grouped campaign launch' })).toBeNull();
  expect(within(choices()).getAllByRole('button').map(button => button.textContent)).toEqual(['Allow', 'Cancel']);
  const disclosure = article.getByText('Technical details');
  await userEvent.setup().click(disclosure);
  expect((disclosure.parentElement as HTMLDetailsElement).open).toBe(true);
  expect(Array.from(disclosure.parentElement!.querySelectorAll('code'), code => code.textContent)).toEqual([card.operationId, card.argumentsDigest]);
  const page = screenDriver({ root: container, runtime: f.host.runtime });
  const result = await executePageCapability({ driver: page.driver, capabilityId: 'page.find_elements', input: { withState: true } });
  expect(result).toMatchObject({ elements: [{ handle: 'review-panel', state: expect.any(Object) }, { handle: 'approval-card-' + card.cardId, label: 'Exact spend approval', state: expect.any(Object) }] });
  for (const value of ['private-review-fixture', card.operationId, card.argumentsDigest]) expect(JSON.stringify(result)).not.toContain(value);
  expect(f.receipts).toEqual([]);
});

it('refuses unsafe broad spend authority without exposing the operation digest', () => {
  const { card, props } = spendCard();
  render(createElement(ApprovalCard, { ...props, card: { ...card, allowedChoices: ['allow', 'always_allow'] } }));
  const refusal = within(screen.getByRole('article', { name: 'Card cannot be displayed' }));
  expect(refusal.getByLabelText('Exact arguments').textContent).toBe('Unsafe or invalid server card rejected.');
  expect(refusal.queryAllByRole('button')).toEqual([]);
  expect(refusal.queryByText(card.argumentsDigest)).toBeNull();
});

it('records exactly one Allow from repeated keyboard and pointer decisions', async () => {
  const f = controlledApproval();
  render(createElement(ApprovalCard, f.props));
  const user = userEvent.setup();
  await user.tab();
  expect(document.activeElement).toBe(screen.getByText('Technical details'));
  await user.tab();
  expect(document.activeElement).toBe(choice({ name: 'Allow' }));
  await user.keyboard('{Enter}');
  await user.click(choice({ name: 'Allow' }));
  await user.click(choice({ name: 'Cancel' }));
  expect({ disabled: choices().disabled, status: decisionStatus() }).toEqual({ disabled: true, status: 'Sending your choice…' });
  await act(async () => f.approved.resolve(recorded));
  expect(f.receipts).toEqual([exactDecision({ card: f.card, choice: 'allow' })]);
  expect(decisionStatus()).toBe('Choice recorded · awaiting the server action result');
});

it('records exactly one Cancel when both controls are pressed and reports preview status', async () => {
  const f = controlledApproval();
  render(createElement(ApprovalCard, { ...f.props, sample: true }));
  const cancel = choice({ name: 'Cancel' });
  const allow = choice({ name: 'Allow' });
  act(() => { fireEvent.click(cancel); fireEvent.click(cancel); fireEvent.click(allow); });
  await act(async () => f.approved.resolve(recorded));
  expect(f.receipts).toEqual([exactDecision({ card: f.card, choice: 'cancel' })]);
  expect(decisionStatus()).toBe('Choice recorded in preview · no external call ran');
});

it('offers sign-in when the browser has no owner session', async () => {
  const f = controlledApproval();
  const approvalSession = vi.fn(async () => ({ ok: true as const, value: { signedIn: false } }));
  render(createElement(ApprovalCard, { ...f.props, api: { ...f.api, approvalSession } }));
  expect(await screen.findByText("This browser isn't signed in to approve")).toBeDefined();
  expect(screen.getByRole('link', { name: 'Sign in' }).getAttribute('href')).toBe('/signin');
  expect(f.receipts).toEqual([]);
});

it('keeps an unconfirmed card locked and accepts a deliberate decision on a fresh server card', async () => {
  const f = controlledApproval();
  const fresh = { ...f.card, cardId: 'fresh-card', operationId: 'fresh-operation', argumentsDigest: 'c'.repeat(64) };
  const saved: ApprovalResponse[] = [];
  const approve: StudioApiPort['approve'] = input => {
    if (input.response.cardId === f.card.cardId) return f.props.api.approve(input);
    expect(input.response).toEqual(exactDecision({ card: fresh, choice: 'cancel' }));
    saved.push(input.response);
    return Promise.resolve(recorded);
  };
  const props = { ...f.props, api: { ...f.api, approve } };
  const view = render(createElement(ApprovalCard, { ...props, key: f.card.cardId }));
  fireEvent.click(choice({ name: 'Allow' }));
  await act(async () => f.approved.resolve(failed));
  expect(decisionStatus()).toBe('Choice could not be confirmed · refresh from the server before retrying');
  await userEvent.setup().click(choice({ name: 'Allow' }));
  expect(f.receipts).toEqual([exactDecision({ card: f.card, choice: 'allow' })]);
  view.rerender(createElement(ApprovalCard, { ...props, card: fresh, key: fresh.cardId }));
  await userEvent.setup().click(choice({ name: 'Cancel' }));
  expect(saved).toEqual([exactDecision({ card: fresh, choice: 'cancel' })]);
  expect(decisionStatus()).toBe('Choice recorded · awaiting the server action result');
});

it('aborts on the submission deadline and reads the operation instead of a late reply', async () => {
  const f = controlledApproval();
  const operation = vi.fn<NonNullable<StudioApiPort['operation']>>(async () => {
    const value: ToolOperation = { status: 'completed', operationId: f.card.operationId, output: { saved: true } };
    return { ok: true, value };
  });
  render(createElement(ApprovalCard, { ...f.props, api: { ...f.props.api, operation } }));
  fireEvent.click(choice({ name: 'Allow' }));
  const signal = await f.signal.promise;
  act(() => f.host.advance({ ms: 14999 }));
  expect(signal.aborted).toBe(false);
  act(() => f.host.advance({ ms: 1 }));
  expect(signal.reason).toBe('timeout');
  await act(async () => f.approved.resolve(recorded));
  await waitFor(() => expect(operation).toHaveBeenCalledWith(expect.objectContaining({ operationId: f.card.operationId })));
  await waitFor(() => expect(decisionStatus()).toBe('Choice recorded · the server action finished'));
});
it('keeps the failure when the timed-out operation cannot be read', async () => {
  const f = controlledApproval();
  render(createElement(ApprovalCard, f.props));
  fireEvent.click(choice({ name: 'Allow' }));
  const signal = await f.signal.promise;
  act(() => f.host.advance({ ms: 15000 }));
  expect(signal.reason).toBe('timeout');
  await act(async () => f.approved.resolve(recorded));
  await waitFor(() => expect(decisionStatus()).toBe('Choice could not be confirmed · refresh from the server before retrying'));
});

it('disables unanswered approval at the exact expiry without writing a decision', async () => {
  const f = controlledApproval();
  render(createElement(ApprovalCard, f.props));
  act(() => f.host.advance({ ms: f.card.expiresAt - f.host.runtime.clock.now({}) - 1 }));
  expect(choices().disabled).toBe(false);
  act(() => f.host.advance({ ms: 1 }));
  expect({ disabled: choices().disabled, status: decisionStatus() }).toEqual({
    disabled: true, status: 'This request expired before anyone answered. You can ask the assistant again.',
  });
  await userEvent.setup().click(choice({ name: 'Allow' }));
  expect(f.receipts).toEqual([]);
});

it('aborts an in-flight decision when the host replaces its card key', async () => {
  const f = controlledApproval();
  const replacement = { ...f.card, cardId: 'next-card', operationId: 'next-operation', argumentsDigest: 'b'.repeat(64) };
  const view = render(createElement(ApprovalCard, { ...f.props, key: f.card.cardId }));
  fireEvent.click(choice({ name: 'Allow' }));
  const signal = await f.signal.promise;
  view.rerender(createElement(ApprovalCard, { ...f.props, card: replacement, key: replacement.cardId }));
  expect(signal.aborted).toBe(true);
  await act(async () => f.approved.resolve(recorded));
  expect(decisionStatus()).toBe('Only the choices offered by the server are available.');
  expect(choices().disabled).toBe(false);
});

// Regression: the campaign draft canvas reused approval state for a new server card on the same draft.
it('unlocks a fresh exact decision for the same campaign draft after the old card failed', async () => {
  const f = controlledApproval();
  const draft = sampleSnapshot({ clock: f.host.runtime.clock }).pages!.campaigns.drafts[0];
  const fresh = { ...f.card, cardId: 'fresh-campaign-card', argumentsDigest: 'e'.repeat(64) };
  const decisions: ApprovalResponse[] = [];
  const approve: StudioApiPort['approve'] = input => {
    if (input.response.cardId === f.card.cardId) return f.props.api.approve(input);
    expect(input.response).toEqual(exactDecision({ card: fresh, choice: 'allow' }));
    decisions.push(input.response);
    return Promise.resolve(recorded);
  };
  const api = { ...f.api, approve };
  const initial = { ...draft, operationId: null, runtime: f.host.runtime, api, approval: { ...f.props, api } };
  const model = { drafts: [initial], halts: [], allowances: [] };
  const view = render(createElement(CampaignSafetyCanvas, { model, target: 'campaigns' }));
  fireEvent.click(choice({ name: 'Allow' }));
  await act(async () => f.approved.resolve(failed));
  expect(decisionStatus()).toBe('Choice could not be confirmed · refresh from the server before retrying');
  const changed = { ...initial, approvalCardId: fresh.cardId, approval: { ...initial.approval, card: fresh } };
  view.rerender(createElement(CampaignSafetyCanvas, { model: { ...model, drafts: [changed] }, target: 'campaigns' }));
  await userEvent.setup().click(choice({ name: 'Allow' }));
  expect(decisions).toEqual([exactDecision({ card: fresh, choice: 'allow' })]);
});

it('reddens Allow for a marked write and leaves a card without the mark as it was', () => {
  const f = spendCard();
  const write: ConfirmationCard = { ...f.card, classification: 'write' };
  const view = render(createElement(ApprovalCard, { ...f.props, card: { ...write, irreversible: true } }));
  expect(choice({ name: 'Allow' }).hasAttribute('data-irreversible')).toBe(true);
  expect(choice({ name: 'Cancel' }).hasAttribute('data-irreversible')).toBe(false);
  view.rerender(createElement(ApprovalCard, { ...f.props, card: write }));
  expect(choice({ name: 'Allow' }).hasAttribute('data-irreversible')).toBe(false);
});
