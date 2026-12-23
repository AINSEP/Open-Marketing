/** Local fixture backend and transactional campaign adapter over the ONE jobs outbox. */
import { z } from 'zod';
import { createHash } from 'node:crypto';
import { callContextSchema, digestSchema, idSchema, boundedJsonSchema, neutralCampaignLaunchSchema, parseBoundary, chatImageMaxBytes, launchNotSentDetail, toolFailureDetailSchema } from '@open-marketing/contracts';
import type { AppError, CallContext, CallOptions, CampaignValidationEvidence, ClockPort, IdPort, NeutralCampaignLaunch, ObserverPort, Outcome, SqlSession, UnitOfWork } from '@open-marketing/contracts';
import { campaignRevisionSchema, checkMissingItems, createCampaignService } from '@open-marketing/campaigns';
import type { CampaignRepoPort, CampaignJobPort, CampaignJob, CampaignSafetyPort, CampaignCapabilityPort } from '@open-marketing/campaigns';
import { appendJobEvidence, enqueueInlineJob, createSqlJobRepo, jobTenant, JobStoreError } from '@open-marketing/jobs';
import type { ApprovalAnswer, CampaignConstituent, VerifiedEffectResolverPort, SpendPolicyPort, EffectRequest, SafetyRepoPort } from '@open-marketing/safety';
import { digestArguments, effectRequestSchema } from '@open-marketing/safety';
import type { AuditService } from '@open-marketing/audit';
import type { MediaLibrary } from '@open-marketing/media-library';
import { catalogAuditPort } from './catalog.js';
import { formRetryPolicy } from './forms.js';
import { localFailure } from './local-auth.js';
import { isUnsentRefusal, unsentRefusal } from '../om-tools/unsent-refusal.js';
import { bindAgentPluginJobs, checkDestinationReview, zeroHandoffCampaignHalt } from './agent-plugin-backends.js';
import { bindCampaignEditGuard, bindCampaignEditRepo } from './campaign-edit.js';
import type { DestinationReview } from './agent-plugin-backends.js';
import { toolInputSchema } from '../om-tool-schema.js';
import type { OmToolDefinition } from '../om-tool-types.js';

const payloadSchema = z.object({ intent: z.object({ kind: z.literal('create'), campaignId: idSchema }) });
// Match CampaignJobPort and its memory double: get/claim take a key, finish adds only status.
const jobKeySchema = z.strictObject({ context: callContextSchema, operationId: idSchema });
const jobFinishSchema = jobKeySchema.extend({ status: z.enum(['submitted', 'unknown']) });
type Input = Parameters<CampaignJobPort['get']>[0];
/** Creation intent is the job's immutable payload. Enqueue and reserved lease commit atomically;
 * the generic worker cannot take this inline campaign operation. Expired claims reconcile.
 * No launch enqueue is authorized in this local binding. @complexity Constant bounded queries. */
export function bindCampaignJobs(required: { unit: UnitOfWork; repo: CampaignRepoPort; clock: ClockPort; ids: IdPort; observer: ObserverPort }): CampaignJobPort {
    const database = required.unit;
    const outbox = createSqlJobRepo({ database, clock: required.clock, ids: required.ids, retryPolicy: formRetryPolicy }).outbox;
    /** Strict scoped-key read; rejects extra fields before I/O. Returns immutable intent or null.
     * @complexity Constant bounded queries and O(n) bounded intent bytes/space. */
    async function get(input: Input): Promise<Outcome<CampaignJob | null>> {
        if (!jobKeySchema.safeParse(input).success) return localFailure({ code: 'invalid_input', message: 'Invalid campaign job key' });
        const rows = await database.transaction({ work: ({ session }) => session.query({ text: 'SELECT id FROM job WHERE tenant_id=$1 AND idempotency_key=$2 AND operation=$3', values: [jobTenant(input), 'campaign:' + input.operationId, 'campaign.create'] }) });
        const row = z.array(z.object({ id: idSchema })).max(1).parse(rows.rows)[0];
        if (!row) return { ok: true, value: null };
        const stored = await outbox.get({ tenantId: jobTenant(input), id: row.id });
        if (!stored) return localFailure({ message: 'Campaign job disappeared' });
        const job = z.object({ payload: z.object({ intent: boundedJsonSchema }) }).parse(JSON.parse(stored.payload));
        const payload = payloadSchema.parse(job.payload);
        const record = await required.repo.get({ context: input.context, campaignId: payload.intent.campaignId });
        if (!record.ok) return record;
        if (!record.value) return localFailure({ message: 'Campaign intent unavailable' });
        const intent = { kind: 'create' as const, campaignId: payload.intent.campaignId, draft: record.value.draft };
        const digest = digestArguments({ arguments: intent });
        const savedDigest = digestArguments({ arguments: job.payload.intent });
        if (!digest.ok || !savedDigest.ok || digest.value !== savedDigest.value || record.value.draft.operationId !== input.operationId) return localFailure({ code: 'conflict', message: 'Campaign intent changed' });
        const states = { leased: 'queued', dispatching: 'dispatching', succeeded: 'submitted', reconcile: 'unknown' } as const;
        const status = states[stored.state as keyof typeof states];
        if (!status) return localFailure({ code: 'conflict', message: 'Campaign job is not dispatchable' });
        return { ok: true, value: { jobId: stored.id, scope: input.context.scope, operationId: input.operationId,
            argumentsDigest: stored.requestDigest, intent, status } };
    }
    const ports: CampaignJobPort = {
        async enqueue(input) {
            if (input.intent.kind !== 'create') return localFailure({ code: 'forbidden', message: 'I-2: exact launch outbox binding required' });
            // Campaign jobs bind SHA-256 of schema-ordered draft JSON, independently of safety's tool digest.
            const digest = createHash('sha256').update(JSON.stringify(input.intent.draft)).digest('hex');
            if (digest !== input.argumentsDigest || input.intent.draft.operationId !== input.operationId) return localFailure({ code: 'conflict', message: 'Campaign creation identity mismatch' });
            const queued = await enqueueInlineJob({ database, clock: required.clock, ids: required.ids, context: input.context, leaseMs: 60000,
                job: { handler: 'campaign.create', operationId: input.operationId, idempotencyKey: 'campaign:' + input.operationId,
                    argumentsDigest: input.argumentsDigest, payload: { intent: input.intent } } });
            if (!queued.ok) return queued;
            if (queued.value.kind === 'conflict') return localFailure({ code: 'conflict', message: 'Campaign intent changed' });
            return { ok: true, value: { jobId: queued.value.job.id } };
        }, get,
        async claim(input) {
            const current = await get(input);
            if (!current.ok || !current.value) return current;
            const stored = await outbox.get({ tenantId: jobTenant(input), id: current.value.jobId });
            if (!stored?.leaseToken) return { ok: true, value: null };
            const claimed = await outbox.beginDispatch({ tenantId: jobTenant(input), id: stored.id, token: stored.leaseToken, now: required.clock.now({}) });
            if (!claimed) return { ok: true, value: null };
            return get(input);
        },
        async finish(input) {
            if (!jobFinishSchema.safeParse(input).success) return localFailure({ code: 'invalid_input', message: 'Invalid campaign job completion' });
            const current = await get({ context: input.context, operationId: input.operationId });
            if (!current.ok) return current;
            if (!current.value) return localFailure({ code: 'conflict', message: 'Unclaimed campaign cannot finish' });
            const tenantId = jobTenant(input), id = current.value.jobId;
            const stored = await outbox.get({ tenantId, id });
            if (!stored) return localFailure({ code: 'conflict', message: 'Campaign claim changed' });
            if (stored.state === 'succeeded') return { ok: true, value: undefined };
            if (stored.state === 'reconcile') return resolve({ ...input, job: current.value });
            if (stored.state !== 'dispatching' || !stored.leaseToken) return localFailure({ code: 'conflict', message: 'Campaign claim changed' });
            const completed = await outbox.complete({ tenantId, id, token: stored.leaseToken, now: required.clock.now({}) },
                { state: input.status === 'submitted' ? 'succeeded' : 'reconcile' });
            return completed ? { ok: true, value: undefined } : localFailure({ code: 'conflict', message: 'Campaign completion lost its lease; reconcile' });
        },
    };
    /** The campaign caller persists verified readback before finish. Resolution uses that reference;
     * unknown readback leaves uncertainty intact, and no path gains retry authority. */
    async function resolve(input: { context: CallContext; status: 'submitted' | 'unknown'; job: CampaignJob }): Promise<Outcome<void>> {
        if (input.status === 'unknown') return { ok: true, value: undefined };
        if (input.job.intent.kind !== 'create') return localFailure({ code: 'conflict', message: 'Creation intent required' });
        const record = await required.repo.get({ context: input.context, campaignId: input.job.intent.campaignId });
        if (!record.ok) return record;
        const observation = record.value?.observation;
        if (observation?.state !== 'paused') return localFailure({ code: 'conflict', message: 'Campaign readback evidence required' });
        const resolved = await outbox.resolve({ tenantId: jobTenant(input), id: input.job.jobId, state: 'succeeded',
            evidenceId: observation.providerReference, now: required.clock.now({}) });
        return resolved ? { ok: true, value: undefined } : localFailure({ code: 'conflict', message: 'Campaign reconciliation changed' });
    }
    return { enqueue: input => campaignBoundary({ ...required, context: input.context, execute: () => ports.enqueue(input) }),
        get: input => campaignBoundary({ ...required, context: input.context, execute: () => ports.get(input) }),
        claim: input => campaignBoundary({ ...required, context: input.context, execute: () => ports.claim(input) }),
        finish: input => campaignBoundary({ ...required, context: input.context, execute: () => ports.finish(input) }) };
}
/** Map port/driver faults to typed values and payload-free correlated diagnostics. */
async function campaignBoundary<T>(required: { context: CallContext; observer: ObserverPort; execute: () => Promise<Outcome<T>> }): Promise<Outcome<T>> {
    let result: Outcome<T>;
    try { result = await required.execute(); }
    catch (error) { result = localFailure({ code: error instanceof JobStoreError ? error.code : 'unavailable', message: 'Campaign jobs boundary unavailable' }); }
    try { required.observer.observe({ operation: 'server.campaign.jobs', outcome: result.ok ? 'ok' : result.error.code,
        correlationId: required.context.correlationId, traceId: required.context.traceId, runId: required.context.runId }); } catch { /* Diagnostics cannot change intent. */ }
    return result;
}
/** Only the explicitly named sandbox account/connection/creative is admitted. Local halt is
 * rechecked on creation and immediately before the fixture handoff; launch is always denied. */
function sandboxCampaignSafety(required: { safety: SafetyRepoPort }): CampaignSafetyPort {
    async function authorize(input: Parameters<CampaignSafetyPort['authorizeCreation']>[0]): Promise<Outcome<{ permitId: string }>> {
        if (input.draft.accountId !== 'sandbox-account' || input.draft.connectionId !== 'sandbox-campaigns') return localFailure({ code: 'forbidden', message: 'Local drafts require sandbox-account and sandbox-campaigns' });
        const current = await required.safety.snapshot({ context: input.context, accountId: input.draft.accountId });
        if (!current.ok) return current;
        if (current.value.halted) return localFailure({ code: 'forbidden', message: 'Sandbox account halted' });
        return { ok: true, value: { permitId: 'sandbox:' + input.draft.operationId } };
    }
    return { authorizeCreation: authorize,
        async dispatchCreation(input) { const permit = await authorize(input); return permit.ok ? input.execute(permit.value) : permit; },
        async authorize() { return localFailure({ code: 'forbidden', message: 'I-2: exact launch binding required' }); },
        async dispatchLaunch() { return localFailure({ code: 'forbidden', message: 'I-2: exact launch binding required' }); },
    };
}
/** Fixture readback is derived from the persisted paused draft and labelled as sandbox evidence. */
function sandboxCampaignBackend(required: { repo: CampaignRepoPort; clock: ClockPort }): CampaignCapabilityPort {
    return { async createPaused(input) { return { ok: true, value: { campaignId: input.campaignId, desiredState: 'paused', observedState: 'paused' } }; },
        async launch() { return localFailure({ code: 'forbidden', message: 'Local fixture cannot launch' }); },
        async readState(input) {
            const record = await required.repo.get({ context: input.context, campaignId: input.campaignId });
            if (!record.ok) return record;
            if (!record.value) return localFailure({ message: 'Sandbox campaign unavailable' });
            return { ok: true, value: { state: { campaignId: input.campaignId, state: 'paused', observedAt: required.clock.now({}), providerReference: 'sandbox:' + input.campaignId },
                hierarchy: [{ entityId: input.campaignId, state: 'paused' }, { entityId: input.campaignId + '/ad-set', state: 'paused' }, ...record.value.draft.creativeIds.map(id => ({ entityId: input.campaignId + '/ad/' + id, state: 'paused' as const }))], complete: true, operationId: record.value.draft.operationId } };
        } };
}
/** Real campaign service and repository, single durable jobs outbox, explicit local fixture ports.
 * Fixture creative ID is sandbox-creative and its digest is SHA-256 of ["sandbox-creative"]. */
export function bindSandboxCampaigns(required: { unit: UnitOfWork; repo: CampaignRepoPort; safety: SafetyRepoPort; clock: ClockPort; ids: IdPort; observer: ObserverPort; audit: AuditService; media?: Pick<MediaLibrary, 'readImage'> }) {
    const { campaignDeployments } = bindAgentPluginJobs(required);
    return createCampaignService({ ...required, repo: bindCampaignEditRepo(required), deployed: bindCampaignEditGuard({ ...required, campaignDeployments }), jobs: bindCampaignJobs(required), safety: sandboxCampaignSafety(required),
        capabilities: sandboxCampaignBackend(required), audit: catalogAuditPort(required), assets: { async resolve({ creativeIds }) {
            if (creativeIds.length !== 1 || creativeIds[0] !== 'sandbox-creative') return localFailure({ code: 'unavailable', message: 'Local fixture creative is sandbox-creative' });
            const digest = digestArguments({ arguments: ['sandbox-creative'] });
            return digest.ok ? { ok: true, value: { creativeDigest: digest.value } } : digest;
        } },
        async localImage(input, optional) {
            if (!required.media) return localFailure({ message: 'Workspace images are unavailable' });
            const image = await required.media.readImage({ ...input, maxBytes: chatImageMaxBytes }, optional);
            return image.ok ? { ok: true, value: { sha256: image.value.asset.blob.sha256 } } : image;
        },
    }, { observer: required.observer });
}

const deploymentName = 'om_campaign_deploy_paused';

/** Failure codes a platform read can end with when nothing is known about the answer. */
const unclearCodes: ReadonlySet<AppError['code']> = new Set(['unavailable', 'cancelled']);

/** A launch stopped before any job exists for it is reported as failed with the reason, so the draft can be
 * fixed and sent again. An unanswered platform read stays unmarked, and so reads as unknown.
 * @example if (!launch.ok) return notSent({ result: launch });
 */
function notSent({ result }: { result: Extract<Outcome<unknown>, { ok: false }> }): Outcome<never> {
    const { error } = result;
    if (result === zeroHandoffCampaignHalt || (!isUnsentRefusal({ result }) && unclearCodes.has(error.code))) return result;
    // A message already written for the person is kept as it is.
    const message = toolFailureDetailSchema.safeParse(error.message).success ? error.message
        : `${launchNotSentDetail} ${error.message}`.replace(/\s+/g, ' ').trim().slice(0, 1000);
    return unsentRefusal({ result: localFailure({ code: error.code, message }) });
}
const deploymentInput = z.strictObject({ campaignId: idSchema.describe('ID of the saved campaign to deploy paused.') });
const deploymentDraft = z.object({ input: deploymentInput, campaign: neutralCampaignLaunchSchema, revision: campaignRevisionSchema });
const deploymentReview = deploymentDraft.extend({ pluginDigests: z.array(digestSchema).min(1).max(4) });
const budgetSemantics = 'Daily budgets guide platform pacing. The nominal flight estimate uses the budget and rounded-up elapsed days for each destination.';
const childArguments = z.strictObject({ tool: idSchema, input: z.record(z.string(), boundedJsonSchema) });
const childSelection = z.object({ operationId: idSchema, connectionId: idSchema, accountId: idSchema });
const hierarchyEvidence = z.strictObject({ complete: z.literal(true), entities: z.array(z.strictObject({ operationId: idSchema, entityId: idSchema, state: z.enum(['paused', 'draft']) })).min(1).max(500), outcomes: z.array(boundedJsonSchema).max(4).optional() });
const acknowledgement = z.object({ entityIds: z.array(idSchema).min(1).max(500).refine(ids => new Set(ids).size === ids.length) });

/** Save the explicit owner's Cancel on the scoped campaign in the same transaction as
 * the answer audit. Exact cancellation happens before vendor preparation or dispatch. */
export async function recordCampaignDeploymentCancel({ session, context, answer }: { session: SqlSession; context: CallContext; answer: ApprovalAnswer }): Promise<Outcome<void>> {
    const { choice, cardId, operationId, argumentsDigest } = answer.response;
    if (choice === 'cancel') await session.query({ text: `UPDATE campaign SET record_json=json_set(record_json,'$.cancelledDeployment',$3)
        WHERE owner_id=$1 AND workspace_id=$2 AND campaign_id LIKE 'neutral-campaign-%' AND campaign_id=(
          SELECT json_extract(payload,'$.call.input.campaignId') FROM server_tool_operations
          WHERE owner_id=$1 AND workspace_id=$2 AND operation_id=$3 AND card_id=$4 AND status='pending'
            AND json_extract(payload,'$.call.name')=$5 AND json_extract(payload,'$.card.argumentsDigest')=$6
            AND COALESCE(json_extract(payload,'$.request.arguments.revision'),0)=COALESCE(json_extract(campaign.record_json,'$.revision'),0)
        )`, values: [context.scope.ownerId, context.scope.workspaceId, operationId, cardId, deploymentName, argumentsDigest] });
    return { ok: true, value: undefined };
}

/** Bind the neutral deployment to the existing catalog and ONE outbox.
 * Only closed plugin-owned sequences are accepted; fixed parent slots stay inside each plugin.
 * No implicit activation, rollback, replay, metadata resolver or worker is constructed.
 * @example services.campaignDeployment = bindPausedCampaignDeployment(ports);
 * @complexity <=4 sequential destinations and <=500 evidence entities, total review <=64KiB. */
export function bindPausedCampaignDeployment(required: {
    unit: UnitOfWork; repo: CampaignRepoPort; clock: ClockPort; ids: IdPort; observer: ObserverPort;
    inspect(input: { context: CallContext; campaign: NeutralCampaignLaunch }, optional?: CallOptions): Promise<Outcome<readonly string[]>>;
    prepare(input: { context: CallContext; campaign: NeutralCampaignLaunch; operationId: string }, optional?: CallOptions): Promise<Outcome<{ calls: readonly CampaignConstituent[]; validation: readonly CampaignValidationEvidence[]; reviews?: readonly (DestinationReview | null)[] }>>;
    definitions(input: { context: CallContext }): Promise<Outcome<readonly OmToolDefinition[]>>;
    execute(input: { context: CallContext; call: CampaignConstituent; signal?: AbortSignal;
        checkpoint(input: { step: string; phase: string; references?: unknown; record?: unknown }): Promise<Outcome<void>> }): Promise<Outcome<unknown>>;
    read(input: { context: CallContext; request: EffectRequest; jobId: string }): Promise<Outcome<unknown>>;
}): OmToolDefinition {
    const jobs = bindAgentPluginJobs(required);
    const name = deploymentName;
    /** Before review, read only OM's scoped, versioned draft. No vendor preparation runs here. */
    async function loadDraft(input: { context: CallContext; input: unknown }): Promise<Outcome<z.infer<typeof deploymentDraft>>> {
        const parsed = deploymentInput.safeParse(input.input);
        if (!parsed.success) return localFailure({ code: 'invalid_input', message: 'Invalid neutral campaign key' });
        const stored = await required.repo.getNeutral({ context: input.context, ...parsed.data });
        if (!stored.ok) return stored;
        if (!stored.value) return localFailure({ code: 'forbidden', message: 'Neutral draft unavailable in scope' });
        const complete = checkMissingItems(stored.value);
        if (!complete.ok) return complete;
        const parsedCampaign = parseBoundary({ schema: neutralCampaignLaunchSchema, input: stored.value.campaign });
        if (!parsedCampaign.ok) return parsedCampaign;
        if (parsedCampaign.value.schedule.window.end <= required.clock.now({})) return localFailure({ code: 'expired', message: 'Campaign schedule has ended' });
        return { ok: true, value: { input: parsed.data, campaign: parsedCampaign.value, revision: stored.value.revision ?? 0 } };
    }
    /** Freeze the exact neutral intent and local executable identities for the owner card. */
    async function prepareReview(input: { context: CallContext; input: unknown; signal?: AbortSignal }): Promise<Outcome<EffectRequest['arguments']>> {
        const draft = await loadDraft(input);
        if (!draft.ok) return draft;
        const pluginDigests = await required.inspect({ context: input.context, campaign: draft.value.campaign }, { signal: input.signal });
        if (!pluginDigests.ok) return pluginDigests;
        return { ok: true, value: { ...draft.value, pluginDigests: [...pluginDigests.value], budgetSemantics } };
    }
    /** Build and validate the closed provider payload from the frozen intent after approval.
     * @complexity <=4 targets, one guarded vendor dry run per supported destination. */
    async function prepareClosedPlan(input: { context: CallContext; operationId: string; draft: z.infer<typeof deploymentDraft> }, optional?: CallOptions): Promise<Outcome<EffectRequest>> {
        const { campaign } = input.draft;
        const prepared = await required.prepare({ context: input.context, campaign, operationId: input.operationId }, optional);
        if (!prepared.ok) return prepared;
        const { calls, validation, reviews = [] } = prepared.value;
        const checked = await checkCalls({ ...input, campaign, calls, reviews });
        if (!checked.ok) return checked;
        const args = { tool: name, input: input.draft.input, campaign, revision: input.draft.revision, budgetSemantics, calls, validation, destinationReviews: reviews };
        const digest = digestArguments({ arguments: args });
        if (!digest.ok) return digest;
        const effect: EffectRequest = { arguments: args, pausedCampaignCalls: calls, pluginDigest: digest.value, schemaFingerprint: digest.value,
            envelope: { operationId: input.operationId, connectionId: name, accountId: null, effects: ['write'], argumentsDigest: digest.value, moneyExposure: null, requiredLimit: null } };
        return boundedJsonSchema.safeParse(effect).success ? { ok: true, value: effect } : localFailure({ code: 'limit_exceeded', message: 'Prepared campaign exceeds operation payload bounds' });
    }
    /** Require every target to have a call and every call to name a reviewed target and current tool.
     * @complexity <=4 lookups, no external I/O beyond bounded catalog discovery. */
    async function checkCalls(input: { context: CallContext; campaign: NeutralCampaignLaunch; calls: readonly CampaignConstituent[]; reviews: readonly (DestinationReview | null)[]; operationId: string }): Promise<Outcome<void>> {
        if (input.calls.length !== input.campaign.targets.length) return localFailure({ code: 'invalid_input', message: 'Campaign requires one sequence per destination' });
        if (!closedPausedCalls(input)) return localFailure({ code: 'forbidden', message: 'Campaign children must be distinct verified non-serving writes' });
        const covered = new Set<string>();
        for (const call of input.calls) {
            const index = input.campaign.targets.findIndex(target => target.connectionId === call.envelope.connectionId && target.accountId === call.envelope.accountId && targetsPlugin({ call, pluginId: target.pluginId }));
            const target = input.campaign.targets[index];
            if (!target) return localFailure({ code: 'forbidden', message: 'Constituent outside neutral destinations' });
            const review = checkDestinationReview({ campaign: input.campaign, target, review: input.reviews[index] ?? null });
            if (!review.ok) return review;
            const definition = await currentDefinition({ context: input.context, call });
            if (!definition.ok) return definition;
            covered.add(JSON.stringify([target.pluginId, target.connectionId, target.accountId]));
        }
        return covered.size === input.campaign.targets.length ? { ok: true, value: undefined } : localFailure({ code: 'conflict', message: 'A destination has no prepared calls' });
    }
    const currentDefinition = (input: { context: CallContext; call: CampaignConstituent }) => currentCampaignDefinition({ ...input, definitions: required.definitions });
    /** Recheck the saved draft and executable identities before any provider reads. */
    async function reviewedPlan(input: Parameters<OmToolDefinition['invoke']>[0]): Promise<Outcome<EffectRequest>> {
        const request = input.reviewed;
        const review = deploymentReview.safeParse(request?.arguments);
        if (!request || !input.operationId || request.envelope.operationId !== input.operationId || !review.success)
            return localFailure({ code: 'forbidden', message: 'Exact paused deployment approval required' });
        const draft = await reviewedDraft({ context: input.context, request });
        if (!draft.ok) return draft;
        const current = await required.inspect({ context: input.context, campaign: review.data.campaign }, { signal: input.signal });
        if (!current.ok) return current;
        if (current.value.join() !== review.data.pluginDigests.join()) return changedExecutable();
        const prepared = await prepareClosedPlan({ context: input.context, operationId: input.operationId, draft: review.data }, { signal: input.signal });
        if (!prepared.ok) return prepared.error.message === 'Campaign account halted or halt pending' ? zeroHandoffCampaignHalt : prepared;
        return matchesReviewedPlugins({ review: review.data, calls: prepared.value.pausedCampaignCalls ?? [] }) ? prepared : changedExecutable();
    }
    /** Every check that runs before the job is dispatched. Nothing has been created while this runs. */
    async function checkedLaunch(input: Parameters<OmToolDefinition['invoke']>[0]) {
        const prepared = await reviewedPlan(input);
        if (!prepared.ok) return prepared;
        const validated = parseBoundary({ schema: effectRequestSchema, input: prepared.value });
        if (!validated.ok) return validated;
        const request = validated.value;
        const payload = boundedJsonSchema.safeParse(request);
        if (!payload.success) return localFailure({ code: 'limit_exceeded', message: 'Frozen campaign payload exceeds operation bounds' });
        const draft = await reviewedDraft({ context: input.context, request });
        if (!draft.ok) return draft;
        return { ok: true as const, value: { request, payload: payload.data } };
    }
    /** An operation that already has a job may have reached the platform, whatever a repeat call finds. */
    async function mayHaveDispatched({ context, operationId }: Parameters<OmToolDefinition['invoke']>[0]): Promise<boolean> {
        if (!operationId) return false;
        const job = await jobs.history({ context, operationId });
        return job.ok || job.error.code !== 'forbidden';
    }
    /** Immutable intent and enqueue are one outbox row; claimed/unknown identities never replay. */
    async function deploy(input: Parameters<OmToolDefinition['invoke']>[0]): Promise<Outcome<unknown>> {
        const launch = await checkedLaunch(input);
        if (!launch.ok) return await mayHaveDispatched(input) ? launch : notSent({ result: launch });
        const { request, payload } = launch.value;
        return jobs.dispatch({ context: input.context, pluginId: 'om-campaigns', input: { operationId: request.envelope.operationId, connectionId: name, accountId: null, arguments: { intent: 'deploy-paused', request: payload } },
            execute: async ({ jobId }) => {
                const expected: string[] = [];
                for (const [index, call] of request.pausedCampaignCalls!.entries()) {
                    const result = await dispatchChild({ context: input.context, request, call, index, jobId, signal: input.signal });
                    await checkpoint({ context: input.context, jobId, event: 'campaign_outcome', evidence: { operationId: call.envelope.operationId, result } });
                    if (!result.ok) {
                        await recordRemaining({ context: input.context, jobId, calls: request.pausedCampaignCalls!.slice(index + 1) });
                        return result;
                    }
                    const ack = acknowledgement.parse(result.value);
                    expected.push(...ack.entityIds.map(entityId => JSON.stringify([call.envelope.operationId, entityId])));
                    if (expected.length > 500) return localFailure({ code: 'limit_exceeded', message: 'Campaign hierarchy exceeds evidence bound; reconcile only' });
                }
                const read = await required.read({ context: input.context, request, jobId });
                if (!read.ok) return read;
                const evidence = hierarchyEvidence.safeParse(read.value);
                if (!evidence.success) return localFailure({ message: 'Complete non-serving hierarchy evidence required; reconcile only' });
                const observed = new Set(evidence.data.entities.map(entity => JSON.stringify([entity.operationId, entity.entityId])));
                if (observed.size !== evidence.data.entities.length || observed.size !== expected.length || !expected.every(key => observed.has(key))) return localFailure({ message: 'Hierarchy evidence differs from acknowledged references; reconcile only' });
                const outcomes = evidence.data.outcomes ?? [];
                return { ok: true, value: { status: 'submitted', operationId: request.envelope.operationId, hierarchy: evidence.data, outcomes } };
            } });
    }
    /** Record destinations deliberately skipped after the first failure; never schedule them. */
    async function recordRemaining(input: { context: CallContext; jobId: string; calls: readonly CampaignConstituent[] }): Promise<void> {
        for (const call of input.calls) await checkpoint({ ...input, event: 'campaign_outcome', evidence: { operationId: call.envelope.operationId, status: 'not_attempted' } });
    }
    /** The plugin host holds the account halt barrier through the closed non-serving call.
     * Durable dispatch and acknowledgement checkpoints survive cancellation and restart. */
    async function dispatchChild(input: { context: CallContext; request: EffectRequest; call: CampaignConstituent; index: number; jobId: string; signal?: AbortSignal }): Promise<Outcome<unknown>> {
        if (input.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Paused deployment cancelled' });
        const draft = await reviewedDraft(input);
        if (!draft.ok) return draft;
        const definition = await currentDefinition(input);
        if (!definition.ok) return definition;
        const dispatched = await dispatchVerifiedChild(input);
        if (input.index > 0 && dispatched === zeroHandoffCampaignHalt) return localFailure({ code: 'forbidden', message: 'Campaign halt prevented the next destination; reconcile earlier writes' });
        return dispatched;
    }
    async function dispatchVerifiedChild(input: { context: CallContext; call: CampaignConstituent; jobId: string; signal?: AbortSignal }): Promise<Outcome<unknown>> {
        await checkpoint({ ...input, event: 'campaign_dispatch.' + input.call.envelope.operationId, evidence: { phase: 'dispatch', operationId: input.call.envelope.operationId } });
        const result = await required.execute({ context: input.context, call: input.call, signal: input.signal,
            checkpoint: evidence => jobs.checkpoint({ context: input.context, jobId: input.jobId, event: 'campaign_step.' + input.call.envelope.operationId + '.' + evidence.step, evidence: { ...evidence, operationId: input.call.envelope.operationId } }) });
        if (!result.ok) return result;
        const bounded = boundedJsonSchema.safeParse(result.value);
        if (!bounded.success) return localFailure({ message: 'Constituent evidence exceeds bounds; reconcile only' });
        await checkpoint({ ...input, event: 'campaign_result', evidence: { operationId: input.call.envelope.operationId, result: bounded.data } });
        const rejected = z.object({ creation: z.literal('not_created'), failedStep: idSchema, entityIds: z.array(idSchema).max(500).default([]), vendorError: z.object({ message: z.string() }) }).safeParse(bounded.data);
        if (rejected.success) return localFailure({ message: 'Vendor rejected step ' + rejected.data.failedStep + (rejected.data.entityIds.length ? '; already created IDs: ' + rejected.data.entityIds.join(', ') : ' and created nothing') + ': ' + rejected.data.vendorError.message });
        if (z.object({ status: z.enum(['unknown', 'failed', 'pending']) }).safeParse(bounded.data).success) return localFailure({ message: 'Constituent outcome uncertain; stop and reconcile only' });
        await checkpoint({ ...input, event: 'campaign_ack', evidence: { operationId: input.call.envelope.operationId, result: bounded.data } });
        if (!acknowledgement.safeParse(bounded.data).success) return localFailure({ message: 'Acknowledged hierarchy references unavailable; reconcile only' });
        return result;
    }
    /** Append bounded evidence in the existing attempts journal; never overwrite prior references. */
    async function checkpoint(input: { context: CallContext; jobId: string; event: string; evidence: Record<string, unknown> }): Promise<void> {
        const saved = await appendJobEvidence({ database: required.unit, clock: required.clock, ...input });
        if (!saved.ok) throw new JobStoreError({ code: saved.error.code, message: saved.error.message });
    }
    /** Recheck the persisted neutral snapshot before enqueue and before each constituent.
     * @complexity One indexed read and bounded JSON comparisons; no metadata resolution. */
    async function reviewedDraft(input: { context: CallContext; request: EffectRequest }): Promise<Outcome<void>> {
        const key = deploymentInput.safeParse(input.request.arguments.input);
        if (!key.success) return localFailure({ code: 'invalid_input', message: 'Invalid reviewed draft key' });
        const current = await required.repo.getNeutral({ context: input.context, ...key.data });
        if (!current.ok) return current;
        const expected = digestArguments({ arguments: input.request.arguments.campaign });
        if (!current.value) return localFailure({ code: 'conflict', message: 'Prepared neutral campaign is unavailable' });
        const actual = digestArguments({ arguments: current.value.campaign });
        if (!expected.ok || !actual.ok || expected.value !== actual.value || (current.value.revision ?? 0) !== input.request.arguments.revision) return localFailure({ code: 'conflict', message: 'Prepared neutral campaign changed or is unavailable' });
        if (current.value.campaign.schedule.window.end <= required.clock.now({})) return localFailure({ code: 'expired', message: 'Campaign schedule has ended' });
        return { ok: true, value: undefined };
    }
    return { name, description: `Send a saved campaign to its ad platforms in a paused or draft state.
Use when: The user explicitly asks to send a saved campaign and its creative to the listed ad accounts. “Save it paused” means save locally, not send. This review cannot start ads or spend. Turning ads on requires separate exact approval.
Don't use when: You want to save a campaign only in the workspace — use om_campaign_save_local instead.
Arguments: Use campaignId from the saved plan. Complete its images, links and target accounts before review. A lifetime budget is Meta only, needs a flight end time, and counts in full against the spend cap because it can be spent in one day.
Returns: A deployment receipt can include operationId, hierarchy and per-account outcomes. Use operationId for reconciliation after an uncertain response.
Side effects: After exact approval it creates non-serving entities at the destinations. Activation and spend require separate approval.
Fails when: Required campaign details are missing (invalid_input), the review changed (conflict), or the campaign schedule ended (expired).`, capability: 'Send paused to ad platforms',
        search: { keywords: ['send paused campaign', 'upload ad draft to platform', 'deploy without spending'],
            queries: ['Can you send this to my ad accounts but keep it paused?', 'Upload the saved campaign to the ad platform and leave the ads off.'] },
        effects: ['write'], policy: 'write', sideEffects: 'external', exactApproval: true, revision: '5',
        review: 'Allow sends this campaign and its images to the listed ad accounts. It stays paused or in draft. No spend. Turning ads on requires separate approval.',
        prepareReview,
        inputSchema: toolInputSchema({ schema: deploymentInput }), parse: input => { const parsed = deploymentInput.safeParse(input.input); return parsed.success ? { ok: true, value: parsed.data } : localFailure({ code: 'invalid_input', message: 'Invalid neutral campaign key' }); }, async prepareEffect(input, optional) {
            const draft = await loadDraft({ context: input.context, input: input.call.input });
            return draft.ok ? prepareClosedPlan({ context: input.context, operationId: input.call.operationId, draft: draft.value }, optional) : draft;
        }, invoke: deploy };
}
function changedExecutable(): Outcome<never> {
    return localFailure({ code: 'conflict', message: 'Campaign destination executable changed. Request fresh approval.' });
}
/** Bind every closed call to its reviewed plugin and account, regardless of translation order. */
function matchesReviewedPlugins({ review, calls }: { review: z.infer<typeof deploymentReview>; calls: readonly CampaignConstituent[] }): boolean {
    return review.campaign.targets.every((target, index) => calls.some(call => call.envelope.connectionId === target.connectionId
        && call.envelope.accountId === target.accountId && call.pluginDigest === review.pluginDigests[index] && targetsPlugin({ call, pluginId: target.pluginId })));
}
function closedPausedCalls({ calls, operationId }: { calls: readonly CampaignConstituent[]; operationId: string }): boolean {
    const ids = new Set([operationId]);
    for (const call of calls) {
        const { envelope } = call;
        const digest = digestArguments({ arguments: call.arguments });
        if (ids.has(envelope.operationId) || !digest.ok || digest.value !== envelope.argumentsDigest) return false;
        if (!envelope.accountId || envelope.effects.join() !== 'write' || envelope.moneyExposure !== null || envelope.requiredLimit !== null) return false;
        ids.add(envelope.operationId);
    }
    return true;
}
/** Bind a constituent to the named plugin's existing catalog namespace; no cross-plugin authority. */
function targetsPlugin(required: { call: CampaignConstituent; pluginId: string }): boolean {
    const args = childArguments.safeParse(required.call.arguments);
    return args.success && args.data.tool.startsWith('vendor_' + required.pluginId.replaceAll('-', '_') + '_');
}

/** Resolve only current closed paused-deployment tools; reuse the dispatch definition fences. */
export function campaignEffectResolver(required: { definitions: Parameters<typeof bindPausedCampaignDeployment>[0]['definitions'] }): VerifiedEffectResolverPort['resolve'] {
    return async input => {
        const args = childArguments.safeParse(input.request.arguments);
        if (!args.success || !/^vendor_[a-z0-9_]+_campaign_deploy_paused$/.test(args.data.tool)) return localFailure({ code: 'forbidden', message: 'Only closed paused campaign deployment is allowed' });
        const definition = await currentCampaignDefinition({ ...required, context: input.context, call: input.request });
        if (!definition.ok) return definition;
        return { ok: true, value: { ...input.request.envelope, effects: [...definition.value.effects] } };
    };
}
/** Non-serving creation has no financial exposure or platform limit authority. */
export const pausedCampaignPolicy: SpendPolicyPort = { async assess({ envelope }) {
    return { ok: true, value: { allowed: envelope.effects.length === 1 && envelope.effects[0] === 'write' && envelope.moneyExposure === null && envelope.requiredLimit === null } };
} };
/** Re-resolve lifecycle/account/executable fences through the existing catalog before each effect. */
async function currentCampaignDefinition(required: { definitions: Parameters<typeof bindPausedCampaignDeployment>[0]['definitions']; context: CallContext; call: CampaignConstituent }): Promise<Outcome<OmToolDefinition>> {
    const args = childArguments.safeParse(required.call.arguments);
    if (!args.success) return localFailure({ code: 'invalid_input', message: 'Invalid constituent arguments' });
    const selection = childSelection.safeParse(args.data.input);
    if (!selection.success || selection.data.operationId !== required.call.envelope.operationId || selection.data.connectionId !== required.call.envelope.connectionId || selection.data.accountId !== required.call.envelope.accountId) return localFailure({ code: 'conflict', message: 'Constituent identity differs from its exact call' });
    const catalog = await required.definitions({ context: required.context });
    if (!catalog.ok) return catalog;
    const definition = catalog.value.find(tool => tool.name === args.data.tool);
    if (!definition || definition.unavailableReason || definition.policy !== 'write' || definition.revision !== required.call.pluginDigest) return localFailure({ code: 'conflict', message: 'Campaign executable unavailable or changed' });
    const fingerprint = digestArguments({ arguments: definition.inputSchema });
    if (!fingerprint.ok || fingerprint.value !== required.call.schemaFingerprint) return localFailure({ code: 'conflict', message: 'Campaign schema changed' });
    const valid = definition.parse({ input: args.data.input });
    return valid.ok ? { ok: true, value: definition } : valid;
}
