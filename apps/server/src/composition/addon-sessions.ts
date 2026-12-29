/** Saved add-on MCP sessions that connect after boot reports ready, one at a time.
 * An owner's change to a package takes it off the queue, so a late restore cannot undo that change.
 * @example sessions.add({ pluginId, connect }); sessions.run({}); await sessions.claim({ pluginId });
 */
export function createDeferredSessions(required: { failed(input: { pluginId: string }): void }) {
    const waiting = new Map<string, () => Promise<void>>();
    let current: { pluginId: string; done: Promise<void> } | undefined;
    let drained = Promise.resolve();

    async function drain(): Promise<void> {
        for (const [pluginId, connect] of waiting) {
            waiting.delete(pluginId);
            current = { pluginId, done: connect().catch(() => required.failed({ pluginId })) };
            await current.done;
            current = undefined;
        }
    }

    return {
        add(input: { pluginId: string; connect: () => Promise<void> }): void { waiting.set(input.pluginId, input.connect); },
        run(_required: Record<string, never>): void { drained = drain(); },
        /** Cancels a queued restore, or waits for the one in flight. */
        async claim(input: { pluginId: string }): Promise<void> {
            waiting.delete(input.pluginId);
            if (current?.pluginId === input.pluginId) await current.done;
        },
        async stop(_required: Record<string, never>): Promise<void> { waiting.clear(); await drained; },
    };
}
