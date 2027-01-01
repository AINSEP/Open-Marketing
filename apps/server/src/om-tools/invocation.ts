import type { ConfirmationExchangePort } from '@open-marketing/safety';
import { boundedJsonSchema, toolResultOutputSchema, toolFailureReasons, type AppError, type CallContext, type ObserverPort, type Outcome } from '@open-marketing/contracts';
import { localFailure } from '../composition/local-auth.js';
import { activationOutcomeUnknown } from '../composition/campaign-activation-jobs.js';
import { zeroHandoffCampaignHalt } from '../composition/agent-plugin-backends.js';
import { toolPolicy, type ActivationGuard, type StoredToolOperation as Operation, type OmToolDefinition } from '../om-tool-types.js';
import { checkedDigest, financialToolInput, unknownState } from './dispatch-operation.js';
import { traceStep, type WorkTrace } from '../composition/work-trace.js';
import { observeOperationFailure } from './operation-observation.js';
import { isUnsentRefusal } from './unsent-refusal.js';
import { readRunAttachmentToolName } from './run-attachments.js';
import { fitsToolOutput } from '../om-tool-schema.js';
import { parseToolOutput } from './output-failure.js';

// Reserve 1 KiB for ToolResult/Outcome fields and MCP's escaped text wrapper (128 KiB wire cap).
const toolOutputSchema = boundedJsonSchema.refine(value => fitsToolOutput({ value }),
    'Tool output exceeds the envelope allowance');

// Only these fixed ingress refusals establish that the import reached no asset publication.
const mediaIngressRefusals = new Set([
    'forbidden:Image source blocked by outbound policy',
    'invalid_input:Image source returned HTTP 404. Request a fresh URL.',
    'invalid_input:Image source did not return a supported image',
    'limit_exceeded:Image exceeds the import size limit',
]);

export function createToolInvocation(required: {
    confirmations: ConfirmationExchangePort;
    trace?: WorkTrace;
    toolFaults?: ReadonlyMap<string, AppError['code']>;
    observer: ObserverPort;
    admitted(input: { context: CallContext; signal?: AbortSignal }): Outcome<void>;
    beginDispatch(input: { operation: Operation; signal?: AbortSignal }): Promise<boolean>;
    interrupt(input: { operation: Operation; status: 'interrupted' | 'cancelled' }): Promise<Outcome<void>>;
    operationSignal(input: { operation: Operation; signal?: AbortSignal }): AbortSignal;
    persist(input: { operation: Operation }, optional?: { retryTerminal?: boolean }): Promise<boolean>;
}) {
    const { admitted, beginDispatch, interrupt, operationSignal, persist } = required;
    const started = new WeakSet<Operation>();
    /** Whether this operation's tool was started, which records its own row. */
    const invoked = ({ operation }: { operation: Operation }) => started.has(operation);
    /** Check metadata during initial dispatch and again immediately before invocation. */
    async function checkPreflight(input: { operation: Operation; definition: OmToolDefinition; context: CallContext; signal?: AbortSignal }): Promise<boolean> {
        const { operation, definition } = input;
        if (!definition.preflight) return true;
        const args = { context: input.context, input: structuredClone(operation.call.input), signal: operationSignal(input) };
        let rejection: { thrown: unknown } | undefined;
        const checked = await traceStep({ trace: required.trace, context: input.context, label: 'tool.run.preflight',
            async run() {
                try { return await definition.preflight!(args); }
                catch (thrown) {
                    rejection = { thrown };
                    return localFailure<void>({ message: 'Tool preflight unavailable' });
                }
            } });
        if (operation.state.status !== 'pending') return false;
        if (!admitted({ context: operation.context, signal: args.signal }).ok) {
            await interrupt({ operation, status: 'interrupted' });
            return false;
        }
        if (checked.ok) return true;
        observeOperationFailure({ observer: required.observer, operation, name: 'om.tools.invoke', failure: rejection ?? checked.error });
        operation.state = { status: 'failed', operationId: operation.call.operationId, error: checked.error };
        return false;
    }
    /** Uncertain dispatch results cannot advertise automatic retry. */
    async function invoke(input: { operation: Operation; definition: OmToolDefinition; context: CallContext; signal?: AbortSignal; ownerAssistantWrite?: boolean }): Promise<void> {
        const { operation } = input;
        if (!await beginDispatch(input)) return;
        try {
            const context = { ...input.context, runId: operation.context.runId,
                correlationId: operation.context.correlationId, traceId: operation.context.traceId };
            if (input.definition.preflight && !await checkPreflight({ ...input, context })) return;
            const fault = required.toolFaults?.get(operation.call.name);
            if (fault) {
                operation.state = { status: 'failed', operationId: operation.call.operationId,
                    error: { code: fault, message: toolFailureReasons[fault], retryable: false } };
                observeOperationFailure({ observer: required.observer, operation, name: 'om.tools.invoke', failure: operation.state.error });
                return;
            }
            const run = () => invokeWithCurrentGrant({ ...input, context });
            const result = await (required.trace ? required.trace({ context, name: 'server.tool.call', run }, { label: operation.call.name }) : run());
            settleInvocation({ ...input, result, activationRefusal: !!input.definition.activationDispatch && result !== activationOutcomeUnknown });
        } catch (thrown) {
            settleInvocation({ ...input, threw: true, result: localFailure({ code: 'unavailable', message: 'Tool outcome unknown; reconcile before another attempt' }) });
            observeOperationFailure({ observer: required.observer, operation, name: 'om.tools.invoke', failure: { thrown } });
        } finally { await persist({ operation }, { retryTerminal: true }); operation.executing = false; }
    }
    function settleInvocation(input: { operation: Operation; definition: OmToolDefinition; result: Outcome<unknown>; activationRefusal?: boolean; threw?: boolean }): void {
        const { operation, result } = input;
        if (operation.state.status !== 'pending') return;
        const schema = operation.call.name === readRunAttachmentToolName ? toolResultOutputSchema : toolOutputSchema;
        const parsed = result.ok ? parseToolOutput({ schema, value: result.value }, { sized: true }) : result;
        const operationId = operation.call.operationId;
        if (parsed.ok) { operation.state = { status: 'completed', operationId, output: parsed.value }; return; }
        if (!input.threw) observeOperationFailure({ observer: required.observer, operation, name: 'om.tools.invoke', failure: parsed.error });
        const mediaImport = operation.call.name === 'om_media_import' || operation.call.name === 'media_import_from_url';
        const refused = input.definition.sideEffects === 'external-stop' || input.activationRefusal || isUnsentRefusal({ result: parsed }) || parsed === zeroHandoffCampaignHalt || (input.definition.preflight && parsed.error.code === 'forbidden')
            || (mediaImport && mediaIngressRefusals.has(parsed.error.code + ':' + parsed.error.message));
        operation.state = refused || (operation.policy === 'read' && !result.ok)
            ? { status: 'failed', operationId, error: parsed.error } : unknownState({ operation, error: parsed.error });
    }
    /** Financial classification uses the owning service's verified quote and current allowance.
     * The binding must review the same tool/input/operation; no model-supplied cost is trusted.
     * @complexity O(payload) time/space, bounded to the existing 64 KiB operation contract.
     */
    async function prepareFinancial(input: { operation: Operation; definition: OmToolDefinition; signal?: AbortSignal }): Promise<Outcome<void>> {
        const { operation } = input;
        if (operation.policy !== 'spend' && operation.policy !== 'generation') return { ok: true, value: undefined };
        if (!input.definition.safety || !input.definition.prepareEffect) {
            operation.classification = 'spend';
            return { ok: true, value: undefined };
        }
        try { return await traceStep({ trace: required.trace, context: operation.context, label: 'tool.run.quote', run: () => verifiedFinancialRequest(input) }); }
        catch { return localFailure({ code: 'protocol_mismatch', message: 'Financial binding failed before dispatch; request fresh verified authority' }); }
    }
    /** Validate the binding against frozen tool arguments, then ask the owning quote verifier. */
    async function verifiedFinancialRequest(input: { operation: Operation; definition: OmToolDefinition; signal?: AbortSignal }): Promise<Outcome<void>> {
        const { operation, definition } = input;
        if (!definition.safety || !definition.prepareEffect) return localFailure({ code: 'not_implemented', message: 'NEEDS I-2: verified safety/backend binding is not connected' });
        const prepared = await definition.prepareEffect({ context: operation.context, call: structuredClone(operation.call) }, { signal: input.signal });
        if (!prepared.ok) return prepared;
        const request = prepared.value;
        const reviewed = financialToolInput({ request, operation });
        if (request.envelope.operationId !== operation.call.operationId || checkedDigest({ value: reviewed }) !== operation.request.envelope.argumentsDigest
            || checkedDigest({ value: request.arguments }) !== request.envelope.argumentsDigest
            || toolPolicy({ effects: request.envelope.effects }) !== operation.policy)
            return localFailure({ code: 'conflict', message: 'Financial binding differs from the frozen tool call' });
        operation.request = structuredClone(request);
        operation.classification = 'spend';
        if (operation.policy === 'spend') return { ok: true, value: undefined };
        if (!request.generation) return localFailure({ code: 'forbidden', message: 'Generation requires a verified quote' });
        const assessment = await definition.safety.assessGeneration({ context: operation.context, ...request.generation });
        if (!assessment.ok) return assessment;
        if (assessment.value.kind === 'denied') return localFailure({ code: 'forbidden', message: 'Generation allowance denied this request' });
        operation.classification = assessment.value.kind === 'normal_write' ? 'generation' : 'spend';
        return { ok: true, value: undefined };
    }
    /** Recheck a reused approval after pending writes and preflight have yielded. */
    async function invokeWithCurrentGrant(input: Parameters<typeof invokeDefinition>[0]): Promise<Outcome<unknown>> {
        const { operation } = input;
        if (operation.approvalId && !operation.card) {
            const authority = await required.confirmations.verify({ context: operation.context, classification: operation.classification,
                request: { ...operation.request, approvalId: operation.approvalId, policyRevision: 0 } });
            if (!authority.ok) {
                observeOperationFailure({ observer: required.observer, operation, name: 'om.tools.invoke', failure: { code: authority.error.code } });
                operation.state = { status: 'failed', operationId: operation.call.operationId, error: authority.error };
                return authority;
            }
        }
        started.add(operation);
        return invokeDefinition(input);
    }

    /** All financial egress uses the owning safety barrier, including its fresh authority recheck.
     * Generic reads/writes invoke the existing service after the dispatcher grants authority.
     */
    async function invokeDefinition(input: { operation: Operation; definition: OmToolDefinition; context: CallContext; signal?: AbortSignal; ownerAssistantWrite?: boolean }): Promise<Outcome<unknown>> {
        const { operation, definition } = input;
        // Once dispatch starts, only pure reads may be interrupted by a lost connection.
        const signal = operationSignal({ operation, signal: operation.policy === 'read' ? input.signal : undefined });
        if (operation.policy === 'read') return cancellableRead({ ...input, signal });
        if (operation.policy !== 'spend' && operation.policy !== 'generation') return invokeOrdinary({ ...input, signal });
        if (!operation.approvalId) return localFailure({ code: 'forbidden', message: 'Spend approval is required' });
        if (!definition.safety || !definition.prepareEffect) return invokeOrdinary({ ...input, signal });
        const request = { ...operation.request, approvalId: operation.approvalId, policyRevision: 0 };
        if (request.pausedCampaignCalls && operation.call.name === 'om_campaign_deploy_paused')
            return definition.invoke({ context: input.context, input: structuredClone(operation.call.input), authorization: request, signal });
        const safety = definition.safety;
        const dispatch = ({ activationGuard }: { activationGuard?: ActivationGuard }) => safety.withDispatch({ context: input.context, request,
            dispatch: async ({ permit }) => {
                const current = admitted({ context: operation.context, signal });
                if (!current.ok) return current;
                return definition.invoke({ context: input.context, input: structuredClone(operation.call.input), authorization: request, permit, signal,
                    activationGuard: activationGuard && (mutation => activationGuard({ ...mutation, permit })) });
            } }, { signal });
        return definition.activationDispatch?.({ context: input.context, request, signal, dispatch }) ?? dispatch({});
    }
    return { checkPreflight, invoke, prepareFinancial, invoked };
}

function invokeOrdinary(input: { operation: Operation; definition: OmToolDefinition; context: CallContext; signal: AbortSignal; ownerAssistantWrite?: boolean }) {
    const { definition, operation, signal } = input;
    const { context: caller } = input;
    const context: CallContext = input.ownerAssistantWrite && definition.ownerOnly
        ? { ...caller, principal: { kind: 'owner', ownerId: caller.scope.ownerId } } : caller;
    return definition.invoke({
        context, input: structuredClone(operation.call.input), operationId: operation.call.operationId, signal,
        ownerAssistantWrite: input.ownerAssistantWrite,
        ...(operation.approvalId ? { reviewed: structuredClone(operation.request) } : {}),
        ...(input.ownerAssistantWrite && definition.prepareReview ? { prepared: structuredClone(operation.request) } : {}),
    });
}

/** Forward cancellation to the adapter and close the read receipt even if its transport stalls.
 * Late results cannot change the receipt. Writes always await their actual outcome. */
async function cancellableRead(input: Parameters<typeof invokeOrdinary>[0]): Promise<Outcome<unknown>> {
    const { signal } = input;
    const cancelled = Promise.withResolvers<Outcome<never>>();
    const abort = () => cancelled.resolve(localFailure({ code: 'cancelled', message: 'Tool read cancelled' }));
    signal.addEventListener('abort', abort, { once: true });
    try {
        if (signal.aborted) abort();
        else return await Promise.race([invokeOrdinary(input), cancelled.promise]);
        return await cancelled.promise;
    } finally { signal.removeEventListener('abort', abort); }
}
