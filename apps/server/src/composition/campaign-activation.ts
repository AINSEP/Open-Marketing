import { z } from 'zod';
import { campaignActivationInputSchema as selection, campaignActivationName as name, campaignActivationReviewSchema as reviewSchema, boundedJsonSchema, capabilityCatalog, digestSchema, neutralCampaignLaunchSchema,
    type CallContext, type CallOptions, type ClockPort, type IdPort, type Money, type ObserverPort, type Outcome, type ToolCall } from '@open-marketing/contracts';
import type { CampaignRepoPort } from '@open-marketing/campaigns';
import type { AccountBindingLookupPort } from '@open-marketing/workspaces';
import { createSafetyService, type AccountDispatchLockPort, type AdSpendCapView, type ActivationLimitEvidence, type CampaignConstituent, type ConfirmationExchangePort,
    type DispatchPermit, type EffectRequest, type FrozenDispatchRequest, type SafetyAuditPort, type SafetyRepoPort, type SpendPolicyPort } from '@open-marketing/safety';
import type { ActivationGuard, OmToolDefinition } from '../om-tool-types.js';
import { checkedDigest } from '../om-tools/dispatch-operation.js';
import { scopedReadContext } from '../om-tools/service-definition.js';
import { toolInputSchema } from '../om-tool-schema.js';
import type { ActivationReadback, bindCampaignActivationJobs } from './campaign-activation-jobs.js';
import { activationOutcomeUnknown } from './campaign-activation-jobs.js';
import { localFailure } from './local-auth.js';

const readId = 'campaign.activation-evidence.v1', writeId = 'campaign.activate-exact.v1';
const readSchema = capabilityCatalog[readId];
const argsSchema = z.strictObject({ tool: z.literal(name), input: selection, activation: reviewSchema });
type Review = z.infer<typeof reviewSchema>;
type Evidence = z.infer<typeof readSchema.output>;
type Scope = { context: CallContext; pluginId: string; connection: { connectionId: string; accountId: string } };
type Request = { context: CallContext; request: EffectRequest };
type Selection = { context: CallContext; input: z.infer<typeof selection> };
type Parent = { campaignId: string; entityIds: string[]; request: EffectRequest; call: CampaignConstituent };
type Invocation = Parameters<OmToolDefinition['invoke']>[0];

export type ActivationCapability = typeof readId | typeof writeId;
export type ActivationBinding = { pluginDigest: string; schemaFingerprint: string;
    invoke(input: { capabilityId: ActivationCapability; arguments: Record<string, unknown>; signal?: AbortSignal;
        authorization?: FrozenDispatchRequest; permit?: DispatchPermit; guard?: Invocation['activationGuard'] }): Promise<Outcome<unknown>> };
/** The host binds the exact account to the evidence read. The provider adapter must still prove its limits. */
export type CampaignActivationHost = { mode: 'desktop' | 'self_hosted'; drafts: Pick<CampaignRepoPort, 'getNeutral'>; repo: SafetyRepoPort;
    audit: SafetyAuditPort; policy: SpendPolicyPort; ids: IdPort;
    billingProof(input: Scope & { pluginDigest: string }, options?: CallOptions): Promise<Outcome<string>> };
type ActivationJobs = {
    activation: ReturnType<typeof bindCampaignActivationJobs>;
    dispatch(input: { context: CallContext; pluginId: string;
        input: { operationId: string; connectionId: string; accountId: string | null; arguments: Record<string, z.infer<typeof boundedJsonSchema>> };
        execute(): Promise<Outcome<unknown>> }): Promise<Outcome<unknown>>;
};
type Dependencies = { host: CampaignActivationHost; clock: ClockPort; observer: ObserverPort; confirmations: ConfirmationExchangePort;
    accountLocks: AccountDispatchLockPort; jobs: ActivationJobs;
    open(input: Scope & { billingProof: string }, options?: CallOptions): Promise<Outcome<ActivationBinding>>;
    deployment(input: { context: CallContext; operationId: string }): Promise<Outcome<Parent>> };

const unavailable = () => localFailure<never>({ message: 'Campaign activation requires a verified provider-enforced billing cap' });
const changed = () => localFailure<never>({ code: 'conflict', message: 'Campaign, deployment or spending evidence changed. Request a fresh launch review.' });

/** Only the current saved connection for this bound account can request provider billing evidence. */
export function servingCampaignActivationHost(required: Omit<CampaignActivationHost, 'policy' | 'billingProof'> & { accounts: AccountBindingLookupPort }): CampaignActivationHost {
    const { accounts, ...host } = required;
    return { ...host, policy: { async assess({ envelope }) {
        const allowed = envelope.accountId !== null && envelope.effects.join() === 'ad_spend'
            && envelope.moneyExposure !== null && envelope.requiredLimit?.semantics === 'maximum_billed';
        return { ok: true, value: { allowed } };
    } }, async billingProof({ context, pluginId, connection, pluginDigest }, options) {
        const bound = await accounts.find({ context: scopedReadContext({ context }), pluginId, externalAccountId: connection.accountId }, options);
        if (!bound.ok) return bound;
        const account = bound.value;
        const expected = { scope: context.scope, connectionId: connection.connectionId, externalAccountId: connection.accountId };
        if (!account || !same({ left: expected, right: { scope: account.scope, connectionId: account.connectionId, externalAccountId: account.externalAccountId } }))
            return localFailure({ code: 'forbidden', message: 'Activation account is no longer bound to this connection.' });
        return { ok: true, value: checkedDigest({ value: { account, pluginId, pluginDigest } }) };
    } };
}

/** Keep one catalog definition, one Safety barrier and one durable per-deployment claim. */
export function bindCampaignActivation(required: Dependencies) {
    const { host } = required;
    const effects = {
        async resolve(input: Request, options?: CallOptions) {
            const current = await frozenBinding({ ...input, dependencies: required }, options);
            return current.ok ? { ok: true as const, value: input.request.envelope } : current;
        },
        verifyGenerationQuote: async () => unavailable(), verifyHaltStop: async () => unavailable(),
    };
    const safety = createSafetyService({ ...required, ...host, effects,
        platformLimits: { get: async () => unavailable(), activation: (input, options) => safetyEvidence({ ...input, dependencies: required }, options) } });
    async function verifyEgress({ context, request, signal }: { context: CallContext; request: FrozenDispatchRequest; signal?: AbortSignal }): Promise<Outcome<void>> {
        const verified = await effects.resolve({ context, request }, { signal });
        if (!verified.ok) return verified;
        const policy = await host.policy.assess({ context, envelope: verified.value }, { signal });
        if (!policy.ok || !policy.value.allowed) return localFailure({ code: 'forbidden', message: 'Current spend policy denied the campaign change' });
        const confirmation = await required.confirmations.verify({ context, request, classification: 'spend' }, { signal });
        return confirmation.ok ? { ok: true as const, value: undefined } : confirmation;
    }
    const activationDispatch = required.jobs.activation.dispatch({ mode: host.mode, locks: required.accountLocks,
        verifyEgress: ({ context, intent, signal }) => verifyEgress({ context, request: intent.request, signal }) });
    const dispatch: NonNullable<OmToolDefinition['activationDispatch']> = input => {
        const args = argsSchema.safeParse(input.request.arguments);
        return args.success && args.data.input.budgetIncrease
            ? dispatchBudget({ ...input, args: args.data, jobs: required.jobs, verifyEgress })
            : activationDispatch(input);
    };
    const definition: OmToolDefinition = { name, description: `Review taking a paused campaign live or increasing an ad set's daily budget.
Use when: The owner explicitly asks to launch an eligible paused deployment or increase its daily budget.
Don't use when: The campaign is only saved locally, or the owner wants to pause it.
Arguments: Supply campaignId and deploymentOperationId. For a daily budget increase, supply its exact dailyBudget and spendCap. In chat, the owner sends om om_campaign_activate followed by the exact JSON arguments as the whole message.
Returns: An exact spend approval card, then an activation or budget receipt after owner approval.
Side effects: Launch or budget changes can spend money. A lifetime budget can be spent in one day and counts in full against the daily cap.
Fails when: Provider billing evidence is missing (unavailable), the owner request is missing or the account is halted (forbidden), or reviewed details changed (conflict)`,
        capability: 'Exact campaign launch or budget increase', inputSchema: toolInputSchema({ schema: selection }), effects: ['ad_spend'],
        revision: '2', policy: 'spend', ownerOnly: true, requiresOwnerIntent: true, sideEffects: 'external', safety, activationDispatch: dispatch,
        parse: ({ input }) => selection.safeParse(input).success ? { ok: true, value: selection.parse(input) }
            : localFailure({ code: 'invalid_input', message: 'Choose a campaign and its paused deployment' }),
        prepareEffect: (input, options) => prepare({ ...input, dependencies: required }, options),
        invoke: input => activate({ ...input, dependencies: required }),
    };
    const readback: ActivationReadback = async ({ context, intent, signal }) => {
        const parsed = argsSchema.safeParse(intent.request.arguments);
        if (!parsed.success) return changed();
        const review = parsed.data.activation;
        const target = { connectionId: review.connectionId, accountId: review.accountId };
        const binding = await openVerified({ dependencies: required, context, pluginId: review.pluginId, connection: target,
            pluginDigest: intent.request.pluginDigest }, { signal });
        if (!binding.ok) return binding;
        if (binding.value.schemaFingerprint !== intent.request.schemaFingerprint) return changed();
        const evidence = await readEvidence({ binding: binding.value, target, signal, provider: { campaignId: review.campaignId, entityIds: intent.selection.entityIds } });
        return evidence.ok ? { ok: true, value: evidence.value.entities.map(({ entityId, configured, effective }) => ({ entityId, configured, effective })) } : evidence;
    };
    return { definition, readback };
}

/** Resolve the immutable paused job and the current scoped draft before reading provider data. */
async function pausedSource({ context, input, dependencies }: Selection & { dependencies: Dependencies }, options?: CallOptions) {
    const parent = await dependencies.deployment({ context, operationId: input.deploymentOperationId });
    if (!parent.ok) return parent;
    const deployed = neutralCampaignLaunchSchema.safeParse(parent.value.request.arguments.campaign);
    const called = z.looseObject({ campaignId: selection.shape.campaignId }).safeParse(parent.value.request.arguments.input);
    if (!deployed.success || !called.success || called.data.campaignId !== input.campaignId || deployed.data.targets.length !== 1)
        return localFailure<never>({ message: 'Activation requires one existing deployment of this campaign' });
    const draft = await dependencies.host.drafts.getNeutral({ context, campaignId: input.campaignId }, options);
    if (!draft.ok) return draft;
    const draftDigest = checkedDigest({ value: deployed.data });
    if (!draft.value || draftDigest !== checkedDigest({ value: draft.value.campaign })) return changed();
    const target = deployed.data.targets[0];
    if (!same({ left: [target.accountId, target.connectionId], right: [parent.value.call.envelope.accountId, parent.value.call.envelope.connectionId] })) return changed();
    const provider = readSchema.input.safeParse({ campaignId: parent.value.campaignId, entityIds: parent.value.entityIds });
    if (!provider.success) return localFailure<never>({ message: 'Deployment lacks a complete bounded campaign hierarchy' });
    return { ok: true as const, value: { draft: deployed.data, draftDigest, target, provider: provider.data, pluginDigest: parent.value.call.pluginDigest,
        dailySpendCap: draft.value.dailySpendCap } };
}

/** A requested local ceiling can only narrow the already-verified provider limit. */
function overRequestedCap({ cap, ceiling }: { cap?: Money; ceiling: Money }): boolean {
    return !!cap && (cap.currency !== ceiling.currency || cap.minorUnits < ceiling.minorUnits);
}

async function boundSource(input: Selection & { dependencies: Dependencies }, options?: CallOptions) {
    const source = await pausedSource(input, options);
    if (!source.ok) return source;
    const { pluginId, connectionId, accountId } = source.value.target;
    const scope = { context: input.context, pluginId, connection: { connectionId, accountId } };
    const binding = await openVerified({ ...scope, pluginDigest: source.value.pluginDigest, dependencies: input.dependencies }, options);
    if (!binding.ok) return binding;
    return { ok: true as const, value: { ...source.value, binding: binding.value } };
}

async function openVerified({ dependencies, ...scope }: Scope & { pluginDigest: string; dependencies: Dependencies }, options?: CallOptions) {
    const proof = await dependencies.host.billingProof(scope, options);
    if (!proof.ok || !digestSchema.safeParse(proof.value).success) return unavailable();
    const binding = await dependencies.open({ ...scope, billingProof: proof.value }, options);
    return binding.ok && binding.value.pluginDigest !== scope.pluginDigest ? changed() : binding;
}

async function prepare({ context, call, dependencies }: { context: CallContext; call: ToolCall; dependencies: Dependencies }, options?: CallOptions): Promise<Outcome<EffectRequest>> {
    const input = selection.safeParse(call.input);
    if (!input.success) return localFailure({ code: 'invalid_input', message: 'Choose a campaign and its paused deployment' });
    const source = await boundSource({ context, input: input.data, dependencies }, options);
    if (!source.ok) return source;
    const open = await canReview({ ...source.value, context, dependencies }, options);
    if (!open.ok) return open;
    const evidence = await readEvidence({ ...source.value, signal: options?.signal });
    if (!evidence.ok) return evidence;
    const budget = reviewBudget({ input: input.data, evidence: evidence.value, draft: source.value.draft,
        target: source.value.target });
    if (!budget.ok) return budget;
    const { coverage, accountLimit } = evidence.value;
    const { target, draft, draftDigest, binding } = source.value;
    const window = { start: Math.max(coverage.start, dependencies.clock.now({})), end: coverage.end };
    if (window.start >= window.end) return localFailure({ code: 'expired', message: 'Campaign schedule has ended' });
    if (accountLimit.room.minorUnits < evidence.value.flightCeiling.minorUnits) return localFailure({ code: 'limit_exceeded', message: 'Provider account room is too low for this change' });
    const cap = await dependencies.host.repo.getAdSpendCap({ context }, options);
    if (!cap.ok) return cap;
    return reviewRequest({ operationId: call.operationId, input: input.data, evidence: evidence.value, window,
        draftDigest, target, name: draft.name, binding, cap: cap.value, budgetEntityId: budget.value });
}

function reviewBudget(required: { input: Selection['input']; evidence: Evidence; draft: { schedule: { window: Evidence['coverage'] } };
    target: { dailyBudget?: Money; lifetimeBudget?: Money } }): Outcome<string | undefined> {
    const { evidence, input: { budgetIncrease }, draft, target } = required;
    if (!same({ left: evidence.coverage, right: draft.schedule.window })) return changed();
    if (Boolean(target.lifetimeBudget) !== (evidence.budgetKind === 'lifetime')) return changed();
    if (budgetIncrease && target.lifetimeBudget)
        return localFailure({ code: 'invalid_input', message: 'Budget increases apply to daily budgets only. Activate the lifetime budget as saved.' });
    if (budgetIncrease) return reviewedBudgetEntity({ evidence, ...budgetIncrease });
    if (evidence.entities.every(entity => entity.configured === 'active'))
        return localFailure({ code: 'conflict', message: 'Campaign is already active' });
    if (!same({ left: evidence.configuredBudget, right: target.lifetimeBudget ?? target.dailyBudget }) || !evidence.entities.every(entity => entity.configured === 'paused')) return changed();
    return { ok: true, value: undefined };
}

function reviewedBudgetEntity({ evidence, dailyBudget, spendCap }: { evidence: Evidence; dailyBudget: Money; spendCap: Money }): Outcome<string> {
    const { configuredBudget, dailyCeiling } = evidence;
    const sets = evidence.entities.filter(entity => entity.kind === 'adset');
    if (sets.length !== 1 || dailyBudget.currency !== configuredBudget.currency || !validBudgetRange({ dailyBudget, evidence, spendCap }))
        return localFailure({ code: 'limit_exceeded', message: 'Choose a higher daily budget within the verified cap and a spend cap that covers the verified maximum' });
    if (dailyCeiling.minorUnits > spendCap.minorUnits) return localFailure({ code: 'limit_exceeded', message: 'The verified maximum exceeds the selected spend cap' });
    return { ok: true, value: sets[0].entityId };
}

function validBudgetRange({ dailyBudget, evidence, spendCap }: { dailyBudget: Money; evidence: Evidence; spendCap: Money }): boolean {
    return spendCap.currency === evidence.dailyCeiling.currency && dailyBudget.minorUnits > evidence.configuredBudget.minorUnits
        && dailyBudget.minorUnits <= evidence.dailyCeiling.minorUnits;
}

async function canReview({ context, target: { accountId }, dependencies }: { context: CallContext; target: Scope['connection']; dependencies: Dependencies }, options?: CallOptions): Promise<Outcome<void>> {
    const state = await dependencies.host.repo.snapshot({ context, accountId }, options);
    if (!state.ok) return state;
    if (state.value.halted) return localFailure({ code: 'forbidden', message: 'The ad account is halted.' });
    return dependencies.accountLocks.hasPendingHalt({ context, accountId })
        ? localFailure({ code: 'forbidden', message: 'A halt is pending for the ad account.' }) : { ok: true, value: undefined };
}

function reviewRequest(input: { operationId: string; input: Selection['input']; evidence: Evidence; window: Evidence['coverage']; draftDigest: string;
    target: Scope['connection'] & { pluginId: string }; name: string; binding: ActivationBinding; cap: AdSpendCapView | null; budgetEntityId?: string }): Outcome<EffectRequest> {
    const { accountId, connectionId, pluginId } = input.target;
    const { dailyCeiling, flightCeiling, timezone, materialDigest, accountLimit } = input.evidence;
    const { cap } = input;
    const activation: Review = { ...input.evidence, deploymentOperationId: input.input.deploymentOperationId, pluginId, connectionId,
        name: input.name, draftDigest: input.draftDigest, ...(input.budgetEntityId && { budgetEntityId: input.budgetEntityId }), workspaceDailyCap: cap?.daily ?? null,
        workspaceDailyRoom: cap ? { currency: cap.daily.currency, minorUnits: Math.max(0, cap.daily.minorUnits - cap.usedToday.minorUnits) } : null };
    const args = { tool: name, input: input.input, activation };
    return { ok: true, value: { arguments: args, activation: { pluginId, reviewedRoom: accountLimit.room }, pluginDigest: input.binding.pluginDigest, schemaFingerprint: input.binding.schemaFingerprint,
        envelope: { operationId: input.operationId, accountId, connectionId, effects: ['ad_spend'], argumentsDigest: checkedDigest({ value: args }),
            moneyExposure: { amount: flightCeiling, dailyCeiling, window: input.window, ...(input.evidence.budgetKind && { lifetimeBudget: true as const }) },
            requiredLimit: { amount: dailyCeiling, timezone, semantics: 'maximum_billed', evidenceId: materialDigest } } } };
}

async function frozenBinding({ context, request, dependencies }: Request & { dependencies: Dependencies }, options?: CallOptions) {
    const args = argsSchema.safeParse(request.arguments);
    if (!args.success || !request.activation) return changed();
    const { activation: review, input } = args.data;
    const source = await boundSource({ context, input, dependencies }, options);
    if (!source.ok) return source;
    const { provider, target, binding, draftDigest } = source.value;
    if (overRequestedCap({ cap: source.value.dailySpendCap, ceiling: review.dailyCeiling })) return changed();
    const identity = [provider.campaignId, draftDigest, target.pluginId, target.connectionId, target.accountId, binding.pluginDigest, binding.schemaFingerprint];
    const frozen = [review.campaignId, review.draftDigest, request.activation.pluginId, request.envelope.connectionId, request.envelope.accountId, request.pluginDigest, request.schemaFingerprint];
    if (!same({ left: [identity, request.activation.reviewedRoom], right: [frozen, review.accountLimit.room] }) || review.deploymentOperationId !== input.deploymentOperationId
        || !sameIds({ left: provider.entityIds, right: review.entities.map(entity => entity.entityId) })) return changed();
    return { ok: true as const, value: { provider, target, binding, review } };
}

async function safetyEvidence(input: Request & { dependencies: Dependencies }, options?: CallOptions): Promise<Outcome<ActivationLimitEvidence>> {
    const current = await frozenBinding(input, options);
    if (!current.ok) return current;
    const { review, binding, target } = current.value;
    const evidence = await readEvidence({ ...current.value, signal: options?.signal });
    if (!evidence.ok) return evidence;
    if (!same({ left: material(evidence.value), right: material(review) })) return changed();
    const { coverage, dailyCeiling, flightCeiling, accountLimit, accountId, timezone, materialDigest } = evidence.value;
    return { ok: true, value: { coverage, dailyCeiling, flightCeiling, accountLimit, accountId, timezone, evidenceId: materialDigest,
        pluginId: target.pluginId, connectionId: target.connectionId, pluginDigest: binding.pluginDigest, schemaFingerprint: binding.schemaFingerprint } };
}

async function readEvidence({ binding, target, provider, signal, dailySpendCap }: { binding: ActivationBinding; target: Scope['connection'];
    provider: z.infer<typeof readSchema.input>; signal?: AbortSignal; dailySpendCap?: Money }): Promise<Outcome<Evidence>> {
    const reply = await binding.invoke({ capabilityId: readId, arguments: provider, signal });
    if (!reply.ok) return unavailable();
    const parsed = readSchema.output.safeParse(reply.value);
    if (!parsed.success) return unavailable();
    const { accountId, campaignId, entities } = parsed.data;
    if (accountId !== target.accountId || campaignId !== provider.campaignId
        || !sameIds({ left: entities.map(entity => entity.entityId), right: provider.entityIds })) return changed();
    if (overRequestedCap({ cap: dailySpendCap, ceiling: parsed.data.dailyCeiling }))
        return localFailure({ code: 'limit_exceeded', message: 'The verified daily maximum exceeds the saved campaign cap' });
    return { ok: true, value: parsed.data };
}

function material(evidence: Evidence) {
    const { accountId, campaignId, coverage, timezone, configuredBudget, dailyCeiling, flightCeiling, accountLimit, entities, materialDigest } = evidence;
    return { accountId, campaignId, coverage, timezone, configuredBudget, dailyCeiling, flightCeiling, cap: accountLimit.cap, materialDigest,
        entities: entities.map(({ effective: _effective, ...entity }) => entity) };
}

async function activate({ context, authorization, permit, signal, activationGuard, dependencies }: Invocation & { dependencies: Dependencies }): Promise<Outcome<unknown>> {
    if (!authorization || !permit?.accountCommitmentMinor || !activationGuard) return localFailure({ code: 'forbidden', message: 'Activation requires a verified exact permit' });
    const current = await frozenBinding({ context, request: authorization, dependencies }, { signal });
    if (!current.ok) return current;
    const { review } = current.value;
    const args = argsSchema.parse(authorization.arguments);
    const budget = args.input.budgetIncrease;
    const exact = capabilityCatalog[writeId].input.safeParse({ operationId: authorization.envelope.operationId,
        campaignId: review.campaignId, entityIds: review.entities.map(entity => entity.entityId), evidenceDigest: review.materialDigest,
        maxDailyBudgetMinor: review.configuredBudget.minorUnits, minimumAccountRoomMinor: permit.accountCommitmentMinor,
        ...(budget && { budgetIncrease: { entityId: review.budgetEntityId, dailyBudgetMinor: budget.dailyBudget.minorUnits } }) });
    if (!exact.success) return changed();
    const result = await current.value.binding.invoke({ capabilityId: writeId, arguments: exact.data, signal, authorization, permit, guard: activationGuard });
    if (result.ok) return result;
    return result.error.code === 'conflict' ? changed() : unavailable();
}

/** The plugin also reports an unread change as a successful call, with an unknown status. */
const budgetObserved = z.object({ status: z.literal('budget_observed') });

/** Budget changes use the existing scoped plugin job claim. The authenticated request and
 * Safety permit bind a single decoded amount to one ad set before any native mutation. */
async function dispatchBudget(required: Parameters<NonNullable<OmToolDefinition['activationDispatch']>>[0] & {
    args: z.infer<typeof argsSchema>; jobs: Dependencies['jobs'];
    verifyEgress(input: { context: CallContext; request: FrozenDispatchRequest; signal?: AbortSignal }): Promise<Outcome<unknown>>;
}): Promise<Outcome<unknown>> {
    const { context, request, args, signal } = required;
    const { operationId, connectionId, accountId, argumentsDigest } = request.envelope;
    const expected = args.input.budgetIncrease?.dailyBudget.minorUnits;
    const entityId = args.activation.budgetEntityId;
    let used = false;
    let sent = false;
    let claimed = false;
    const guard: ActivationGuard = async mutation => {
        if (used || mutation.action !== 'raise_daily_budget' || mutation.operationId !== operationId
            || mutation.entityId !== entityId || mutation.dailyBudgetMinor !== expected
            || mutation.permit.operationId !== operationId || mutation.permit.approvalId !== request.approvalId || mutation.permit.argumentsDigest !== argumentsDigest)
            return localFailure({ code: 'forbidden', message: 'Budget mutation differs from the approved values' });
        used = true;
        const verified = await required.verifyEgress({ context, request, signal });
        if (!verified.ok) return verified;
        sent = true;
        return mutation.send();
    };
    const result = await required.jobs.dispatch({ context, pluginId: args.activation.pluginId,
        input: { operationId, connectionId, accountId, arguments: z.record(z.string(), boundedJsonSchema).parse(args) },
        execute: () => { claimed = true; return required.dispatch({ activationGuard: guard }); } });
    const observed = result.ok && budgetObserved.safeParse(result.value).success;
    // A sent change not seen to apply, or an operation another job already claimed, may have applied.
    const uncertain = sent ? !observed : !claimed && !result.ok && result.error.code === 'conflict';
    return uncertain ? activationOutcomeUnknown : result;
}

function same({ left, right }: { left: unknown; right: unknown }): boolean {
    return checkedDigest({ value: left }) === checkedDigest({ value: right });
}
function sameIds({ left, right }: { left: string[]; right: string[] }): boolean {
    return same({ left: [...left].sort(), right: [...right].sort() });
}
