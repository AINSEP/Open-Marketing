/** Keeps the loaded destinations in step with the connected add-ons. */
import type { ProductAnalyticsPort } from '@jini-ai/core/contracts/observability';

/** One connected provider plugin and its saved fields. */
export type AnalyticsConnection = { providerPlugin: string; values: Readonly<Record<string, string>> };
export type AnalyticsDestination<Port = ProductAnalyticsPort> = { port: Port; dispose(): Promise<void> };
type Dependencies<Port> = {
    find(required: Record<string, never>): Promise<readonly AnalyticsConnection[]>;
    load(required: AnalyticsConnection): Promise<AnalyticsDestination<Port>>;
    bind(required: { ports: readonly Port[] }): void;
};

/** Refreshes run one at a time, and an unchanged set of connections keeps the loaded providers.
 * @complexity O(p) connected providers per refresh. */
export function createDestinations<Port = ProductAnalyticsPort>(required: Dependencies<Port>, optional: { onFailure?: () => void } = {}) {
    const state = { applied: '[]', loaded: [] as AnalyticsDestination<Port>[], queue: Promise.resolve(), waiting: false, closed: false };
    const release = async ({ destinations }: { destinations: readonly AnalyticsDestination<Port>[] }) => {
        await Promise.allSettled(destinations.map(destination => destination.dispose()));
    };
    const apply = async ({ connections }: { connections: readonly AnalyticsConnection[] }) => {
        const signature = JSON.stringify(connections);
        if (state.closed || signature === state.applied) return;
        const settled = await Promise.allSettled(connections.map(connection => required.load(connection)));
        const next = settled.flatMap(result => result.status === 'fulfilled' ? [result.value] : []);
        const complete = next.length === connections.length;
        if (!complete) optional.onFailure?.();
        const previous = state.loaded;
        state.loaded = next;
        // A provider that failed to load is tried again at the next refresh.
        state.applied = complete ? signature : '';
        required.bind({ ports: next.map(destination => destination.port) });
        await release({ destinations: previous });
    };
    return {
        refresh(): Promise<void> {
            // A refresh that has not started yet already covers this request.
            if (state.waiting) return state.queue;
            state.waiting = true;
            state.queue = state.queue.then(async () => {
                state.waiting = false;
                await apply({ connections: await required.find({}) });
            }).catch(() => { optional.onFailure?.(); });
            return state.queue;
        },
        async dispose(): Promise<void> {
            state.closed = true;
            await state.queue;
            required.bind({ ports: [] });
            await release({ destinations: state.loaded.splice(0) });
        },
    };
}
