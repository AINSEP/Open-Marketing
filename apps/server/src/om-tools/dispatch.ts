import { organicReviewOperationPrefix } from '../composition/organic-schedule-types.js';
import { bindConnectorGrants } from './connector-grants.js';
import { failureCauseClass } from '../failure-detail.js';
import { campaignActivationName, approvalResponseSchema, approverRefSchema, callContextSchema, parseBoundary, toolCallSchema,
    type AppError, type CallContext, type ClockPort, type Outcome, type ToolCall, type ToolResult, type ObserverPort, type WatchMessage } from '@open-marketing/contracts';
import { z } from 'zod';
import { browserControlPolicy } from '../browser-tools.js';
import { checkPostGuardReceipt } from '../post-guard-tool.js';
import { currentConfirmationCard, digestArguments, type ConfirmationExchangePort } from '@open-marketing/safety';
import { addonBoundary } from '@open-marketing/plugins';
import { createOmCommandBinding } from '../composition/om-command-surface.js';
import { localFailure } from '../composition/local-auth.js';
import { toolNeedsExactApproval, toolPolicy, toolSideEffects, type StoredToolOperation as Operation, type OmTools, type OmToolDefinition, type OmToolPolicy } from '../om-tool-types.js';
import type { ToolOperationStore } from '../tool-operations.js';
import { catalogSnapshot, descriptor, listOmTools } from './discovery.js';
import { delegatedReceipt, operationKey, sameRun, unknownState, freezeOperation, replay, resultOf } from './dispatch-operation.js';
import { prepareExactReview } from './prepare-review.js';
import { createToolInvocation } from './invocation.js';
import { createToolApproval } from './approval.js';
import { traceStep, type WorkTrace } from '../composition/work-trace.js';
import { createOperationLifecycle } from './operation-lifecycle.js';
import { observeOperationFailure } from './operation-observation.js';
import { createRefusedToolRecord, createUnknownToolRecord } from './tool-refusals.js';
import { isOwnerClick } from '../om-tool-types.js';
import type { OwnerToolIntent } from './owner-turn.js';

type Prepared = { operation: Operation; definition: OmToolDefinition; context: CallContext; signal?: AbortSignal; ownerCard?: boolean; ownerAssistantWrite?: boolean; ownerApprovedRevision?: string };

type CatalogRequest = { context: CallContext; name?: string; names?: readonly string[]; signal?: AbortSignal };
type Dependencies = { definitions(required: CatalogRequest): Promise<Outcome<readonly OmToolDefinition[]>>;
    confirmations: ConfirmationExchangePort; clock: ClockPort; observer: ObserverPort; trace?: WorkTrace;
    /** Omitted only by existing ephemeral callers; boot always injects durable storage. */
    store?: ToolOperationStore;
    testSelfApproval?: boolean;
    ownerToolIntent?: OwnerToolIntent;
    isScheduledRun?(input: { runId?: string }): boolean;
    toolFaults?: ReadonlyMap<string, AppError['code']>;
    watch?(input: { context: CallContext; signal?: AbortSignal; message: WatchMessage }): Promise<Outcome<unknown>>;
    authorize(required: { context: CallContext }): Outcome<void> };
const answerInputSchema = z.strictObject({ context: callContextSchema, response: approvalResponseSchema, approver: approverRefSchema });

/** Process-owned bounded operation records. Existing durable run events retain card/result evidence.
 * Boot restores snapshots without effects; pending cards use fresh owner authority.
 * @example const tools = createOmTools({ definitions, confirmations, clock, observer, authorize });
 * @complexity <=256 full bodies and <=2 MiB resident JSON; durable replay outcomes load by key.
 */
export function createOmTools(required: Dependencies): OmTools {
    const { operations, operationSignal, persist, retain, lookup, restore, owned, interrupt, state,
        releaseRevokedRuns, beginDispatch, admit, cancel, dispose } = createOperationLifecycle({
        store: required.store, confirmations: required.confirmations, clock: required.clock, observer: required.observer,
        authorize: input => required.authorize(input), admitted,
    });
    const { checkPreflight, invoke, invoked, prepareFinancial } = createToolInvocation({
        confirmations: required.confirmations, admitted, beginDispatch, interrupt, operationSignal, persist, observer: required.observer, trace: required.trace, toolFaults: required.toolFaults,
    });
    const { useRetainedGrant, present, answer } = createToolApproval({ clock: required.clock,
        confirmations: required.confirmations, testSelfApproval: required.testSelfApproval, isScheduledRun: required.isScheduledRun, trace: required.trace, admitted, catalog, interrupt, invoke, operations, owned, persist, state,
        launch: ({ work }) => {
            const pending = work();
            active.add(pending);
            void pending.then(() => active.delete(pending), () => active.delete(pending));
        },
    });
    const unknownTool = createUnknownToolRecord({ clock: required.clock, trace: required.trace });
    const refusedTool = createRefusedToolRecord({ trace: required.trace });
    let disposed = false;
    const active = new Set<Promise<unknown>>();
    const boundary = <T>(input: { context: CallContext; operation: string; run(): Promise<Outcome<T>> }) => {
        const pending = addonBoundary({ ...input, dependencies: required });
        active.add(pending);
        void pending.then(() => active.delete(pending), () => active.delete(pending));
        return pending;
    };

    function admitted(input: { context: CallContext; signal?: AbortSignal }): Outcome<void> {
        if (disposed || input.signal?.aborted) return localFailure({ code: 'cancelled', message: 'Tool request cancelled' });
        const parsed = callContextSchema.safeParse(input.context);
        return parsed.success ? required.authorize(input) : localFailure({ code: 'invalid_input', message: 'Invalid tool context' });
    }
    async function catalog(input: CatalogRequest): Promise<Outcome<readonly OmToolDefinition[]>> {
        const authority = admitted(input);
        if (!authority.ok) return authority;
        const result = await required.definitions(input);
        if (!result.ok) return result;
        if (result.value.length > 1100 || new Set(result.value.map(tool => tool.name)).size !== result.value.length)
            return localFailure({ code: 'conflict', message: 'Tool catalog is too large or contains duplicate names' });
        return result;
    }

    /** Publish the receipt from the admitted operation snapshot before returning its existing outcome. */
    async function executeWithReceipt(input: Parameters<OmTools['dispatch']>[0]): Promise<Outcome<ToolResult>> {
        const result = await execute(input);
        if (!input.onReceipt || input.signal?.aborted) return result;
        const stored = operations.get(operationKey({ ...input, operationId: input.call.operationId }));
        const operation = stored && sameRun({ ...input, operation: stored }) ? stored : undefined;
        const receipt = delegatedReceipt({ ...input, result, operation });
        if (receipt) input.onReceipt(receipt);
        return result;
    }
    /** A request from a model that fails before its tool starts has no other row. */
    async function modelDispatch(input: Parameters<OmTools['dispatch']>[0]): Promise<Outcome<ToolResult>> {
        const result = await boundary({ ...input, operation: 'om.tools.dispatch', run: () => executeWithReceipt(input) });
        if (result.ok) return result;
        const operation = operations.get(operationKey({ ...input, operationId: input.call.operationId }));
        if (!operation || !invoked({ operation })) refusedTool({ context: input.context, name: input.call.name, code: result.error.code });
        return result;
    }
    async function execute(input: Parameters<OmTools['dispatch']>[0]): Promise<Outcome<ToolResult>> {
        const parsed = parseBoundary({ schema: toolCallSchema, input: input.call });
        if (!parsed.ok) return parsed;
        const found = await catalog({ ...input, name: parsed.value.name });
        if (!found.ok) return found;
        const authority = admitted(input);
        if (!authority.ok) return authority;
        const selected = executionDefinition({ ...input, name: parsed.value.name, definitions: found.value });
        if (!selected.ok) {
            if (selected.error.code === 'not_implemented') unknownTool({ context: input.context, name: parsed.value.name });
            return selected;
        }
        const definition = selected.value;
        if (!ownerIntentAdmitted({ ...input, call: parsed.value, definition, ownerToolIntent: required.ownerToolIntent }))
            return localFailure({ code: 'forbidden', message: 'This action requires the exact command in the authenticated owner’s current chat message.' });
        await releaseRevokedRuns();
        const digest = reviewedCallDigest({ ...input, call: parsed.value, operations: operations.values(), now: required.clock.now({}) });
        if (!digest.ok) return digest;
        const prior = await lookup({ ...input, operationId: parsed.value.operationId });
        if (!prior.ok) return prior;
        if (prior.value) return replay({ ...input, prior: prior.value, definition, digest: digest.value });
        return reserveAndDispatch({ ...input, call: parsed.value, definition, digest: digest.value });
    }
    /** Reserve identity before asynchronous verification. Duplicate dispatch observes pending and
     * cancellation cannot resurrect it while a financial binding is being checked.
     */
    async function reserveAndDispatch(input: { context: CallContext; call: ToolCall; definition: OmToolDefinition; digest: string; signal?: AbortSignal }): Promise<Outcome<ToolResult>> {
        const { definition } = input;
        const policy = reviewedDispatchPolicy(input);
        if (!policy.ok) {
            observeOperationFailure({ observer: required.observer, operation: input, name: 'om.tools.refused', failure: policy.error });
            return policy;
        }
        const ownerAssistant = isOwnerAssistant(input);
        const ownerAssistantWrite = await allowsOwnerAssistantWrite({ ...input, policy: policy.value, ownerAssistant });
        const ownerCard = !ownerAssistantWrite && await definition.requiresOwnerCard?.({ context: input.context, input: input.call.input });
        const operation = freezeOperation({ ...input, ownerCard, policy: policy.value, clock: required.clock });
        const admitted = await admit({ context: input.context, operation });
        if (!admitted.ok) return admitted;
        if (admitted.value) return replay({ ...input, prior: admitted.value });
        if (!await persist({ operation })) return resultOf({ operation });
        if (definition.prepareReview) {
            const review = await traceStep({ trace: required.trace, context: input.context, label: 'tool.run.review',
                run: () => prepareExactReview({ ...input, operation, ownerAssistant, persist, signal: operationSignal({ ...input, operation }) }) });
            if (!review.ok) return review;
        }
        const prepared = await prepareFinancial({ operation, definition, signal: input.signal });
        if (!prepared.ok) return failPreparation({ operation, definition, prepared });
        if (!(await retain({ operation })).ok) { operation.state = unknownState({ operation,
            error: { code: 'limit_exceeded', message: 'Prepared financial request exceeds operation retention limit' } }); await persist({ operation }); return resultOf({ operation }); }
        return dispatchPrepared({ ...input, operation, ownerCard, ownerAssistantWrite });
    }
    function isOwnerAssistant({ context }: { context: CallContext }): boolean {
        return context.principal.kind === 'agent' && !required.isScheduledRun?.({ runId: context.runId });
    }
    async function allowsOwnerAssistantWrite({ definition, context, call, policy, ownerAssistant }: {
        definition: OmToolDefinition; context: CallContext; call: ToolCall; policy: OmToolPolicy; ownerAssistant: boolean;
    }) {
        const rule = definition.ownerAssistantWrite;
        if (!ownerAssistant || !rule || policy !== 'write' || toolNeedsExactApproval(definition)) return false;
        return rule === true || await rule({ context, input: call.input });
    }
    async function failPreparation({ operation, definition, prepared }: { operation: Operation; definition: OmToolDefinition; prepared: Extract<Outcome<void>, { ok: false }> }) {
        if (operation.state.status === 'pending') operation.state = definition.activationDispatch
            ? { status: 'failed', operationId: operation.call.operationId, error: prepared.error } : unknownState({ operation, error: prepared.error });
        await persist({ operation });
        return prepared;
    }
    async function dispatchPrepared(input: Prepared): Promise<Outcome<ToolResult>> {
        if (input.operation.state.status !== 'pending') return resultOf(input);
        const current = admitted(input);
        if (!current.ok) { await interrupt({ operation: input.operation, status: 'interrupted' }); return current; }
        if (input.definition.preflight && !await checkPreflight(input)) { await persist(input); return resultOf(input); }
        const runId = input.context.runId;
        if (required.watch && input.context.principal.kind === 'agent' && runId && usesWatch(input))
            return watchPrepared({ ...input, runId });
        return dispatchDirect(input);
    }
    async function dispatchDirect(input: Prepared): Promise<Outcome<ToolResult>> {
        if (input.operation.state.status !== 'pending') return resultOf(input);
        const authority = admitted(input);
        if (!authority.ok) { await interrupt({ operation: input.operation, status: 'interrupted' }); return authority; }
        if (input.definition.humanInteraction && input.definition.name === 'integrations_request_connection') {
            const task = invoke({ ...input, signal: undefined });
            active.add(task);
            void task.finally(() => active.delete(task));
        }
        else if (runsWithoutApproval(input)) await invoke(input);
        else if (await useRetainedGrant(input)) await invoke(input);
        else await present(input);
        return resultOf(input);
    }
    async function watchPrepared(input: Prepared & { runId: string }): Promise<Outcome<ToolResult>> {
        const { operation, definition, context, runId } = input;
        const signal = operationSignal(input);
        if (definition.name !== 'om_media_trash' && definition.name !== 'om_brand_save_draft') return offerBackground({ ...input, signal });
        const normalized = definition.parse({ input: operation.call.input });
        if (!normalized.ok) return normalized;
        const staged = await relayWatch({ operation, context, signal, message: { phase: 'stage', runId,
            call: { ...operation.call, input: normalized.value as ToolCall['input'] } } });
        switch (staged.ok && staged.value) {
            case 'background': return dispatchDirect(input);
            case 'unsent': return offerBackground({ ...input, signal });
            case 'ready':
                return continueStaged({ ...input, signal });
            default: return unsent(input);
        }
    }
    function continueStaged(input: Prepared & { runId: string }): Promise<Outcome<ToolResult>> {
        if (input.operation.state.status !== 'pending' || !admitted(input).ok) return unsent(input);
        // Brand drafts use the same revision-checked service after the visible form matches.
        // Destructive actions still require the same exact owner card.
        return runsWithoutApproval(input) ? dispatchDirect(input) : watchReview(input);
    }
    async function offerBackground(input: Prepared & { runId: string }): Promise<Outcome<ToolResult>> {
        const delivery = await relayWatch({ operation: input.operation, context: input.context, signal: input.signal, message: { phase: 'offer', runId: input.runId } });
        return delivery.ok && delivery.value === 'background' ? dispatchDirect(input) : unsent(input);
    }
    async function watchReview(input: Prepared & { runId: string }): Promise<Outcome<ToolResult>> {
        await present(input);
        const { card } = input.operation;
        if (card && input.operation.state.status === 'pending' && !input.operation.approvalId) await relayWatch({ operation: input.operation, context: input.context, signal: input.signal, message: { phase: 'review', runId: input.runId, card } });
        return resultOf(input);
    }
    async function unsent({ operation }: { operation: Operation }): Promise<Outcome<ToolResult>> {
        await interrupt({ operation, status: 'interrupted' });
        return localFailure({ code: 'cancelled', message: 'Unsent. Studio did not start the change. Request it again in background if needed.' });
    }
    async function relayWatch({ operation, ...input }: { operation: Operation; context: CallContext; signal?: AbortSignal; message: WatchMessage }): Promise<Outcome<unknown>> {
        let cause: { error: unknown } | undefined;
        const result = await required.watch!(input).catch(error => {
            cause = { error };
            return localFailure({ message: 'Studio delivery unavailable' });
        });
        try {
            required.observer.observe({ operation: 'om.tools.watch.' + input.message.phase,
                outcome: result.ok && ['ready', 'background', 'unsent', 'fallback', 'submitted'].includes(String(result.value)) ? String(result.value) : 'unavailable',
                correlationId: input.context.correlationId, traceId: input.context.traceId, runId: input.context.runId,
                operationId: operation.call.operationId, argumentsDigest: operation.request.envelope.argumentsDigest, initiator: operation.context.principal.kind,
                ...(cause ? { vendorMessage: failureCauseClass(cause) } : {}) });
        } catch { /* An observer cannot grant or interrupt a dispatch. */ }
        return result;
    }
    return {
        list: input => boundary({ ...input, operation: 'om.tools.list', run: async () => {
            const result = await catalog(input);
            if (!result.ok) return result;
            const names = input.names;
            const definitions = result.value.filter(tool => !names || names.includes(tool.name));
            return listOmTools({ ...input, definitions, clock: required.clock });
        } }),
        connectorGrants: bindConnectorGrants({ operations, confirmations: required.confirmations, clock: required.clock, admitted }),
        model: createOmCommandBinding({ catalog, unknownTool, refusedTool, dispatch: modelDispatch }),
        describe: input => boundary({ ...input, operation: 'om.tools.describe', run: async () => {
            const result = await catalog(input);
            if (!result.ok) return result;
            const entry = catalogSnapshot({ definitions: result.value, clock: required.clock }).describe({ id: input.name });
            const definition = entry && result.value.find(tool => tool.name === entry.id);
            return definition ? { ok: true, value: descriptor({ definition }) } : localFailure({ code: 'not_implemented', message: 'Tool is not connected' });
        } }),
        dispatch: input => boundary({ ...input, operation: 'om.tools.dispatch', run: () => executeWithReceipt(input) }),
        operation: input => boundary({ ...input, operation: 'om.tools.operation', run: async () => {
            const authority = admitted(input);
            if (!authority.ok) return authority;
            const found = await owned(input);
            return found.ok ? { ok: true, value: await state({ operation: found.value }) } : found;
        } }),
        card: input => boundary({ ...input, operation: 'om.tools.card', run: async () => {
            const authority = admitted(input);
            if (!authority.ok) return authority;
            const found = await owned(input);
            if (!found.ok) return found;
            const { card, request } = found.value;
            const pending = (await state({ operation: found.value })).status === 'pending';
            return { ok: true, value: pending && card ? structuredClone(currentConfirmationCard({ card, request })) : null };
        } }),
        answer: input => {
            const parsed = parseBoundary({ schema: answerInputSchema, input });
            if (!parsed.ok) return Promise.resolve(parsed);
            return boundary({ ...parsed.value, operation: 'om.tools.answer', run: () => answer(parsed.value) });
        },
        restore: input => boundary({ ...input, operation: 'om.tools.restore', run: () => restore(input) }),
        cancel: (input, options) => boundary({ ...input, operation: 'om.tools.cancel', run: () => cancel({ ...input, disposed }, options) })
            .then(result => { if (!result.ok) throw { ...result.error, retryable: false }; }),
        dispose() {
            disposed = true;
            return dispose({ active });
        },
    };
}

/** Native browser tools own their visible window. OAuth start prepares the URL for that window. */
function browserDelivery({ definition }: { definition: OmToolDefinition }): boolean {
    return definition.name.startsWith('om_browser_') || definition.name === 'integrations_oauth_start';
}

function usesWatch(input: Prepared): boolean {
    const { definition } = input;
    return definition.name === 'om_brand_save_draft' || (!definition.activationDispatch && !browserDelivery(input) && !runsWithoutApproval(input)
        && !definition.humanInteraction && (!definition.prepareReview || definition.name === 'om_media_trash'));
}

/** An approval the owner gave earlier, such as a scheduled post's, covers only an ordinary write. */
function approvedEarlier({ definition, operation, context, ownerApprovedRevision }: Prepared): boolean {
    return ownerApprovedRevision !== undefined && ownerApprovedRevision === definition.revision && definition.effects.join() === 'publish'
        && operation.policy === 'write' && context.principal.kind === 'owner';
}

function runsWithoutApproval(input: Prepared): boolean {
    const { operation, definition, context, ownerCard } = input;
    if (ownerCard) return false;
    if (approvedEarlier(input) || input.ownerAssistantWrite) return true;
    // A due scheduled review reaches the owner as a card; nobody has seen the preview yet.
    if (operation.call.operationId.startsWith(organicReviewOperationPrefix)) return false;
    if (operation.policy === 'write' && definition.delegatedOwnerApproval && context.principal.kind !== 'owner') return false;
    return operation.policy === 'read' || (operation.policy === 'write' && !definition.exactApproval
        && !definition.requiresExactApproval?.({ input: operation.call.input }) && toolSideEffects({ definition }) !== 'external');
}

function executionDefinition(required: {
    name: string; definitions: readonly OmToolDefinition[]; requireReadOnly?: true;
}): Outcome<OmToolDefinition> {
    const definition = required.definitions.find(tool => tool.name === required.name);
    if (!definition && required.name === campaignActivationName)
        return localFailure({ code: 'unavailable', message: 'Campaign activation is unavailable without an eligible host and verified provider spending cap' });
    if (!definition) return localFailure({ code: 'not_implemented', message: 'Tool is not connected. Search the catalog for available tools.' });
    if (required.requireReadOnly && (definition.policy !== 'read' || toolPolicy(definition) !== 'read'))
        return localFailure({ code: 'forbidden', message: 'This command is not read-only.' });
    return { ok: true, value: definition };
}

function reviewedCallDigest(input: Parameters<typeof checkPostGuardReceipt>[0]): Outcome<string> {
    const receipt = checkPostGuardReceipt(input);
    return receipt.ok ? digestArguments({ arguments: input.call }) : receipt;
}

function ownerIntentAdmitted({ definition, context, call, authenticatedOwner, ownerToolIntent }: {
    definition: OmToolDefinition; context: CallContext; call: ToolCall; authenticatedOwner?: boolean; ownerToolIntent?: OwnerToolIntent;
}): boolean {
    const intent = definition.requiresOwnerIntent;
    if (intent !== true && !intent?.({ input: call.input })) return true;
    if (context.principal.kind === 'agent') return ownerToolIntent?.({ context, name: call.name, input: call.input }) === true;
    return authenticatedOwner !== false && isOwnerClick({ context });
}

function reviewedDispatchPolicy({ definition, context, call }: { definition: OmToolDefinition; context: CallContext; call: ToolCall }): Outcome<OmToolPolicy> {
    if (definition.unavailableReason) return localFailure({ code: 'not_implemented', message: definition.unavailableReason });
    const valid = definition.parse({ input: call.input });
    if (!valid.ok) return valid;
    const declared = definition.argumentPolicy?.({ input: valid.value }) ?? toolPolicy({ effects: definition.effects });
    const policy = browserControlPolicy({ definition, context, parsed: valid.value }) ?? { ok: true, value: declared };
    if (!policy.ok) return policy;
    if (policy.value === 'internal') return localFailure({ code: 'forbidden', message: 'Conversion delivery and halt stops require typed server jobs; generic tool authority is insufficient' });
    return policy;
}
