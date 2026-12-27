import { organicReviewOperationPrefix } from '../composition/organic-schedule-types.js';
import type { ApproverRef, ApprovalResponse, CallContext, ClockPort, Outcome, ToolOperation } from '@open-marketing/contracts';
import { mayAnswer, type ConfirmationExchangePort } from '@open-marketing/safety';
import { localFailure } from '../composition/local-auth.js';
import { toolNeedsExactApproval, type StoredToolOperation as Operation, type OmToolDefinition } from '../om-tool-types.js';
import type { WorkTrace } from '../composition/work-trace.js';
import { runDeadlineMs } from '../run-limits.js';
import { fingerprint, unknownState } from './dispatch-operation.js';

export function createToolApproval(required: {
    clock: ClockPort;
    testSelfApproval?: boolean;
    isScheduledRun?(input: { runId?: string }): boolean;
    trace?: WorkTrace;
    confirmations: ConfirmationExchangePort;
    operations: Pick<ReadonlyMap<string, Operation>, 'values'>;
    admitted(input: { context: CallContext; signal?: AbortSignal }): Outcome<void>;
    catalog(input: { context: CallContext; name?: string }): Promise<Outcome<readonly OmToolDefinition[]>>;
    interrupt(input: { operation: Operation; status: 'interrupted' | 'cancelled' }): Promise<Outcome<void>>;
    invoke(input: { operation: Operation; definition: OmToolDefinition; context: CallContext; signal?: AbortSignal }): Promise<void>;
    launch(input: { work(): Promise<void> }): void;
    owned(input: { context: CallContext; operationId: string }): Promise<Outcome<Operation>>;
    persist(input: { operation: Operation }): Promise<boolean>;
    state(input: { operation: Operation }): Promise<ToolOperation>;
}) {
    const { admitted, catalog, interrupt, invoke, operations, owned, persist, state } = required;
    /** Reuse only bounded, unexpired confirmed write grants from this instance. Spend/destruction
     * always receive a fresh card. The exchange verifies configuration, scope and run identity.
     * @complexity O(n) checks, n <=256 retained operations; no separate grant registry.
     */
    async function useRetainedGrant(input: { operation: Operation }): Promise<boolean> {
        const operation = input.operation;
        if (!operation.request.operationScope || operation.classification === 'spend' || operation.classification === 'destructive') return false;
        for (const prior of operations.values()) {
            if (!retainedGrantMatches({ operation, prior })) continue;
            const verified = await required.confirmations.verify({ context: operation.context,
                request: { ...operation.request, approvalId: prior.approvalId!, policyRevision: 0 }, classification: operation.classification });
            if (!verified.ok) continue;
            operation.approvalId = prior.approvalId;
            operation.expiresAt = Math.min(operation.expiresAt, prior.expiresAt);
            return true;
        }
        return false;
    }

    async function present(input: { operation: Operation; definition: OmToolDefinition }): Promise<void> {
        const { operation } = input;
        if (!await persist({ operation }) || operation.state.status !== 'pending') return;
        const financial = operation.policy === 'generation' || operation.policy === 'spend';
        const card = financial && input.definition.safety && input.definition.prepareEffect
            ? await input.definition.safety.prepareApproval({ context: operation.context, request: operation.request })
            : await required.confirmations.present({ context: operation.context, request: operation.request, policyRevision: 0, classification: operation.classification,
                irreversible: operation.policy === 'destructive' || toolNeedsExactApproval(input.definition),
                // Nobody is watching a scheduled run or a due post, so its card stays open as long as the operation can.
                ...(required.isScheduledRun?.({ runId: operation.context.runId }) || operation.call.operationId.startsWith(organicReviewOperationPrefix)
                    ? { ttlMs: runDeadlineMs } : {}) });
        if (!card.ok) { await presentationFailed({ ...input, error: card.error }); return; }
        if (operation.state.status !== 'pending') { await required.confirmations.revoke({ context: operation.context, cardId: card.value.cardId }); return; }
        operation.classification = card.value.classification;
        operation.card = card.value;
        operation.expiresAt = Math.min(operation.expiresAt, card.value.expiresAt);
        operation.state = { status: 'pending', operationId: operation.call.operationId, cardId: card.value.cardId };
        if (await persist({ operation })) await selfApprove(input);
    }
    async function selfApprove({ operation }: { operation: Operation }) {
        const { context, card } = operation;
        const principal = context.principal;
        if (!required.testSelfApproval || principal.kind !== 'agent' || !card || !admitted({ context }).ok) return;
        await confirmAndInvoke({ operation, context, approver: { kind: 'test_agent', runId: principal.runId, agentInstanceId: principal.agentInstanceId },
            response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: 'allow' } });
    }
    async function presentationFailed({ operation, definition, error }: { operation: Operation; definition: OmToolDefinition; error: import('@open-marketing/contracts').AppError }) {
        if (operation.state.status !== 'pending') return;
        operation.state = definition.activationDispatch ? { status: 'failed', operationId: operation.call.operationId, error } : unknownState({ operation, error });
        await persist({ operation });
    }
    async function answer(input: { context: CallContext; response: ApprovalResponse; approver: ApproverRef }): Promise<Outcome<void>> {
        const owner = admitted(input);
        if (!owner.ok) return owner;
        if (input.context.principal.kind !== 'owner' || input.approver.kind === 'test_agent') return localFailure({ code: 'forbidden', message: 'Only the authenticated owner can answer a card' });
        const eligible = mayAnswer({ card: { scope: input.context.scope }, approver: { context: input.context, reference: input.approver } });
        if (!eligible.ok) return eligible;
        const found = await owned({ ...input, operationId: input.response.operationId });
        if (!found.ok) return found;
        const operation = found.value;
        const { status } = await state({ operation });
        const { card } = operation;
        const { response } = input;
        // Cleanup revokes the exchange card. The scoped operation retains the exact review.
        if (status === 'interrupted' && operation.expiresAt <= required.clock.now({})
            && card?.cardId === response.cardId && card.operationId === response.operationId
            && card.argumentsDigest === response.argumentsDigest && card.allowedChoices.includes(response.choice))
            return localFailure({ code: 'expired', message: 'Confirmation expired' });
        if (status !== 'pending' || operation.executing) return localFailure({ code: 'conflict', message: 'Card operation is no longer pending' });
        if (card?.cardId !== response.cardId) return localFailure({ code: 'forbidden', message: 'Card is not linked to this operation' });
        return confirmAndInvoke({ ...input, operation });
    }
    async function confirmAndInvoke(input: { context: CallContext; response: ApprovalResponse; approver: ApproverRef; operation: Operation }): Promise<Outcome<void>> {
        const { operation } = input;
        const latest = await catalog({ context: operation.context, name: operation.call.name });
        if (!latest.ok) return latest;
        const definition = latest.value.find(tool => tool.name === operation.call.name);
        if (!definition || fingerprint({ definition }) !== operation.revision) {
            await interrupt({ operation, status: 'interrupted' });
            return localFailure({ code: 'conflict', message: 'Tool changed or was removed. Request fresh approval.' });
        }
        const confirmed = await confirm(input);
        if (!confirmed.ok) return confirmed;
        if (input.response.choice === 'cancel') return interrupt({ operation, status: 'cancelled' });
        const verified = await required.confirmations.verify({ context: operation.context,
            request: { ...operation.request, approvalId: input.response.cardId, policyRevision: 0 },
            classification: operation.classification });
        if (!verified.ok) return verified;
        operation.approvalId = input.response.cardId;
        operation.grantChoice = input.response.choice;
        const dispatch = { operation, definition, context: input.context };
        if (definition.prepareReview) required.launch({ work: () => invoke(dispatch) });
        else await invoke(dispatch);
        return { ok: true, value: undefined };
    }
    function confirm(input: { context: CallContext; response: ApprovalResponse; approver: ApproverRef; operation: Operation }) {
        const run = () => required.confirmations.confirm({ context: input.context, response: input.response, approver: input.approver });
        return required.trace ? required.trace({ name: 'server.tool.approval', context: input.operation.context, run }) : run();
    }
    return { useRetainedGrant, present, answer };
}

/** Scope/implementation/expiry are reverified by the exchange before any grant is reused. */
function retainedGrantMatches(required: { operation: Operation; prior: Operation }): boolean {
    const { operation, prior } = required;
    if (prior.state.status !== 'completed' || !prior.approvalId || prior.revision !== operation.revision) return false;
    if (prior.classification !== operation.classification) return false;
    return prior.grantChoice === 'always_allow' || (prior.grantChoice === 'allow_chat' && !!operation.context.runId && prior.context.runId === operation.context.runId);
}
