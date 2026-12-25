import type { OwnerSettingsAccess } from '@jini-ai/core/settings';
import { createSqliteOwnerSettings } from '@jini-ai/core/settings/sqlite';
import { idSchema, type CallContext, type ObserverPort, type Outcome, type UnitOfWork } from '@open-marketing/contracts';
import { appendSwipeEntry, findSwipeEntries, swipeEntries, type SwipeAddInput, type SwipeEntry, type SwipeSearchInput } from '@open-marketing/workspaces';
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
            return await unit.transaction({ work: async () => {
                if (signal?.aborted) return localFailure({ code: 'cancelled', message: 'Swipe library request cancelled.' });
                const raw = store.get(scope);
                const entries = raw === undefined ? [] : swipeEntries.parse(raw);
                return work({ entries, save: ({ entries }) => store.set({ ...scope, value: entries }) });
            } });
        } catch (error) {
            observeFailureCause({ observer, context, operation: 'server.swipe-library', error }, { classOnly: true });
            return localFailure({ message: 'The swipe library is unavailable.' });
        }
    }
    return {
        add(input: Request & { value: SwipeAddInput; operationId?: string }) {
            const id = idSchema.safeParse(input.operationId);
            if (!id.success) return Promise.resolve(localFailure({ code: 'invalid_input', message: 'Swipe entry needs an operation ID.' }));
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
        remove(input: Request & { id: string }) {
            return transact<{ id: string; deleted: true }>({ ...input, work: ({ entries, save }) => {
                const rest = entries.filter(item => item.id !== input.id);
                if (rest.length === entries.length) return missingSwipeEntry();
                save({ entries: rest });
                return { ok: true, value: { id: input.id, deleted: true } };
            } });
        },
    };
}

function missingSwipeEntry() {
    return localFailure<never>({ code: 'unavailable', message: 'No swipe entry with that ID in this workspace.' });
}

export type SwipeLibrary = ReturnType<typeof createSwipeLibrary>;
