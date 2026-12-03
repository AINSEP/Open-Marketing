import { approvalResponseSchema, approverRefSchema, callContextSchema, parseBoundary, toolCallSchema,
    type CallContext, type ClockPort, type Outcome, type ToolCall, type ToolResult, type ObserverPort } from '@open-marketing/contracts';
import { z } from 'zod';
import { browserControlPolicy } from '../browser-tools.js';
import { digestArguments, type ConfirmationExchangePort } from '@open-marketing/safety';
import { addonBoundary } from '@open-marketing/plugins';
import { localFailure } from '../composition/local-auth.js';
import { toolPolicy, type StoredToolOperation as Operation, type OmTools, type OmToolDefinition, type OmToolPolicy } from '../om-tool-types.js';
import type { ToolOperationStore } from '../tool-operations.js';
import { descriptor, listOmTools } from './discovery.js';
import { unknownState, freezeOperation, replay, resultOf } from './dispatch-operation.js';
import { createToolInvocation } from './invocation.js';
import { createToolApproval } from './approval.js';
import { createOperationLifecycle } from './operation-lifecycle.js';

type Dependencies = { definitions(required: { context: CallContext; name?: string }): Promise<Outcome<readonly OmToolDefinition[]>>;
    confirmations: ConfirmationExchangePort; clock: ClockPort; observer: ObserverPort;
    /** Omitted only by existing ephemeral callers; boot always injects durable storage. */
    store?: ToolOperationStore;
    authorize(required: { context: CallContext }): Outcome<void> };
const answerInputSchema = z.strictObject({ context: callContextSchema, response: approvalResponseSchema, approver: approverRefSchema });

/** Process-owned bounded operation records. Existing durable run events retain card/result evidence.
 * Boot restores snapshots without effects; pending cards use fresh owner authority.
 * @example const tools = createOmTools({ definitions, confirmations, clock, observer, authorize });
 * @complexity <=256 full bodies and <=2 MiB resident JSON; durable replay outcomes load by key.
 */
export function createOmTools(required: Dependencies): OmTools {
    const { operations, operationSignal, persist, retain, lookup, restore, owned, interrupt, state,
        releaseRevokedRuns, beginDispatch, reserve, cancel, dispose } = createOperationLifecycle({
        store: required.store, confirmations: required.confirmations, clock: required.clock,
        authorize: input => required.authorize(input), admitted,
    });
    const { checkPreflight, invoke, prepareFinancial } = createToolInvocation({ admitted, beginDispatch, interrupt, operationSignal, persist });
    const { useRetainedGrant, present, answer } = createToolApproval({ clock: required.clock,
        confirmations: required.confirmations, admitted, catalog, interrupt, invoke, operations, owned, persist, state });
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
    async function catalog(input: { context: CallContext; name?: string }): Promise<Outcome<readonly OmToolDefinition[]>> {
        const authority = admitted(input);
        if (!authority.ok) return authority;
        const result = await required.definitions(input);
        if (!result.ok) return result;
        if (result.value.length > 1100 || new Set(result.value.map(tool => tool.name)).size !== result.value.length)
            return localFailure({ code: 'conflict', message: 'Tool catalog is too large or contains duplicate names' });
        return result;
    }
    async function execute(input: { context: CallContext; call: ToolCall; signal?: AbortSignal }): Promise<Outcome<ToolResult>> {
        const parsed = parseBoundary({ schema: toolCallSchema, input: input.call });
        if (!parsed.ok) return parsed;
        const found = await catalog({ ...input, name: parsed.value.name });
        if (!found.ok) return found;
        const authority = admitted(input);
        if (!authority.ok) return authority;
        const definition = found.value.find(tool => tool.name === parsed.value.name);
        if (!definition) return localFailure({ code: 'not_implemented', message: 'Tool is not connected. Search the catalog for available tools.' });
        await releaseRevokedRuns();
        const digest = digestArguments({ arguments: parsed.value });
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
        if (!policy.ok) return policy;
        const operation = freezeOperation({ ...input, policy: policy.value, clock: required.clock });
        const retained = await retain({ operation });
        if (!retained.ok) return retained;
        const prior = reserve({ context: input.context, operation });
        if (prior) return replay({ ...input, prior });
        if (!await persist({ operation })) return resultOf({ operation });
        const prepared = await prepareFinancial({ operation, definition, signal: input.signal });
        if (!prepared.ok) {
            if (operation.state.status === 'pending') operation.state = unknownState({ operation, error: prepared.error });
            await persist({ operation });
            return prepared;
        }
        if (!(await retain({ operation })).ok) { operation.state = unknownState({ operation,
            error: { code: 'limit_exceeded', message: 'Prepared financial request exceeds operation retention limit' } }); await persist({ operation }); return resultOf({ operation }); }
        return dispatchPrepared({ ...input, operation });
    }
    async function dispatchPrepared(input: { operation: Operation; definition: OmToolDefinition; context: CallContext; signal?: AbortSignal }): Promise<Outcome<ToolResult>> {
        if (input.operation.state.status !== 'pending') return resultOf(input);
        const current = admitted(input);
        if (!current.ok) { await interrupt({ operation: input.operation, status: 'interrupted' }); return current; }
        if (input.definition.preflight && !await checkPreflight(input)) { await persist(input); return resultOf(input); }
        if (input.definition.humanInteraction && input.definition.name === 'integrations_request_connection') {
            const task = invoke({ ...input, signal: undefined });
            active.add(task);
            void task.finally(() => active.delete(task));
        }
        else if (input.operation.policy === 'read') await invoke(input);
        else if (await useRetainedGrant(input)) await invoke(input);
        else await present(input);
        return resultOf(input);
    }
    return {
        list: input => boundary({ ...input, operation: 'om.tools.list', run: async () => {
            const result = await catalog(input);
            if (!result.ok) return result;
            const definitions = input.context.principal.kind === 'agent' ? result.value.filter(tool => !tool.unavailableReason) : result.value;
            return listOmTools({ ...input, definitions });
        } }),
        describe: input => boundary({ ...input, operation: 'om.tools.describe', run: async () => {
            const result = await catalog(input);
            if (!result.ok) return result;
            const definition = result.value.find(tool => tool.name === input.name && (input.context.principal.kind !== 'agent' || !tool.unavailableReason));
            return definition ? { ok: true, value: descriptor({ definition }) } : localFailure({ code: 'not_implemented', message: 'Tool is not connected' });
        } }),
        dispatch: input => boundary({ ...input, operation: 'om.tools.dispatch', run: () => execute(input) }),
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
            return { ok: true, value: (await state({ operation: found.value })).status === 'pending' ? structuredClone(found.value.card ?? null) : null };
        } }),
        answer: input => {
            const parsed = parseBoundary({ schema: answerInputSchema, input });
            if (!parsed.ok) return Promise.resolve(parsed);
            return boundary({ ...parsed.value, operation: 'om.tools.answer', run: () => answer(parsed.value) });
        },
        restore: input => boundary({ ...input, operation: 'om.tools.restore', run: () => restore(input) }),
        cancel: input => boundary({ ...input, operation: 'om.tools.cancel', run: () => cancel({ ...input, disposed }) })
            .then(result => { if (!result.ok) throw { ...result.error, retryable: false }; }),
        dispose() {
            disposed = true;
            return dispose({ active });
        },
    };
}

function reviewedDispatchPolicy({ definition, context, call }: { definition: OmToolDefinition; context: CallContext; call: ToolCall }): Outcome<OmToolPolicy> {
    const valid = definition.parse({ input: call.input });
    if (!valid.ok) return valid;
    const policy = browserControlPolicy({ definition, context, parsed: valid.value }) ?? { ok: true, value: toolPolicy({ effects: definition.effects }) };
    if (!policy.ok) return policy;
    if (policy.value === 'internal') return localFailure({ code: 'forbidden', message: 'Conversion delivery and halt stops require typed server jobs; generic tool authority is insufficient' });
    if (definition.unavailableReason) return localFailure({ code: 'not_implemented', message: definition.unavailableReason });
    return policy;
}
