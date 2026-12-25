import { digestArguments } from '@open-marketing/safety';
import type { OwnerSettingsAccess } from '@jini-ai/core/settings';
import { createSqliteOwnerSettings } from '@jini-ai/core/settings/sqlite';
import { idSchema, type CallContext, type ObserverPort, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { appendSwipeEntry, findSwipeEntries, swipeEntries, type SwipeAddInput, type SwipeEntry, type SwipeSearchInput } from '@open-marketing/workspaces';
import { unsentRefusal } from '../om-tools/unsent-refusal.js';
import { observeFailureCause } from '../failure-detail.js';
import { localFailure } from './local-auth.js';

const key = 'swipe-library.v1';
type Request = { context: CallContext; signal?: AbortSignal };
type Work = { entries: SwipeEntry[]; save(required: { entries: SwipeEntry[] }): void };

/** Jini reads and writes the existing owner-scoped row inside OM's shared SQLite transaction. */
export function bindSwipeLibrary(required: { db: Parameters<typeof createSqliteOwnerSettings>[0]['db']; unit: UnitOfWork; observer: ObserverPort }) {
    const store = createSqliteOwnerSettings({ db: required.db }, { table: 'om_owner_settings' });
    return createSwipeLibrary({ ...required, store });
}

/** The workspace has one bounded snapshot. Each mutation checks and updates it in one transaction. */
export function createSwipeLibrary({ store, unit, observer }: { store: OwnerSettingsAccess; unit: UnitOfWork; observer: ObserverPort }) {
    async function transact<T>({ context, signal, work }: Request & { work(required: Work): Outcome<T> }): Promise<Outcome<T>> {
        const scope = { ...context.scope, key };
        try {
            const result = await unit.transaction({ work: async (): Promise<Outcome<T>> => {
                if (signal?.aborted) return localFailure({ code: 'cancelled', message: 'Request cancelled.' });
                const raw = store.get(scope);
                const entries = raw === undefined ? [] : swipeEntries.parse(raw);
                return work({ entries, save: ({ entries }) => store.set({ ...scope, value: entries }) });
            } });
            // All returned refusals precede save. A thrown storage error remains uncertain.
            return !result.ok && result.error.code !== 'cancelled' ? unsentRefusal<T>({ result }) : result;
        } catch (error) {
            observeFailureCause({ observer, context, operation: 'server.swipe-library', error }, { classOnly: true });
            return localFailure({ message: 'Operation unavailable.' });
        }
    }
    return {
        add(input: Request & { value: SwipeAddInput; operationId?: string }) {
            const id = idSchema.safeParse(input.operationId);
            if (!id.success) return Promise.resolve(localFailure({ code: 'invalid_input', message: 'Invalid operation ID' }));
            const entry = { ...input.value, id: id.data };
            return transact({ ...input, work: ({ entries, save }) => {
                const next = appendSwipeEntry({ entries, entry });
                if (!next.ok) return next;
                if (next.value !== entries) save({ entries: next.value });
                return { ok: true, value: entry };
            } });
        },
        search(input: Request & { value: SwipeSearchInput }) {
            return transact({ ...input, work: ({ entries }) => ({ ok: true, value: { items: findSwipeEntries({ entries, filter: input.value }) } }) });
        },
        get(input: Request & { id: string }) {
            return transact<SwipeEntry>({ ...input, work: ({ entries }) => {
                const entry = entries.find(item => item.id === input.id);
                return entry ? { ok: true, value: entry } : missingSwipeEntry();
            } });
        },
        remove(input: Request & { id: string; entryDigest: unknown }) {
            return transact<{ id: string; deleted: true }>({ ...input, work: ({ entries, save }) => {
                const entry = entries.find(item => item.id === input.id);
                if (!entry) return missingSwipeEntry();
                const digest = digestArguments({ arguments: entry });
                if (!digest.ok) return digest;
                if (digest.value !== input.entryDigest)
                    return localFailure<never>({ code: 'conflict', message: 'Entry changed since review' });
                save({ entries: entries.filter(item => item !== entry) });
                return { ok: true, value: { id: input.id, deleted: true } };
            } });
        },
    };
}

function missingSwipeEntry() {
    return localFailure<never>({ code: 'unavailable', message: 'Entry not found in this workspace' });
}

export type SwipeLibrary = ReturnType<typeof createSwipeLibrary>;
