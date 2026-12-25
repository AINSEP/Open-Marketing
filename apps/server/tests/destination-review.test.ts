import { expect, it } from 'vitest';
import { neutralCampaignLaunchSchema } from '@open-marketing/contracts';
import { checkDestinationReview, type DestinationReview } from '../src/composition/agent-plugin-backends.js';

function fixture(required: { daily?: number; exposure?: number; ages?: { min: number; max: number } }) {
    const campaign = neutralCampaignLaunchSchema.parse({
        schemaVersion: 2, operationId: 'social-draft', name: 'Traffic', objective: 'traffic',
        schedule: { window: { start: 1791849600000, end: 1791849600000 + 86400001 }, timezone: 'UTC' },
        audience: { countries: ['US'], ageRange: required.ages },
        ads: [{ creativeId: 'creative', destinationUrl: 'https://example.test/landing' }], creativeDigest: 'a'.repeat(64),
        targets: [{ pluginId: 'fixture-ads', connectionId: 'connection', accountId: '123',
            dailyBudget: { minorUnits: required.daily ?? 4321, currency: 'USD' },
            expectedExposure: { minorUnits: required.exposure ?? 8642, currency: 'USD' } }],
    });
    const [target] = campaign.targets;
    if (!target) throw new Error('Expected a campaign target');
    const review: DestinationReview = { state: 'paused', dailyBudget: target.dailyBudget, window: campaign.schedule.window,
        geography: 'US', ages: campaign.audience.ageRange };
    return { campaign, target, review };
}

it.each([
    { label: 'daily budget', change: { dailyBudget: { minorUnits: 4322, currency: 'USD' } } },
    { label: 'currency', change: { dailyBudget: { minorUnits: 4321, currency: 'EUR' } } },
    { label: 'flight', change: { window: { start: 1791849600000, end: 1792022400000 } } },
])('rejects a prepared review with a changed $label', ({ change }) => {
    const input = fixture({});
    expect(checkDestinationReview({ ...input, review: { ...input.review, ...change } })).toStrictEqual({
        ok: false, error: { code: 'conflict', message: 'Prepared budget, currency or flight differs from the draft', retryable: false },
    });
});

it.each([{ min: 21, max: 64 }, undefined])('rejects requested ages 18–65 when prepared ages are %j', ages => {
    const input = fixture({ ages: { min: 18, max: 65 } });
    expect(checkDestinationReview({ ...input, review: { ...input.review, ages } })).toStrictEqual({
        ok: false, error: { code: 'invalid_input', message: 'Destination cannot honor the requested age range', retryable: false },
    });
});

it('reports the exact BigInt nominal exposure when it exceeds the supported range', () => {
    expect(checkDestinationReview(fixture({ daily: Number.MAX_SAFE_INTEGER, exposure: Number.MAX_SAFE_INTEGER }))).toStrictEqual({
        ok: false, error: { code: 'limit_exceeded',
            message: 'Nominal flight estimate 18014398509481982 minor units USD exceeds the supported range', retryable: false },
    });
});

it('tells the owner the exact exposure for a flight rounded up to two days', () => {
    expect(checkDestinationReview(fixture({ exposure: 4321 }))).toStrictEqual({
        ok: false, error: { code: 'invalid_input', message: 'Set expected exposure for fixture-ads account 123 to 8642 minor units USD', retryable: false },
    });
});

it('accepts matching budget, flight, ages and nominal exposure', () => {
    expect(checkDestinationReview(fixture({ ages: { min: 18, max: 65 } }))).toStrictEqual({ ok: true, value: undefined });
});

it('accepts exact exposure without a review when the draft asks for no age range', () => {
    expect(checkDestinationReview({ ...fixture({}), review: null })).toStrictEqual({ ok: true, value: undefined });
});

it.each([
    { filter: { gender: 'female' as const }, echoed: { gender: 'female' as const }, message: 'Destination cannot target by gender' },
    { filter: { interests: ['yoga', 'Running'] }, echoed: { interests: ['Running', 'Yoga'] }, message: 'Destination cannot target by interests' },
])('refuses a destination that drops a requested filter: $message', ({ filter, echoed, message }) => {
    const input = fixture({});
    const campaign = { ...input.campaign, audience: { ...input.campaign.audience, ...filter } };
    expect(checkDestinationReview({ ...input, campaign })).toStrictEqual({ ok: false, error: { code: 'invalid_input', message, retryable: false } });
    expect(checkDestinationReview({ ...input, campaign, review: { ...input.review, ...echoed } })).toStrictEqual({ ok: true, value: undefined });
});

it('refuses a destination that does not declare the requested special ad category', () => {
    const input = fixture({});
    const campaign = { ...input.campaign, specialCategory: 'housing' as const };
    expect(checkDestinationReview({ ...input, campaign })).toMatchObject({
        ok: false, error: { code: 'invalid_input', message: expect.stringContaining('cannot declare a special ad category') },
    });
    expect(checkDestinationReview({ ...input, campaign, review: { ...input.review, specialCategory: 'housing' as const } })).toStrictEqual({ ok: true, value: undefined });
});

function lifetimeFixture(required: { total: number; exposure: number }) {
    const input = fixture({});
    const { dailyBudget: _daily, ...rest } = input.target;
    const lifetimeBudget = { minorUnits: required.total, currency: 'USD' };
    const target = { ...rest, lifetimeBudget, expectedExposure: { minorUnits: required.exposure, currency: 'USD' } };
    const review: DestinationReview = { state: 'paused', lifetimeBudget, window: input.campaign.schedule.window, geography: 'US' };
    return { campaign: { ...input.campaign, targets: [target] }, target, review };
}

it('counts a lifetime budget as the whole exposure, whatever the flight length', () => {
    expect(checkDestinationReview(lifetimeFixture({ total: 5000, exposure: 5000 }))).toStrictEqual({ ok: true, value: undefined });
    expect(checkDestinationReview(lifetimeFixture({ total: 5000, exposure: 10000 }))).toMatchObject({
        ok: false, error: { message: 'Set expected exposure for fixture-ads account 123 to 5000 minor units USD' },
    });
});

it('rejects a prepared review that turned a lifetime budget into a daily one', () => {
    const input = lifetimeFixture({ total: 5000, exposure: 5000 });
    const review: DestinationReview = { ...input.review, lifetimeBudget: undefined, dailyBudget: { minorUnits: 5000, currency: 'USD' } };
    expect(checkDestinationReview({ ...input, review })).toMatchObject({ ok: false, error: { code: 'conflict' } });
});

it.each([
    { label: 'neither budget', budgets: {} },
    { label: 'both budgets', budgets: { dailyBudget: { minorUnits: 1, currency: 'USD' }, lifetimeBudget: { minorUnits: 2, currency: 'USD' } } },
])('requires exactly one budget: $label', ({ budgets }) => {
    const { campaign, target } = fixture({});
    const { dailyBudget: _daily, ...rest } = target;
    expect(neutralCampaignLaunchSchema.safeParse({ ...campaign, targets: [{ ...rest, ...budgets }] }).success).toBe(false);
});

it('requires the platform to echo the exact approved native form', () => {
    const input = fixture({});
    const nativeLeadForm = { formId: '789', pageId: '456', formName: 'Request a quote' };
    const target = { ...input.target, nativeLeadForm };
    const campaign = neutralCampaignLaunchSchema.parse({ ...input.campaign, objective: 'leads', targets: [target] });
    expect(checkDestinationReview({ ...input, campaign, target })).toMatchObject({ ok: false, error: { code: 'conflict' } });
    expect(checkDestinationReview({ ...input, campaign, target, review: { ...input.review, nativeLeadForm } })).toEqual({ ok: true, value: undefined });
});
