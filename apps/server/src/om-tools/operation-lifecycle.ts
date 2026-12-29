import { observeFailureCause } from '../failure-detail.js';
import type { CallContext, ClockPort, ObserverPort, Outcome, ToolOperation } from '@open-marketing/contracts';
import type { ConfirmationExchangePort } from '@open-marketing/safety';
import { localFailure } from '../composition/local-auth.js';
import type { StoredToolOperation as Operation } from '../om-tool-types.js';
import { compactToolOperation } from '../tool-operations.js';
import type { ToolOperationStore } from '../tool-operations.js';
import { operationKey, sameRun, unknownState } from './dispatch-operation.js';
import { observeOperationFailure } from './operation-observation.js';

export function createOperationLifecycle(required: {
    store?: ToolOperationStore;
    observer: ObserverPort;
    confirmations: ConfirmationExchangePort;
    clock: ClockPort;
    authorize(input: { context: CallContext }): Outcome<void>;
    admitted(input: { context: CallContext; signal?: AbortSignal }): Outcome<void>;
}) {
    const { admitted } = required;
    const operations = new Map<string, Operation>();
    const replays = new Map<string, Operation>();
    /** Cancel/interruption aborts the operation's egress, not only its stored state. */
    const aborts = new WeakMap<Operation, AbortController>();
    function operationSignal(input: { operation: Operation; signal?: AbortSignal }): AbortSignal {
        let controller = aborts.get(input.operation);
        if (!controller) { controller = new AbortController(); aborts.set(input.operation, controller); }
        return input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal;
    }
    let restored = false;

    async function save({ operation, store }: { operation: Operation; store: ToolOperationStore }): Promise<boolean> {
        try {
            const saved = await store.save({ context: operation.context, operation });
            if (saved.ok) return true;
            observeOperationFailure({ observer: required.observer, operation, name: 'om.tools.operation.save', failure: { code: saved.error.code } });
        } catch (thrown) {
            observeOperationFailure({ observer: required.observer, operation, name: 'om.tools.operation.save', failure: { thrown } });
        }
        return false;
    }
    /** An invocation can retry its terminal snapshot once. This never calls the tool again. A
     * terminal record is stored settled, and a failed terminal save falls back to the unknown
     * outcome so storage never keeps advertising an in-flight dispatch.
     */
    async function persist(input: { operation: Operation }, optional?: { retryTerminal?: boolean }): Promise<boolean> {
        if (!required.store) return true;
        const terminal = optional?.retryTerminal === true && input.operation.state.status !== 'pending';
        const snapshot = { operation: terminal ? { ...input.operation, executing: false } : input.operation, store: required.store };
        if (await save(snapshot)) return true;
        if (terminal && await save(snapshot)) return true;
        input.operation.state = unknownState({ operation: input.operation,
            error: { code: 'unavailable', message: 'Operation persistence failed; reconcile before retrying' } });
        if (terminal) await save({ operation: { ...input.operation, executing: false }, store: required.store });
        return false;
    }
    /** Evict oldest terminal bodies only after their replay identity commits. Actual JSON bytes
     * count toward 2 MiB; ephemeral replay records share that bound. Scans/serialization are
     * bounded by the resident JSON cap; each eviction performs one awaited store write.
     */
    async function retain(input: { operation: Operation }): Promise<Outcome<void>> {
        while (!fits({ operations, operation: input.operation, replays })) {
            const oldest = [...operations.values()].find(operation => operation !== input.operation && operation.state.status !== 'pending' && !operation.executing);
            if (!oldest) return localFailure({ code: 'limit_exceeded', message: 'Tool operation retention limit reached' });
            const key = operationKey({ context: oldest.context, operationId: oldest.call.operationId });
            if (required.store) {
                const saved = await required.store.archive({ context: oldest.context, operation: oldest });
                if (!saved.ok) return saved;
            } else replays.set(key, compactToolOperation({ operation: oldest }));
            operations.delete(key);
        }
        return { ok: true, value: undefined };
    }
    let admissions: Promise<unknown> = Promise.resolve();
    /** Retain then reserve one call at a time. Parallel calls would otherwise all see the same free
     * slot, overfill the bounded records and fail their first save.
     */
    function admit(input: { context: CallContext; operation: Operation }): Promise<Outcome<Operation | undefined>> {
        const admitted = admissions.then(async (): Promise<Outcome<Operation | undefined>> => {
            const retained = await retain(input);
            return retained.ok ? { ok: true, value: reserve(input) } : retained;
        });
        admissions = admitted.catch(() => { /* The caller receives the rejected admission. Later admissions still run. */ return undefined; });
        return admitted;
    }
    /** A single scoped archive lookup never restores a callback or dispatch authority. */
    async function archived(input: { context: CallContext; operationId: string }): Promise<Outcome<Operation | null>> {
        if (required.store) return required.store.replay(input);
        return { ok: true, value: replays.get(operationKey(input)) ?? null };
    }
    /** Recheck local identity after an archive read so concurrent duplicates share one reservation. */
    async function lookup(input: { context: CallContext; operationId: string }): Promise<Outcome<Operation | null>> {
        const key = operationKey(input);
        const local = operations.get(key);
        if (local) return { ok: true, value: local };
        const stored = await archived(input);
        if (!stored.ok) return stored;
        return { ok: true, value: operations.get(key) ?? stored.value };
    }
    /** Recover exactly once under current owner authority; loading never invokes a definition.
     * O(n + c) restore work for n <=256 operations and c <=10,000 pending cards; boot completes before HTTP admission opens.
     */
    async function restore(input: { context: CallContext }): Promise<Outcome<void>> {
        const owner = admitted(input);
        if (!owner.ok) return owner;
        if (input.context.principal.kind !== 'owner') return localFailure({ code: 'forbidden', message: 'Restore requires owner authority' });
        if (restored || operations.size) return localFailure({ code: 'conflict', message: 'Operations already initialized' });
        restored = true;
        if (!required.store) return { ok: true, value: undefined };
        const loaded = await required.store.loadOpen({ scope: input.context.scope });
        if (!loaded.ok) return loaded;
        const pending = await pendingCards(input);
        if (!pending.ok) return pending;
        return restoreRecords({ context: input.context, records: loaded.value, pending: pending.value });
    }
    /** Install bounded snapshots only after each recovery transition commits. */
    async function restoreRecords(input: { context: CallContext; records: readonly Operation[]; pending: ReadonlySet<string> }): Promise<Outcome<void>> {
        for (const operation of input.records) {
            const recovered = await recover({ operation, context: input.context, pending: input.pending });
            if (!recovered.ok) return recovered;
            const retained = await retain({ operation });
            if (!retained.ok) return retained;
            operations.set(operationKey({ context: operation.context, operationId: operation.call.operationId }), operation);
        }
        return { ok: true, value: undefined };
    }
    /** A committed answer without dispatch is interrupted; uncertain dispatch is never retried. */
    async function recover(input: { context: CallContext; operation: Operation; pending: ReadonlySet<string> }): Promise<Outcome<void>> {
        const { operation } = input;
        operation.context = { ...operation.context, principal: input.context.principal };
        if (operation.state.status !== 'pending') { operation.executing = false; return { ok: true, value: undefined }; }
        if (operation.executing) operation.state = unknownState({ operation,
            error: { code: 'unavailable', message: 'Dispatch interrupted by restart; reconcile before retrying' } });
        else if (!operation.card || !input.pending.has(operation.card.cardId) || operation.expiresAt <= required.clock.now({}))
            operation.state = { status: 'interrupted', operationId: operation.call.operationId };
        operation.executing = false;
        if (await persist({ operation })) return { ok: true, value: undefined };
        return localFailure({ code: 'unavailable', message: 'Operation restore persistence failed' });
    }
    /** Read pending membership once: get intentionally also exposes answered cards.
     * O(c) time/space, c <=10,000 cards and <=100 paginated SQL reads at boot.
     */
    async function pendingCards(input: { context: CallContext }): Promise<Outcome<ReadonlySet<string>>> {
        const cards = new Set<string>();
        let cursor: string | undefined;
        do {
            const page = await required.confirmations.list({ context: input.context, query: { limit: 100, cursor } });
            if (!page.ok) return page;
            for (const card of page.value.items) cards.add(card.cardId);
            cursor = page.value.cursor ?? undefined;
            if (cards.size > 10000) return localFailure({ code: 'limit_exceeded', message: 'Card restore capacity reached' });
        } while (cursor);
        return { ok: true, value: cards };
    }

    async function owned(input: { context: CallContext; operationId: string }): Promise<Outcome<Operation>> {
        const found = await lookup(input);
        if (!found.ok) return found;
        const operation = found.value;
        if (!operation || !sameRun({ ...input, operation })) return localFailure({ code: 'forbidden', message: 'Operation unavailable in run scope' });
        return { ok: true, value: operation };
    }
    /** Synchronous local revocation closes every selected operation before awaiting storage. */
    function markInterrupted(input: { operation: Operation; status: 'interrupted' | 'cancelled' }): boolean {
        const operation = input.operation;
        if (operation.state.status !== 'pending') return false;
        aborts.get(operation)?.abort();
        operation.state = operation.executing
            ? unknownState({ operation, error: { code: 'cancelled', message: 'Dispatch interrupted; reconcile the outcome before retrying' } })
            : { status: input.status, operationId: operation.call.operationId };
        return true;
    }
    /** Await state before deleting the card; cleanup never opens overlapping lane transactions. */
    async function persistInterruption(input: { operation: Operation }): Promise<Outcome<void>> {
        const { operation } = input;
        const saved = await persist({ operation });
        let revoked: Outcome<void> = { ok: true, value: undefined };
        try {
            if (operation.card) revoked = await required.confirmations.revoke({ context: operation.context, cardId: operation.card.cardId, retainDecision: true });
        } catch (error) {
            observeFailureCause({ observer: required.observer, context: operation.context, operation: 'om.tools.revoke', error }, { classOnly: true });
            revoked = localFailure({ message: 'Card revocation failed; reconcile before retrying' });
        }
        if (!saved) return { ok: false, error: { code: 'unavailable', message: 'Cancellation persistence failed; reconcile before retrying', retryable: false } };
        return revoked;
    }
    /** Revoke pending authority; in-flight effects become unknown. O(1) state/query work. */
    async function interrupt(input: { operation: Operation; status: 'interrupted' | 'cancelled' }): Promise<Outcome<void>> {
        if (!markInterrupted(input)) return { ok: true, value: undefined };
        return persistInterruption(input);
    }
    async function state(input: { operation: Operation }): Promise<ToolOperation> {
        if (input.operation.expiresAt <= required.clock.now({}) || !admitted({ context: input.operation.context }).ok) {
            const interrupted = await interrupt({ ...input, status: 'interrupted' });
            if (!interrupted.ok) throw interrupted.error;
        }
        return structuredClone(input.operation.state);
    }
    /** Finished run grants cannot replay. Their durable event log retains the completed evidence;
     * unknown outcomes stay queryable, and owner-only operation identities are never evicted.
     * @complexity O(n) time/O(1) space, n <=256 retained operations; no dispatch or retry.
     */
    async function releaseRevokedRuns(): Promise<void> {
        for (const operation of operations.values()) {
            if (retainedBeyondRun({ operation })) continue;
            if (required.authorize({ context: operation.context }).ok) continue;
            await interrupt({ operation, status: 'interrupted' });
        }
    }
    /** Elect one in-process invoker, then commit dispatching before the definition can run. */
    async function beginDispatch(input: { operation: Operation; signal?: AbortSignal }): Promise<boolean> {
        const { operation } = input;
        if (operation.state.status !== 'pending' || operation.executing) return false;
        operation.executing = true;
        let started = false;
        try {
            if (!admitted({ context: operation.context, signal: input.signal }).ok) { await interrupt({ operation, status: 'interrupted' }); return false; }
            if (!await persist({ operation }) || operation.state.status !== 'pending') return false;
            if (operation.expiresAt <= required.clock.now({}) || !admitted({ context: operation.context, signal: input.signal }).ok) { await interrupt({ operation, status: 'interrupted' }); return false; }
            started = true;
            return true;
        } finally {
            // Invocation only owns cleanup after it receives a committed dispatch marker.
            if (!started) operation.executing = false;
        }
    }

    /** After retention, recheck and reserve the identity in one synchronous step. */
    function reserve(input: { context: CallContext; operation: Operation }): Operation | undefined {
        const { operation } = input;
        const key = operationKey({ ...input, operationId: operation.call.operationId });
        const prior = operations.get(key);
        if (prior) return prior;
        operations.set(key, operation);
        return undefined;
    }

    /** `keepWaitingCards` spares a card the owner has not answered, so it outlives the page that showed it. */
    async function cancel(input: { context: CallContext; runId: string; disposed: boolean }, options?: { keepWaitingCards?: boolean }): Promise<Outcome<void>> {
        if (input.disposed) return { ok: true, value: undefined };
        const spared = (operation: Operation): boolean => !!options?.keepWaitingCards && !!operation.card && !operation.executing;
        const pending = [...operations.values()].filter(operation => operation.context.runId === input.runId
            && operation.context.scope.ownerId === input.context.scope.ownerId && operation.context.scope.workspaceId === input.context.scope.workspaceId
            && !spared(operation));
        const changed = pending.filter(operation => markInterrupted({ operation, status: 'cancelled' }));
        let result: Outcome<void> = { ok: true, value: undefined };
        for (const operation of changed) {
            const saved = await persistInterruption({ operation });
            if (!saved.ok) result = saved;
        }
        return result;
    }

    async function dispose({ active }: { active: ReadonlySet<Promise<unknown>> }): Promise<void> {
        // Durable waiting cards survive restart; ephemeral callers retain revocation on disposal.
        const changed = [...operations.values()].filter(operation => (operation.executing || !required.store) && markInterrupted({ operation, status: 'interrupted' }));
        let failure: Outcome<void> = { ok: true, value: undefined };
        for (const operation of changed) {
            const saved = await persistInterruption({ operation });
            if (!saved.ok) failure = saved;
        }
        await Promise.allSettled([...active]);
        operations.clear(); replays.clear();
        if (!failure.ok) throw { ...failure.error, retryable: false };
    }

    return { operations: operations as ReadonlyMap<string, Operation>, operationSignal, persist, retain, lookup, restore,
        owned, interrupt, state, releaseRevokedRuns, beginDispatch, admit, cancel, dispose };
}

/** Unknown outcomes and scoped Always allow authority remain observable until instance disposal. */
function retainedBeyondRun(required: { operation: Operation }): boolean {
    const operation = required.operation;
    return !operation.context.runId || operation.state.status === 'unknown'
        || (operation.state.status === 'completed' && operation.grantChoice === 'always_allow');
}
/** Retention includes completed outputs and frozen requests, preventing a growing replay cache. */
function fits(required: { operations: ReadonlyMap<string, Operation>; operation: Operation; replays: ReadonlyMap<string, Operation> }): boolean {
    const others = [...required.operations.values()].filter(operation => operation !== required.operation);
    if (others.length >= 256) return false;
    const retained = [...others, ...required.replays.values()].reduce((total, operation) => total + Buffer.byteLength(JSON.stringify(operation)), 0);
    return retained + Buffer.byteLength(JSON.stringify(required.operation)) <= 2097152;
}
