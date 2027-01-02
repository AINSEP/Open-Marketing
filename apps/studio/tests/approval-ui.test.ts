/** @vitest-environment jsdom */
import { afterEach, it, expect, vi } from "vitest";
import { createElement, StrictMode } from "react";
import { render, screen, cleanup, within, act, renderHook, waitFor } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import type { ConfirmationCard, ToolOperation } from "@open-marketing/contracts";
import { campaignActivationName } from "@open-marketing/contracts";
import { ApprovalCard } from "../src/features/approve/index.js";
import { sampleCards } from "../src/shared/api/sample-data.js";
import { createNoopObservabilityPort } from "@jini-ai/core/contracts/observability";
import { useApprovalCard } from "../src/features/approve/ui/ApprovalCard.hooks.js";
import type { StudioApiPort } from "../src/shared/api/index.js";
import { createSampleStudioApi, instrumentStudioApi } from "../src/shared/api/index.js";
import { testRuntime } from "./support/runtime.js";

afterEach(cleanup);
it("the card shows exact JSON and only server-offered policy buttons", () => {
  const { runtime } = testRuntime(); const [under, spend, unknown] = sampleCards({ clock: runtime.clock }); const api = createSampleStudioApi({ runtime });
  render(createElement("div", {}, ...[under, spend, unknown].map(card => createElement(ApprovalCard, { key: card.cardId, card, api, runtime, sample: true }))));
  const generation = screen.getAllByRole("article", { name: "Review generation" });
  expect(within(generation[0]).getByLabelText("Exact arguments").textContent).toBe(JSON.stringify(under.arguments, null, 2));
  expect(within(generation[0]).queryByRole("button", { name: "Always allow" })).toBeNull();
  expect(within(generation[1]).queryByRole("button", { name: "Always allow" })).toBeNull();
  expect(within(screen.getByRole("article", { name: "Exact spend approval" })).queryByRole("button", { name: "Allow for this chat" })).toBeNull();
});
it('summarizes a legacy chat runtime card in plain text', () => {
  const { runtime } = testRuntime(); const [sample] = sampleCards({ clock: runtime.clock });
  const card: ConfirmationCard = { ...sample, classification: 'write', allowedChoices: ['allow', 'cancel'],
    arguments: { tool: 'om_assistant_settings_set', input: { mode: 'cli', runtimeId: 'claude', provider: 'anthropic', model: 'sonnet', effort: 'high', connectionId: null } } };
  render(createElement(ApprovalCard, { card, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  expect(screen.getByLabelText('Exact arguments').textContent).toBe('Chat settings · claude · sonnet · high');
});
it("choices record honestly and expire at the injected clock deadline", async () => {
  const timer = testRuntime(); const [card] = sampleCards({ clock: timer.runtime.clock }); const api = createSampleStudioApi({ runtime: timer.runtime });
  const user = userEvent.setup(); render(createElement(ApprovalCard, { card, api, runtime: timer.runtime, sample: true }));
  await user.click(screen.getByRole("button", { name: "Allow" }));
  expect(screen.getByText("Choice recorded in preview · no external call ran")).toBeDefined();
  expect(screen.getByRole<HTMLFieldSetElement>("group", { name: "Approval choices" }).disabled).toBe(true);
  cleanup(); render(createElement(ApprovalCard, { card, api, runtime: timer.runtime, sample: true }));
  await act(async () => { timer.advance({ ms: 900000 }); });
  expect(screen.getByText("This request expired before anyone answered. You can ask the assistant again.")).toBeDefined();
  expect(screen.getByRole<HTMLFieldSetElement>("group", { name: "Approval choices" }).disabled).toBe(true);
});

/** Mirrors the frozen server campaign envelope; the large call remains complete in the review. */
function groupedCard(required: { runtime: ReturnType<typeof testRuntime>['runtime'] }) {
  const card = sampleCards({ clock: required.runtime.clock })[1];
  const destinationReviews: ConfirmationCard['arguments'][string] = [
    { state: 'paused', dailyBudget: { minorUnits: 2000, currency: 'USD' }, ages: { min: 25, max: 55 }, geography: 'US' },
    { state: 'draft', dailyBudget: { minorUnits: 3000, currency: 'EUR' }, geography: '5 km around 48, 2' },
  ];
  return { ...card, arguments: { tool: 'om_campaign_deploy_paused',
    campaign: { schemaVersion: 2, operationId: 'launch', audience: { countries: ['US'] }, creativeDigest: 'a'.repeat(64), name: 'Autumn traffic', objective: 'traffic', schedule: { window: { start: 1000, end: 432001000 }, timezone: 'America/Los_Angeles' }, ads: [{ creativeId: 'creative-one', destinationUrl: 'https://example.test/landing' }],
      targets: [
        { pluginId: 'google-ads', connectionId: 'google-one', accountId: 'account-us', dailyBudget: { minorUnits: 2000, currency: 'USD' }, expectedExposure: { minorUnits: 10000, currency: 'USD' } },
        { pluginId: 'linkedin-ads', connectionId: 'linkedin-one', accountId: 'account-eu', dailyBudget: { minorUnits: 3000, currency: 'EUR' }, expectedExposure: { minorUnits: 15000, currency: 'EUR' } },
      ] }, calls: [{ arguments: { text: 'x'.repeat(40000) } }, { arguments: { text: 'Keep the entire second call' } }],
    destinationReviews,
    validation: ['validated', 'unsupported'].map((status, index) => ({ pluginDigest: 'a'.repeat(64), schemaFingerprint: 'b'.repeat(64), argumentsDigest: 'c'.repeat(64), status, evidenceDigest: String(index + 1).repeat(64) })),
  } };
}
it.each(['traffic', 'leads', 'sales'])('shows %s validation on one grouped exact card above 32 KiB without trimming arguments or adding broad choices', objective => {
  const { runtime } = testRuntime(); const card = groupedCard({ runtime }); card.arguments.campaign.objective = objective;
  render(createElement(ApprovalCard, { card, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  expect(screen.getAllByRole('article')).toHaveLength(1);
  expect(screen.getByRole('region', { name: 'Grouped campaign launch' })).toBeDefined();
  expect(screen.getByText('Autumn traffic')).toBeDefined();
  expect(screen.getByText('Checked by the ad platform')).toBeDefined();
  expect(screen.getByText('Not checked by the ad platform')).toBeDefined();
  expect(screen.getByText('Daily budget: $20.00 · Nominal flight estimate: $100.00')).toBeDefined();
  expect(screen.getByText('Daily budget: €30.00 · Nominal flight estimate: €150.00')).toBeDefined();
  expect(screen.getByText('Paused · non-serving')).toBeDefined();
  expect(screen.getByText('Draft · non-serving')).toBeDefined();
  expect(screen.getByText('Ages 25–55')).toBeDefined();
  expect(screen.getByText('Geography: US')).toBeDefined();
  expect(screen.getByText('Geography: 5 km around 48, 2')).toBeDefined();
  expect(screen.getByLabelText('Exact arguments').textContent).toBe(JSON.stringify(card.arguments, null, 2));
  expect(screen.queryByRole('button', { name: 'Always allow' })).toBeNull();
  expect(screen.getByRole<HTMLFieldSetElement>('group', { name: 'Approval choices' }).disabled).toBe(false);
});
it('names the saved exclusion on its selected account before platform preparation', () => {
  const { runtime } = testRuntime();
  const sample = groupedCard({ runtime });
  const [first, second] = sample.arguments.campaign.targets;
  const targets = [{ ...first, savedAudienceExclusion: { segmentId: 'segment-one', revision: 1, name: 'Existing subscribers' } }, second];
  const card: ConfirmationCard = { ...sample, classification: 'write', allowedChoices: ['allow', 'cancel'],
    arguments: { tool: sample.arguments.tool, campaign: { ...sample.arguments.campaign, targets } } };
  render(createElement(ApprovalCard, { card, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  const account = screen.getByText('Account account-us').closest('li')!;
  expect(within(account).getByText('Exclude Existing subscribers · Send consented contacts to a separate audience')).toBeDefined();
  expect(screen.getAllByText(/Exclude Existing subscribers ·/)).toHaveLength(1);
});

it('shows the exact paused intent without vendor calls or validation in the existing card', () => {
  const { runtime } = testRuntime();
  const sample = groupedCard({ runtime });
  const card: ConfirmationCard = { ...sample, classification: 'write', allowedChoices: ['allow', 'cancel'],
    arguments: { tool: sample.arguments.tool, campaign: sample.arguments.campaign,
      review: 'This campaign stays paused or in draft. No spend.' } };
  render(createElement(ApprovalCard, { card, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  expect(screen.getByText('Autumn traffic')).toBeDefined();
  expect(screen.getByText('Google Ads')).toBeDefined();
  expect(screen.getByText('Account account-us')).toBeDefined();
  expect(screen.getByText('Images to send: 1')).toBeDefined();
  expect(screen.getByText('No ad spend')).toBeDefined();
  expect(screen.getByText('This campaign stays paused or in draft. No spend.')).toBeDefined();
  expect(screen.queryByText(/Checked by the ad platform/)).toBeNull();
  expect(screen.getAllByRole('button').map(button => button.textContent)).toEqual(['Allow', 'Cancel']);
});
it('rejects oversized or secret-bearing grouped arguments intact', () => {
  const { runtime } = testRuntime(); const card = groupedCard({ runtime });
  for (const argumentsValue of [{ ...card.arguments, extra: 'x'.repeat(131072) }, { ...card.arguments, clientSecret: 'private-fixture' }]) {
    const view = render(createElement(ApprovalCard, { card: { ...card, arguments: argumentsValue }, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
    expect(screen.getByText('Card cannot be displayed')).toBeDefined();
    expect(screen.queryByRole('button', { name: /^Allow$/ })).toBeNull();
    view.unmount();
  }
});

/** Real hooks and sample capture, with only the approval result controlled per fixture. */
function approvalTelemetry(required: { approve?: StudioApiPort['approve']; operation?: StudioApiPort['operation'] } = {}) {
  const timer = testRuntime(); const raw = createSampleStudioApi({ runtime: timer.runtime });
  const observed = instrumentStudioApi({ api: { ...raw, approve: required.approve ?? raw.approve, operation: required.operation ?? raw.operation }, runtime: timer.runtime, observability: createNoopObservabilityPort({}) });
  return { timer, raw, ...observed, card: sampleCards({ clock: timer.runtime.clock })[0],
    async items() { const result = await raw.recentEvents!({}); if (!result.ok) throw new Error('Missing events'); return result.value.items; } };
}
it('shown suppresses Strict Mode replay; a true remount records a new exposure and rejected cards copy no identifiers', async () => {
  const fixture = approvalTelemetry(); const props = { card: fixture.card, api: fixture.api, runtime: fixture.runtime, sample: true };
  const view = render(createElement(StrictMode, {}, createElement(ApprovalCard, props)));
  view.rerender(createElement(StrictMode, {}, createElement(ApprovalCard, { ...props, card: { ...fixture.card } })));
  expect((await fixture.items()).map(event => event.name)).toEqual(['approval.shown']); view.unmount();
  render(createElement(ApprovalCard, props)); expect((await fixture.items()).map(event => event.name)).toEqual(['approval.shown', 'approval.shown']); cleanup();
  render(createElement(ApprovalCard, { ...props, card: { ...fixture.card, cardId: 'rejected-private-id', allowedChoices: [] } }));
  expect((await fixture.items()).at(-1)).toEqual({ kind: 'error', name: 'approval.invalid_card', at: 1000, errorCode: 'invalid_card' });
});
it('one accepted choice records duration; duplicate clicks and a late failure after timeout emit only once', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<StudioApiPort['approve']>>>(); const approve = vi.fn(() => pending.promise);
  const fixture = approvalTelemetry({ approve });
  const hook = renderHook(() => useApprovalCard({ card: fixture.card, api: fixture.api, runtime: fixture.runtime, sample: true }));
  fixture.timer.advance({ ms: 321 }); let first: Promise<void>;
  act(() => { first = hook.result.current.buttons[0].onClick(); });
  await act(async () => { await hook.result.current.buttons[0].onClick(); fixture.timer.advance({ ms: 15000 }); });
  expect(approve).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(hook.result.current.statusText).toContain('could not be confirmed'));
  await act(async () => { pending.resolve({ ok: false, error: { code: 'unavailable', message: 'late-private-failure', retryable: false } }); await first!; });
  expect(hook.result.current.statusText).toContain('could not be confirmed');
  const events = await fixture.items(); expect(events.map(event => event.name)).toEqual(['approval.shown', 'approval.clicked', 'approval.submit_failed']);
  expect(events[1]).toMatchObject({ choice: 'allow', durationMs: 321 }); expect(events[2]).toMatchObject({ errorCode: 'timeout' });
  await act(async () => { fixture.timer.advance({ ms: 900000 }); });
  expect((await fixture.items()).filter(event => event.name === 'approval.expired')).toEqual([]); hook.unmount(); expect(fixture.timer.pending()).toBe(0);
});
it('reads the durable operation after a timed-out approval instead of reporting failure', async () => {
  const pending = Promise.withResolvers<Awaited<ReturnType<StudioApiPort['approve']>>>();
  const fixture = approvalTelemetry({ approve: () => pending.promise });
  const reads: string[] = [];
  const operation: StudioApiPort['operation'] = async request => {
    const operationId = fixture.card.operationId;
    const first = reads.push(request.operationId) === 1;
    const value: ToolOperation = first ? { status: 'pending', operationId } : { status: 'completed', operationId, output: { saved: true } };
    return { ok: true, value };
  };
  const hook = renderHook(() => useApprovalCard({ card: fixture.card, api: { ...fixture.api, operation }, runtime: fixture.runtime, sample: false }));
  act(() => { void hook.result.current.buttons[0].onClick(); });
  await act(async () => { fixture.timer.advance({ ms: 15000 }); });
  await waitFor(() => expect(reads).toEqual([fixture.card.operationId]));
  expect(hook.result.current.statusText).toBe('Sending your choice…');
  await act(async () => { fixture.timer.advance({ ms: 1000 }); });
  await waitFor(() => expect(hook.result.current.statusText).toBe('Choice recorded · the server action finished'));
  expect(reads).toEqual([fixture.card.operationId, fixture.card.operationId]);
  hook.unmount();
});
it('unanswered expiry emits once while a decision at the deadline sends no approval', async () => {
  const approve = vi.fn(async () => ({ ok: true, value: { status: 'recorded' } } as const)); const fixture = approvalTelemetry({ approve });
  const hook = renderHook(() => useApprovalCard({ card: fixture.card, api: fixture.api, runtime: fixture.runtime, sample: true }));
  const elapsed = fixture.card.expiresAt - 1000;
  await act(async () => { fixture.timer.advance({ ms: elapsed }); await hook.result.current.buttons[0].onClick(); });
  hook.rerender(); expect(approve).not.toHaveBeenCalled();
  expect((await fixture.items()).filter(event => event.name === 'approval.expired')).toEqual([{ kind: 'product', name: 'approval.expired', at: fixture.card.expiresAt,
    cardId: fixture.card.cardId, operationId: fixture.card.operationId, durationMs: elapsed }]);
});

it('each server-offered choice records the selected value without a separate decided event', async () => {
  const offered = ['allow', 'allow_chat', 'always_allow', 'cancel'] as const;
  for (const choice of offered) {
    const fixture = approvalTelemetry({ approve: async () => ({ ok: true, value: { status: 'recorded' } }) });
    const card: ConfirmationCard = { ...fixture.card, classification: 'write', allowedChoices: [...offered],
      arguments: { tool: 'vendor_fixture_write', input: { target: 'record' } } };
    const hook = renderHook(() => useApprovalCard({ card, api: fixture.api, runtime: fixture.runtime, sample: true }));
    await act(async () => { await hook.result.current.buttons.find(button => button.choice === choice)!.onClick(); });
    expect((await fixture.items()).map(event => event.name)).toEqual(['approval.shown', 'approval.clicked']);
    expect((await fixture.items())[1]).toMatchObject({ choice, durationMs: 0 }); hook.unmount();
  }
});

it('labels a lifetime budget as the total for the whole flight, with no daily figure', () => {
  const { runtime } = testRuntime(); const card = groupedCard({ runtime });
  const [first] = card.arguments.campaign.targets;
  const { dailyBudget: _daily, ...rest } = first;
  const lifetimeBudget = { minorUnits: 10000, currency: 'USD' };
  const lifetimeCard = { ...card, arguments: { ...card.arguments,
    campaign: { ...card.arguments.campaign, targets: [{ ...rest, lifetimeBudget }] },
    destinationReviews: [{ state: 'paused', lifetimeBudget, geography: 'US' }],
    validation: [card.arguments.validation[0]] } };
  render(createElement(ApprovalCard, { card: lifetimeCard, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  expect(screen.getByText('Lifetime budget: $100.00 (total for the whole flight)')).toBeDefined();
  expect(screen.queryByText(/Daily budget/)).toBeNull();
});

it('shows the account, campaign and currency with both activation spending limits', () => {
  const { runtime } = testRuntime();
  const card = groupedCard({ runtime });
  const configuredBudget = { currency: 'USD', minorUnits: 1000 };
  const dailyCeiling = { ...configuredBudget, minorUnits: 1500 };
  const flightCeiling = { ...configuredBudget, minorUnits: 3000 };
  const activationCard = { ...card, arguments: { tool: campaignActivationName, input: { campaignId: 'local-campaign', deploymentOperationId: 'paused-deployment' },
    activation: { campaignId: 'remote-campaign', accountId: 'fixture-account', pluginId: 'fixture-ads', connectionId: 'fixture-connection', name: 'Spring offer',
      deploymentOperationId: 'paused-deployment', coverage: card.arguments.campaign.schedule.window, timezone: 'UTC', configuredBudget, dailyCeiling, flightCeiling,
      materialDigest: 'a'.repeat(64), draftDigest: 'b'.repeat(64), workspaceDailyCap: null, workspaceDailyRoom: null,
      accountLimit: { scope: 'account', semantics: 'resettable_cumulative', cap: flightCeiling, room: flightCeiling, observedAt: runtime.clock.now({}) },
      entities: [{ entityId: 'remote-campaign', parentId: null, kind: 'campaign', configured: 'paused', effective: 'PAUSED' },
        { entityId: 'remote-adset', parentId: 'remote-campaign', kind: 'adset', configured: 'paused', effective: 'PAUSED' },
        { entityId: 'remote-ad', parentId: 'remote-adset', kind: 'ad', configured: 'paused', effective: 'PAUSED' }] } } };
  render(createElement(ApprovalCard, { card: activationCard, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  expect(screen.getByText('Spring offer')).toBeDefined();
  expect(screen.getByText(/Account .*fixture-account/)).toBeDefined();
  expect(screen.getByText('Configured daily budget: $10.00')).toBeDefined();
  expect(screen.getByText('Maximum billed per day: $15.00 · Maximum billed for flight: $30.00 (USD)')).toBeDefined();
});

it('shows requested audience filters on the initial paused deployment card', () => {
  const { runtime } = testRuntime();
  const card = groupedCard({ runtime });
  const { campaign } = card.arguments;
  const liveReview = { ...card, arguments: { ...card.arguments, destinationReviews: [],
    campaign: { ...campaign, audience: { ...campaign.audience, ageRange: { min: 24, max: 43 }, gender: 'female', interests: ['Gardening'] } } } };
  render(createElement(ApprovalCard, { card: liveReview, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  expect(screen.getAllByText('Geography: US')).toHaveLength(campaign.targets.length);
  expect(screen.getAllByText('Ages 24–43')).toHaveLength(campaign.targets.length);
  expect(screen.getAllByText('Women only')).toHaveLength(campaign.targets.length);
  expect(screen.getAllByText('Interests: Gardening')).toHaveLength(campaign.targets.length);
});

it('shows the selected native form before allowing a paused lead campaign', () => {
  const { runtime } = testRuntime();
  const card = groupedCard({ runtime });
  const { campaign } = card.arguments;
  const [target] = campaign.targets;
  const nativeLeadForm = { formId: '789', pageId: '456', formName: 'Request a quote' };
  const requested = { ...card, arguments: { ...card.arguments, destinationReviews: [],
    campaign: { ...campaign, objective: 'leads', targets: [{ ...target, nativeLeadForm }] } } };
  render(createElement(ApprovalCard, { card: requested, api: createSampleStudioApi({ runtime }), runtime, sample: false }));
  expect(screen.getByText('Lead form: Request a quote (789)')).toBeDefined();
  expect(screen.getByText('Form page ID: 456')).toBeDefined();
});

it('only submits a human-only choice for a trusted native event', async () => {
  const approve = vi.fn<StudioApiPort['approve']>(async () => ({ ok: true, value: { status: 'recorded' } }));
  const fixture = approvalTelemetry({ approve });
  const { card, api, runtime } = fixture;
  const hook = renderHook(() => useApprovalCard({ card, api, runtime, humanOnly: true, sample: false }));
  const allow = hook.result.current.buttons.find(button => button.choice === 'allow')!;
  const event = (isTrusted: boolean) => ({ nativeEvent: { isTrusted } }) as React.MouseEvent<HTMLButtonElement>;
  await act(async () => { await allow.onClick(event(false)); });
  expect(approve.mock.calls).toEqual([]);
  await act(async () => { await allow.onClick(event(true)); });
  expect(approve.mock.calls.map(([{ response }]) => response)).toEqual([{
    cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
  }]);
  hook.unmount();
});
