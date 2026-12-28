import { campaignActivationName, campaignActivationReviewSchema, addonToolEffectsSchema, type AppError, type CallContext, type ClockPort, type Outcome, type ToolCall, type ToolOperation, type ToolResult } from '@open-marketing/contracts';
import type { DelegatedOperationReceipt } from '@jini-ai/protocol';
import { checkBrowserStopReplay } from '../browser-tools.js';
import { digestArguments, type EffectRequest } from '@open-marketing/safety';
import { localFailure } from '../composition/local-auth.js';
import { toolNeedsExactApproval, type StoredToolOperation as Operation, type OmToolDefinition, type OmToolPolicy } from '../om-tool-types.js';
import { runDeadlineMs } from '../run-limits.js';
import { descriptor } from './discovery.js';

/** Frozen declaration fingerprint binds the reviewed schema/effects and implementation revision. */
export function fingerprint(required: { definition: OmToolDefinition }): string {
    const { revision, policy, ownerOnly, authenticatedOwnerOnly, exactApproval, requiresExactApproval, delegatedOwnerApproval, ownerAssistantWrite, review } = required.definition;
    return checkedDigest({ value: { ...descriptor(required), revision, policy, ownerOnly: ownerOnly ?? false,
        ...(authenticatedOwnerOnly ? { authenticatedOwnerOnly: true } : {}), ...((exactApproval || requiresExactApproval) ? { exactApproval: true } : {}), ...(delegatedOwnerApproval ? { delegatedOwnerApproval: true } : {}), ...(ownerAssistantWrite ? { ownerAssistantWrite: true } : {}), ...(review ? { review } : {}) } });
}
export function checkedDigest(required: { value: unknown }): string {
    const result = digestArguments({ arguments: required.value });
    if (!result.ok) throw new Error('Tool digest unavailable');
    return result.value;
}
export function operationKey(required: { context: CallContext; operationId: string }): string {
    return JSON.stringify([required.context.scope.ownerId, required.context.scope.workspaceId, required.operationId]);
}
export function sameRun(required: { context: CallContext; operation: Operation }): boolean {
    return required.context.principal.kind === 'owner' || required.context.runId === required.operation.context.runId;
}

/** Jini pending means dispatch has not started. Uncertain effects never become a denial receipt. */
export function delegatedReceipt({ call, result, operation }: { call: ToolCall; result: Outcome<ToolResult>; operation?: Operation }): DelegatedOperationReceipt | undefined {
    const { operationId } = call;
    if (!result.ok) return operation?.state.status === 'cancelled' ? { status: 'denied', operationId } : undefined;
    if (result.value.status === 'completed') return { status: 'completed', operationId };
    if (operation?.state.status === 'pending' && !operation.executing && !operation.approvalId)
        return { status: 'pending', operationId, started: false };
    return undefined;
}
/** A neutral deployment adds its frozen review to the original tool/input; all other financial
 * bindings must still equal the original arguments exactly. @complexity O(1), pure projection. */
export function financialToolInput(required: { request: EffectRequest; operation: Operation }): Readonly<Record<string, unknown>> {
    if (required.operation.call.name === campaignActivationName
        && campaignActivationReviewSchema.safeParse(required.request.arguments.activation).success)
        return { tool: required.request.arguments.tool, input: required.request.arguments.input };
    if (!required.request.pausedCampaignCalls || required.operation.call.name !== 'om_campaign_deploy_paused') return required.request.arguments;
    return { tool: required.request.arguments.tool, input: required.request.arguments.input };
}
/** Pure unknown result for the existing operation; uncertainty never advertises automatic retry. */
export function unknownState(required: { operation: Operation; error: Pick<AppError, 'code' | 'message'> }): Extract<ToolOperation, { status: 'unknown' }> {
    return { status: 'unknown', operationId: required.operation.call.operationId,
        error: { code: required.error.code, message: required.error.message, retryable: false } };
}

export function freezeOperation(required: { context: CallContext; call: ToolCall; definition: OmToolDefinition; policy: OmToolPolicy; digest: string; clock: ClockPort; ownerCard?: boolean }): Operation {
    const argumentsValue = { tool: required.call.name, input: structuredClone(required.call.input),
        ...(required.definition.review ? { review: required.definition.review } : {}) };
    const argumentsDigest = checkedDigest({ value: argumentsValue });
    return { context: structuredClone(required.context), call: structuredClone(required.call), digest: required.digest,
        revision: fingerprint({ definition: required.definition }), policy: required.policy, classification: required.policy === 'destructive' ? 'destructive' : 'write',
        // Tool work and held-open cards may run as long as the run; an approval card shortens this to its own expiry.
        expiresAt: required.clock.now({}) + runDeadlineMs,
        state: { status: 'pending', operationId: required.call.operationId }, executing: false,
        request: { arguments: argumentsValue, pluginDigest: checkedDigest({ value: required.definition.revision }),
            // Grant reuse remains bounded by the exact card expiry.
            ...(required.ownerCard || requiresExactReview(required) ? {} : { operationScope: required.definition.name }), schemaFingerprint: checkedDigest({ value: required.definition.inputSchema }),
            envelope: { operationId: required.call.operationId, connectionId: required.definition.name, accountId: null,
                effects: addonToolEffectsSchema.parse(required.definition.effects), argumentsDigest, moneyExposure: null, requiredLimit: null } } };
}
function requiresExactReview({ definition, call }: { definition: OmToolDefinition; call: ToolCall }): boolean {
    return Boolean(definition.ownerOnly || definition.exactApproval || toolNeedsExactApproval(definition)
        || definition.requiresExactApproval?.({ input: call.input }));
}
export async function replay(required: { prior: Operation; definition: OmToolDefinition; context: CallContext; digest: string; signal?: AbortSignal }): Promise<Outcome<ToolResult>> {
    if (!sameRun({ context: required.context, operation: required.prior }) || required.prior.digest !== required.digest)
        return localFailure({ code: 'conflict', message: 'Operation identity has different arguments or run scope' });
    const result = resultOf({ operation: required.prior });
    if (!result.ok || result.value.status !== 'completed' || required.definition.name !== 'om_browser_stop') return result;
    const current = await checkBrowserStopReplay(required);
    return current.ok ? result : current;
}
export function resultOf(required: { operation: Operation }): Outcome<ToolResult> {
    switch (required.operation.state.status) {
        case 'completed': return { ok: true, value: { status: 'completed', output: structuredClone(required.operation.state.output) } };
        case 'pending': return { ok: true, value: structuredClone(required.operation.state) };
        case 'failed': case 'unknown': return { ok: false, error: required.operation.state.error };
        case 'cancelled': return localFailure({ code: 'cancelled', message: 'Tool operation cancelled' });
        case 'interrupted': return localFailure({ code: 'expired', message: 'Tool operation interrupted; request fresh authority' });
    }
}
