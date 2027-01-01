/** Shares one build per key between parallel callers and keeps its result until cleared. Failures are
 * never kept. Callers put the installed revision in the key and still check that the add-on is enabled.
 * @complexity O(1) per call; space O(limit). */
export function createReadCache<T>(required: { limit: number }) {
    const entries = new Map<string, Promise<T>>();
    return {
        read(input: { key: string; build: () => Promise<T> }): Promise<T> {
            const known = entries.get(input.key);
            if (known) return known;
            const pending = input.build();
            entries.set(input.key, pending);
            if (entries.size > required.limit) entries.delete(entries.keys().next().value!);
            pending.catch(() => { /* Evict only the failed entry while callers retain its rejection. */ if (entries.get(input.key) === pending) entries.delete(input.key); });
            return pending;
        },
        clear(): void { entries.clear(); },
    };
}
