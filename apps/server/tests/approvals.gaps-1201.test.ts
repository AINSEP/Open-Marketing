import { expect, it, onTestFinished } from 'vitest';
import { z } from 'zod';
import { parseBoundary } from '@open-marketing/contracts';
import type { ApprovalResponse, CallContext, Outcome, ToolCall } from '@open-marketing/contracts';
import type { NeutralCampaignLaunch } from '@open-marketing/campaigns';
import {
    createMemoryAccountDispatchLock, createMemoryConfirmationExchange, createMemoryPlatformLimitEvidence,
    createMemorySafetyAudit, createMemorySafetyRepo, createMemorySpendPolicy, createMemoryVerifiedEffectResolver,
    createSafetyService, digestArguments,
} from '@open-marketing/safety';
import type { EffectRequest, PlatformLimitEvidence } from '@open-marketing/safety';
import { checkDestinationReview } from '../src/composition/agent-plugin-backends.js';
import { createOmTools, toolInputSchema } from '../src/om-tools.js';
import type { OmToolDefinition } from '../src/om-tools.js';
import { createMemoryToolOperationStore } from '../src/tool-operations.js';
import { context as fixtureContext } from './spike/fixture.js';

const owner: CallContext = {
    ...fixtureContext, principal: { kind: 'owner', ownerId: fixtureContext.scope.ownerId },
};
const agent: CallContext = {
    ...owner, runId: 'approval-run', principal: { kind: 'agent', runId: 'approval-run', agentInstanceId: 'fixture-agent' },
};
const approver = {
    kind: 'local_token' as const, ownerId: owner.scope.ownerId, deviceId: 'fixture-device', tokenId: 'fixture-token-reference',
};
const accountId = 'approval-account';
const pluginDigest = 'b'.repeat(64);
const toolName = 'fixture_set_daily_budget';
const budgetInput = z.strictObject({ campaignId: z.string(), dailyBudgetMinor: z.int().positive() });
const inputSchema = toolInputSchema({ schema: budgetInput });
const cap = { currency: 'USD', minorUnits: 5000 };
const evidence: PlatformLimitEvidence = {
    accountId, evidenceId: 'budget-cap', pluginDigest, amount: cap, window: { start: 0, end: 120000 },
    observedAt: 1000, semantics: 'hard_limit',
};

function value<T>(required: { result: Outcome<T> }): T {
    if (!required.result.ok) throw new Error(required.result.error.message);
    return required.result.value;
}

function budgetCall(required: { operationId: string; budget: number }) {
    return { name: toolName, operationId: required.operationId,
        input: { campaignId: 'campaign', dailyBudgetMinor: required.budget } } satisfies ToolCall;
}

type BudgetCall = ReturnType<typeof budgetCall>;

function reviewedBudget(required: { call: BudgetCall }): EffectRequest {
    const { call } = required;
    const args = { tool: call.name, input: call.input };
    return {
        arguments: args, pluginDigest, schemaFingerprint: value({ result: digestArguments({ arguments: inputSchema }) }),
        operationScope: toolName,
        envelope: {
            operationId: call.operationId, accountId, connectionId: 'approval-connection', effects: ['ad_spend'],
            argumentsDigest: value({ result: digestArguments({ arguments: args }) }),
            moneyExposure: { amount: { currency: 'USD', minorUnits: call.input.dailyBudgetMinor }, window: evidence.window },
            requiredLimit: { amount: cap, evidenceId: evidence.evidenceId, timezone: 'UTC', semantics: 'hard_limit' },
        },
    };
}

function approvalFixture(required: {
    calls: readonly BudgetCall[];
    beforeHandoff?(input: { operationId: string }): Promise<void>;
}) {
    let now = 1000;
    let sequence = 0;
    let currentBudget = 1000;
    const clock = { now: () => now };
    const ids = { next: () => 'approval-fixture-' + ++sequence };
    const answers: ApprovalResponse[] = [];
    const sends: number[] = [];
    const confirmations = createMemoryConfirmationExchange({
        clock, ids,
        async recordAnswer({ answer }) {
            answers.push(structuredClone(answer.response));
            return { ok: true, value: undefined };
        },
    });
    const accountLocks = createMemoryAccountDispatchLock({ ids });
    const haltQueued = Promise.withResolvers<void>();
    const repo = createMemorySafetyRepo({ clock, ids, ownerTimezone: 'UTC' });
    const requests = new Map(required.calls.map(call => [call.operationId, reviewedBudget({ call })]));
    const safety = createSafetyService({
        clock, ids, confirmations, repo, policy: createMemorySpendPolicy({}), audit: createMemorySafetyAudit({}),
        platformLimits: createMemoryPlatformLimitEvidence({ evidence: [{ scope: owner.scope, evidence }] }),
        effects: createMemoryVerifiedEffectResolver({
            effects: Array.from(requests.values(), request => ({ scope: owner.scope, request, envelope: request.envelope })),
        }),
        accountLocks: { ...accountLocks, acquire(input, options) {
            const acquired = accountLocks.acquire(input, options);
            if (input.purpose === 'halt') haltQueued.resolve();
            return acquired;
        } },
    });
    const definition: OmToolDefinition = {
        name: toolName, capability: 'Set a fixture campaign budget', description: 'Set the reviewed daily budget.',
        effects: ['ad_spend'], policy: 'spend', revision: pluginDigest, inputSchema, safety,
        parse: ({ input }) => parseBoundary({ schema: budgetInput, input }),
        async prepareEffect({ call }) {
            const request = requests.get(call.operationId);
            return request ? { ok: true, value: request } :
                { ok: false, error: { code: 'forbidden', message: 'Unverified fixture call', retryable: false } };
        },
        async invoke({ input, permit }) {
            if (!permit) throw new Error('Expected a spend permit at handoff');
            const { dailyBudgetMinor } = budgetInput.parse(input);
            sends.push(dailyBudgetMinor);
            await required.beforeHandoff?.({ operationId: permit.operationId });
            currentBudget = dailyBudgetMinor;
            return { ok: true, value: { dailyBudgetMinor } };
        },
    };
    const tools = createOmTools({
        clock, confirmations, store: createMemoryToolOperationStore({}), observer: { observe() {} },
        authorize: () => ({ ok: true, value: undefined }),
        async definitions() { return { ok: true, value: [definition] }; },
    });
    onTestFinished(async () => { await tools.dispose({}); });
    return {
        tools, safety, repo, answers, sends, haltQueued: haltQueued.promise,
        advance(input: { to: number }) { now = input.to; },
        budget: () => currentBudget,
        answer: (response: ApprovalResponse) => tools.answer({ context: owner, approver, response }),
    };
}

async function present(required: { fixture: ReturnType<typeof approvalFixture>; call: BudgetCall }) {
    const { fixture, call } = required;
    const detail = { context: owner, operationId: call.operationId };
    const result = value({ result: await fixture.tools.dispatch({ context: agent, call }) });
    const card = value({ result: await fixture.tools.card(detail) });
    if (result.status !== 'pending' || !card) throw new Error('Expected a pending spend card');
    expect(result.cardId).toBe(card.cardId);
    const response: ApprovalResponse = {
        cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow',
    };
    return { card, response, detail };
}

it('rejects an exact-card digest from a different budget and preserves the original card', async () => {
    const original = budgetCall({ operationId: 'original', budget: 1200 });
    const changed = budgetCall({ operationId: 'changed', budget: 1300 });
    const f = approvalFixture({ calls: [original, changed] });
    const a = await present({ fixture: f, call: original });
    const b = await present({ fixture: f, call: changed });
    expect(a.card.arguments).toMatchObject({ input: original.input });
    expect(b.card.argumentsDigest).not.toBe(a.card.argumentsDigest);
    expect(await f.answer({ ...a.response, argumentsDigest: b.card.argumentsDigest })).toMatchObject({ ok: false });
    expect(await f.tools.card(a.detail)).toEqual({ ok: true, value: a.card });
    expect(f.sends).toEqual([]);
    expect(f.answers).toEqual([]);
    value({ result: await f.answer(a.response) });
    expect(f.sends).toEqual([1200]);
    expect(f.answers).toEqual([a.response]);
});

it('refuses changed arguments under an operation ID after the spend card is shown', async () => {
    const call = budgetCall({ operationId: 'edit-in-place', budget: 1200 });
    const f = approvalFixture({ calls: [call] });
    const { response, detail } = await present({ fixture: f, call });
    const changed = budgetCall({ operationId: call.operationId, budget: 1400 });
    expect(await f.tools.dispatch({ context: agent, call: changed })).toMatchObject({
        ok: false, error: { code: 'conflict' },
    });
    value({ result: await f.answer(response) });
    expect(await f.tools.operation(detail)).toMatchObject({
        ok: true, value: { status: 'completed', output: { dailyBudgetMinor: 1200 } },
    });
    expect(f.sends).toEqual([1200]);
});

it('refuses Allow exactly at the card expiry with no budget change', async () => {
    const call = budgetCall({ operationId: 'expires', budget: 1200 });
    const f = approvalFixture({ calls: [call] });
    const { card, response, detail } = await present({ fixture: f, call });
    f.advance({ to: card.expiresAt });
    expect(await f.answer(response)).toMatchObject({ ok: false, error: { code: 'expired', retryable: false } });
    expect(await f.tools.operation(detail)).toMatchObject({ ok: true, value: { status: 'interrupted' } });
    expect(f.answers).toEqual([]);
    expect(f.sends).toEqual([]);
    expect(f.budget()).toBe(1000);
});

it('records Allow but sends nothing when platform budget evidence has gone stale', async () => {
    const call = budgetCall({ operationId: 'stale-limit', budget: 1200 });
    const f = approvalFixture({ calls: [call] });
    const { card, response, detail } = await present({ fixture: f, call });
    const staleAt = 61000;
    expect(staleAt).toBeLessThan(card.expiresAt);
    f.advance({ to: staleAt });
    value({ result: await f.answer(response) });
    expect(f.answers).toEqual([response]);
    expect(await f.tools.operation(detail)).toMatchObject({ ok: true, value: { error: { code: 'forbidden' } } });
    expect(f.sends).toEqual([]);
    expect(f.budget()).toBe(1000);
});

it('records one answer and one handoff when two Allows race for one spend card', async () => {
    const call = budgetCall({ operationId: 'double-allow', budget: 1200 });
    const f = approvalFixture({ calls: [call] });
    const { response, detail } = await present({ fixture: f, call });
    const answers = await Promise.all([f.answer(response), f.answer({ ...response })]);
    expect(answers.filter(result => result.ok)).toHaveLength(1);
    expect(f.answers).toEqual([response]);
    expect(f.sends).toEqual([1200]);
    expect(await f.tools.operation(detail)).toMatchObject({
        ok: true, value: { status: 'completed', output: { dailyBudgetMinor: 1200 } },
    });
});

it('lets a handed-off write finish and blocks a second reviewed write behind a pending halt', async () => {
    const first = budgetCall({ operationId: 'first-write', budget: 1200 });
    const second = budgetCall({ operationId: 'second-write', budget: 1300 });
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const f = approvalFixture({ calls: [first, second], async beforeHandoff({ operationId }) {
        if (operationId !== first.operationId) return;
        entered.resolve();
        await finish.promise;
    } });
    const a = await present({ fixture: f, call: first });
    const b = await present({ fixture: f, call: second });
    const running = f.answer(a.response);
    try {
        await Promise.race([entered.promise, running.then(() => { throw new Error('Write never reached handoff'); })]);
        const halt = f.safety.haltAccount({ context: owner, adAccountId: accountId });
        await f.haltQueued;
        expect(value({ result: await f.repo.snapshot({ context: owner, accountId }) }).halted).toBe(false);
        const queued = f.answer(b.response);
        finish.resolve();
        const [firstAnswer, receipt, secondAnswer] = await Promise.all([running, halt, queued]);
        value({ result: firstAnswer });
        value({ result: receipt });
        value({ result: secondAnswer });
        expect(await f.repo.snapshot({ context: owner, accountId })).toMatchObject({ ok: true, value: { halted: true } });
        expect(await f.tools.operation(b.detail)).toMatchObject({ ok: true, value: { error: { code: 'forbidden' } } });
        expect(f.sends).toEqual([1200]);
        expect(f.budget()).toBe(1200);
    } finally {
        finish.resolve();
        await running;
    }
});

it('keeps an unmandated budget cut and a later raise on independently approved spend cards', async () => {
    const cut = budgetCall({ operationId: 'cut-budget', budget: 700 });
    const raise = budgetCall({ operationId: 'raise-budget', budget: 1500 });
    const f = approvalFixture({ calls: [cut, raise] });
    const reviewedCut = await present({ fixture: f, call: cut });
    expect(f.budget()).toBe(1000);
    value({ result: await f.answer(reviewedCut.response) });
    expect(f.budget()).toBe(700);
    const reviewedRaise = await present({ fixture: f, call: raise });
    expect(reviewedRaise.card.allowedChoices).toEqual(['allow', 'cancel']);
    expect(await f.answer({ ...reviewedCut.response, operationId: raise.operationId })).toMatchObject({ ok: false });
    expect(f.sends).toEqual([700]);
    value({ result: await f.answer(reviewedRaise.response) });
    expect(f.sends).toEqual([700, 1500]);
});

const flightWindow = { start: 2000, end: 2000 + 2 * 86400000 + 1 };
const flightTarget = {
    pluginId: 'fixture', connectionId: 'approval-connection', accountId,
    dailyBudget: { currency: 'USD', minorUnits: 6000 }, expectedExposure: { currency: 'USD', minorUnits: 18000 },
};
const flight: NeutralCampaignLaunch = {
    schemaVersion: 2, operationId: 'fractional-flight', name: 'Fractional flight', objective: 'traffic',
    schedule: { window: flightWindow, timezone: 'UTC' }, audience: { countries: ['US'] },
    ads: [{ creativeId: 'creative', destinationUrl: 'https://example.test' }], creativeDigest: 'c'.repeat(64),
    targets: [flightTarget],
};
const flightReview = { state: 'paused' as const, geography: 'US', dailyBudget: flightTarget.dailyBudget, window: flightWindow };

it('requires three daily budgets for a two-day flight with one extra millisecond', () => {
    const understated = { ...flightTarget, expectedExposure: { currency: 'USD', minorUnits: 12000 } };
    expect(checkDestinationReview({ campaign: { ...flight, targets: [understated] }, target: understated, review: flightReview }))
        .toMatchObject({ ok: false, error: { code: 'invalid_input', message: expect.stringContaining('18000 minor units USD') } });
    expect(checkDestinationReview({ campaign: flight, target: flightTarget, review: flightReview })).toEqual({ ok: true, value: undefined });
});

it('rejects a prepared destination review with a lower daily budget than the saved flight', () => {
    const review = { ...flightReview, dailyBudget: { currency: 'USD', minorUnits: 5000 } };
    expect(checkDestinationReview({ campaign: flight, target: flightTarget, review }))
        .toMatchObject({ ok: false, error: { code: 'conflict' } });
});

it('keeps a declined spend operation cancelled through a late Allow and agent retry', async () => {
    const call = budgetCall({ operationId: 'owner-declined', budget: 1200 });
    const f = approvalFixture({ calls: [call] });
    const { response, detail } = await present({ fixture: f, call });
    const decline = { ...response, choice: 'cancel' as const };
    value({ result: await f.answer(decline) });

    expect(await f.tools.card(detail)).toEqual({ ok: true, value: null });
    expect(await f.answer(response)).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(await f.tools.dispatch({ context: agent, call })).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    expect(await f.tools.operation(detail)).toMatchObject({ ok: true, value: { status: 'cancelled' } });
    expect(f.answers).toEqual([decline]);
    expect(f.sends).toEqual([]);
    expect(f.budget()).toBe(1000);
});

it('keeps separately reviewed spend on a second account available after halting the first', async () => {
    const call = budgetCall({ operationId: 'second-account', budget: 1800 });
    const f = approvalFixture({ calls: [call] });
    const { response, detail } = await present({ fixture: f, call });
    value({ result: await f.safety.haltAccount({ context: owner, adAccountId: 'another-account' }) });

    value({ result: await f.answer(response) });
    expect(await f.tools.operation(detail)).toMatchObject({ ok: true, value: { status: 'completed' } });
    expect(f.sends).toEqual([1800]);
});

it('fails closed when a valid daily budget would overflow the supported flight total', () => {
    const maxDaily = { currency: 'USD', minorUnits: Number.MAX_SAFE_INTEGER };
    const target = { ...flightTarget, dailyBudget: maxDaily, expectedExposure: maxDaily };
    const window = { start: 2000, end: 2000 + 86400000 };
    const campaign = { ...flight, schedule: { ...flight.schedule, window }, targets: [target] };
    const review = { ...flightReview, dailyBudget: maxDaily, window };

    expect(checkDestinationReview({ campaign, target, review })).toEqual({ ok: true, value: undefined });
    const extended = { ...window, end: window.end + 1 };
    expect(checkDestinationReview({
        campaign: { ...campaign, schedule: { ...campaign.schedule, window: extended } },
        target, review: { ...review, window: extended },
    })).toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
});
