import { createHash } from 'node:crypto';
import { z } from 'zod';
import { campaignActivationReviewSchema as reviewSchema, capabilityCatalog, idSchema, epochSchema, type CallContext, type ClockPort, type IdPort, type Outcome, type SqlSession, type UnitOfWork } from '@open-marketing/contracts';
import type { AuditService } from '@open-marketing/audit';
import { createSqlInlineClaims, createSqlOutboxStore, type JobRequest, type OutboxJob } from '@open-marketing/jobs';
import { effectRequestSchema, type AccountDispatchLockPort, type DispatchPermit, type FrozenDispatchRequest } from '@open-marketing/safety';
import type { ActivationGuard, ActivationTarget, OmToolDefinition } from '../om-tool-types.js';
import { localFailure } from './local-auth.js';

const capability = capabilityCatalog['campaign.activate-exact.v1'];
const selectionSchema = z.looseObject({ deploymentOperationId: idSchema, pluginId: idSchema, entityIds: capability.input.shape.entityIds });
const intentSchema = z.strictObject({ parentId: idSchema, selection: selectionSchema.strip(),
    request: effectRequestSchema.extend({ approvalId: idSchema, policyRevision: epochSchema }) });
export type ActivationIntent = z.infer<typeof intentSchema>;
type Readback = z.infer<typeof capability.output>['entities'];
/** The guarded read adapter verifies the saved account, hierarchy membership and parent links. */
export type ActivationReadback = (input: { context: CallContext; intent: ActivationIntent; signal?: AbortSignal }) => Promise<Outcome<Readback>>;
type Approval = { context: CallContext; intent: ActivationIntent; signal?: AbortSignal };
type Dispatch = NonNullable<OmToolDefinition['activationDispatch']>;
type Egress = ActivationTarget & { permit: DispatchPermit };
/** A serving host supplies its guarded binding and current approval, policy and evidence checks. */
type EligibleHost = { mode: 'desktop' | 'self_hosted'; locks: Pick<AccountDispatchLockPort, 'hasPendingHalt'>;
    verifyEgress(input: Approval & { mutation: Egress }): Promise<Outcome<void>> };
type Attempt = Approval & { host: EligibleHost; dispatch: Parameters<Dispatch>[0]['dispatch'] };
const handler = 'campaign.activate.inline';
export const activationOutcomeUnknown = localFailure<never>({ message: 'Activation outcome unknown; reconcile the activation operation ID' });

export function pluginOperationKey(input: { operationId: string }): string {
    return 'agent-plugin:' + createHash('sha256').update(JSON.stringify(input.operationId)).digest('hex');
}

function selectionForDispatch({ request }: { request: FrozenDispatchRequest }): unknown {
    const activation = reviewSchema.safeParse(request.arguments.activation);
    return activation.success ? { ...activation.data, entityIds: activation.data.entities.map(entity => entity.entityId) } : null;
}

function observe(input: { intent: ActivationIntent; entities: unknown }) {
    const parsed = capability.output.shape.entities.safeParse(input.entities);
    if (!parsed.success) return 'unknown';
    const observed = new Map(parsed.data.map(entity => [entity.entityId, entity.configured]));
    const ids = input.intent.selection.entityIds;
    if (observed.size !== ids.length || parsed.data.length !== ids.length) return 'unknown';
    if (ids.every(id => observed.get(id) === 'active')) return 'active';
    return ids.every(id => observed.get(id) === 'paused') ? 'unchanged' : 'unknown';
}

/** Composition stays inert until an eligible host supplies the exact activation binding. */
export function bindCampaignActivationJobs(required: { unit: UnitOfWork; clock: ClockPort; ids: IdPort; audit: Pick<AuditService, 'record'>;
    parent(input: { context: CallContext; operationId: string }): Promise<Outcome<{ jobId: string }>>;
    validateParent(input: { session: SqlSession; context: CallContext; job: JobRequest; intent: ActivationIntent }): Promise<boolean> }) {
    const database = required.unit;
    const claims = createSqlInlineClaims({ ...required, database });
    const outbox = createSqlOutboxStore({ database });
    const now = () => required.clock.now({});
    function audit(input: Approval & { event: string; kind: 'intent' | 'dispatch' | 'outcome' }) {
        const { envelope, approvalId } = input.intent.request;
        return required.audit.record({ context: input.context, entry: { kind: input.kind, operationId: envelope.operationId,
            argumentsDigest: envelope.argumentsDigest, references: [approvalId, input.intent.parentId, input.event] } });
    }

    async function run(input: Attempt): Promise<Outcome<unknown>> {
        const { context, intent } = input;
        const { operationId, argumentsDigest } = intent.request.envelope;
        const claimed = await claims.claim({ context, parentId: intent.parentId, leaseMs: 300000,
            job: { handler, operationId, argumentsDigest, idempotencyKey: pluginOperationKey({ operationId }), payload: intent },
            validateParent: parent => required.validateParent({ ...parent, context, intent }) });
        if (!claimed.ok) return claimed.error.code === 'unavailable' ? activationOutcomeUnknown : claimed;
        if (claimed.value.kind === 'conflict') return localFailure({ code: 'conflict', message: 'Activation operation already binds different intent' });
        if (claimed.value.kind === 'inserted') return runLeased({ ...input, job: claimed.value.job });
        return claimed.value.job.state === 'succeeded' ? { ok: true, value: { operationId, status: 'active' } } : activationOutcomeUnknown;
    }

    async function runLeased(input: Attempt & { job: OutboxJob }): Promise<Outcome<unknown>> {
        const { intent, job } = input;
        const { operationId } = intent.request.envelope;
        try {
            const fence = { id: job.id, tenantId: job.tenantId, token: job.leaseToken!, now: now() };
            const recorded = await audit({ ...input, event: 'activation_claim', kind: 'intent' });
            if (!recorded.ok || !await outbox.beginDispatch({ ...fence, now: now() })) return activationOutcomeUnknown;
            const egress = guard({ ...input, childId: job.id, token: fence.token });
            const result = await input.dispatch({ activationGuard: egress.check }).finally(egress.close);
            const parsed = capability.output.safeParse(result.ok ? result.value : null);
            const active = egress.complete() && parsed.success && parsed.data.status === 'active' && observe({ intent, entities: parsed.data.entities }) === 'active';
            return finishActivation({ ...input, result, observed: active && parsed.data ? parsed.data : undefined, fence, attempted: egress.attempted() });
        } catch { /* A rejected activation may already have reached the platform. */ return activationOutcomeUnknown; }
    }

    async function finishActivation(input: Attempt & { result: Outcome<unknown>; observed?: z.infer<typeof capability.output>;
        attempted: boolean; fence: { id: string; tenantId: string; token: string } }): Promise<Outcome<unknown>> {
        const { observed, attempted, result, fence } = input;
        const state = observed ? 'succeeded' : attempted ? 'reconcile' : 'denied';
        const outcome = await audit({ ...input, kind: 'outcome', event: 'activation_' + state });
        if (!outcome.ok || !await outbox.complete({ ...fence, now: now() }, { state })) return activationOutcomeUnknown;
        if (observed) return { ok: true, value: { operationId: input.intent.request.envelope.operationId, ...observed } };
        if (attempted) return activationOutcomeUnknown;
        return result.ok ? localFailure({ code: 'forbidden', message: 'Activation refused before handoff' }) : result;
    }

    /** The caller holds Safety's account barrier through each guarded fetch and acknowledgement. */
    function guard(input: Approval & { host: EligibleHost; childId: string; token: string }) {
        const { context, intent, host, signal } = input;
        const { accountId, operationId, argumentsDigest } = intent.request.envelope;
        const fence = { context, parentId: intent.parentId, childId: input.childId, token: input.token };
        const sent = new Set<string>();
        let busy = false, stopped = false, closed = false, attempted = false;
        const live = ({ permit }: Pick<Egress, 'permit'>) => accountId !== null && !signal?.aborted
            && !host.locks.hasPendingHalt({ context, accountId }) && now() < permit.expiresAt;
        async function admit(mutation: Egress): Promise<boolean> {
            if (mutation.operationId !== operationId || mutation.action !== 'activate' || intent.selection.entityIds[sent.size] !== mutation.entityId
                || mutation.permit.operationId !== operationId || mutation.permit.argumentsDigest !== argumentsDigest
                || mutation.permit.approvalId !== intent.request.approvalId || !live(mutation)) return false;
            if (!(await host.verifyEgress({ ...input, mutation })).ok) return false;
            if (sent.size === 0) {
                if (!live(mutation)) return false;
                attempted = true;
                if (!(await claims.handoff({ ...fence, first: true })).ok) return false;
                if (!(await audit({ ...input, event: 'activation_handoff', kind: 'dispatch' })).ok) return false;
            }
            return (await claims.handoff({ ...fence, first: false })).ok;
        }
        const check: ActivationGuard = async ({ send, ...mutation }) => {
            const denied = () => { stopped = true; return localFailure<never>({ code: 'forbidden', message: 'Activation egress fence denied' }); };
            if (closed || stopped || busy || sent.has(mutation.entityId)) return denied();
            busy = true;
            try {
                if (!await admit(mutation) || closed || stopped || !live(mutation)) return denied();
                const result = await send();
                if (!result.ok) { stopped = true; return result; }
                sent.add(mutation.entityId);
                return result;
            } catch { return denied(); }
            finally { busy = false; }
        };
        return { check, close: () => { closed = true; }, attempted: () => attempted, complete: () => !stopped && sent.size === intent.selection.entityIds.length };
    }

    return {
        dispatch(host: EligibleHost | { mode: 'read_only' | 'sandbox' | 'paused_campaigns' }): Dispatch {
            return async input => {
                if (!('verifyEgress' in host) || (host.mode !== 'desktop' && host.mode !== 'self_hosted'))
                    return localFailure({ code: 'forbidden', message: 'Host is closed to campaign activation' });
                const selection = selectionSchema.strip().safeParse(selectionForDispatch({ request: input.request }));
                if (!selection.success) return localFailure({ code: 'invalid_input', message: 'Invalid activation selection' });
                const parent = await required.parent({ context: input.context, operationId: selection.data.deploymentOperationId });
                if (!parent.ok) return parent;
                const intent = intentSchema.parse({ parentId: parent.value.jobId, selection: selection.data, request: input.request });
                return run({ ...input, intent, host });
            };
        },
        async reconcile(input: { context: CallContext; operationId: string; signal?: AbortSignal }, optional?: { read: ActivationReadback }): Promise<Outcome<unknown> | null> {
            const saved = await claims.read({ context: input.context, handler, key: pluginOperationKey(input) });
            if (!saved.ok) return saved;
            if (!saved.value) return null;
            const intent = intentSchema.parse(saved.value.request.payload);
            const result = await optional?.read({ ...input, intent }).catch(() => /* Missing readback leaves the claim unknown for reconciliation. */ undefined);
            const observation = result?.ok ? observe({ intent, entities: result.value }) : 'unknown';
            const recorded = await audit({ ...input, intent, event: 'activation_reconciliation', kind: 'outcome' });
            if (!recorded.ok) return recorded;
            const status = await claims.observe({ ...input, parentId: intent.parentId, childId: saved.value.jobId, observation });
            return status.ok ? { ok: true, value: { operationId: input.operationId, status: status.value, retryable: false } } : status;
        },
    };
}
