import { consentRateLimitKey } from '@jini-ai/cookie-consent/node';
import { createMemoryCounterStore, createRateLimiter, type CounterStore } from '@jini-ai/http-kit/rate-limit';
import type { ClockPort } from '@open-marketing/contracts';

export type ConsentLimiter = { allow(required: { address: string | undefined }): Promise<boolean> };
const MAX_KEYS = 4096;

/** Jini serializes checks. Bound new keys in its store and leave existing counters writable.
 * A full store only needs another O(MAX_KEYS) sweep once a window can expire. */
function boundedStore(required: { store: CounterStore; windowMs: number }): CounterStore {
    const { store, windowMs } = required;
    let nextExpiry = -Infinity;
    return { ...store, async set(input) {
        if (await store.get({ key: input.key }) || await store.size({}) < MAX_KEYS) return store.set(input);
        const now = input.state.windowStartMs;
        if (now >= nextExpiry) {
            let remainingExpiry = now + windowMs;
            for (const [key, state] of await store.entries({})) {
                const expiry = state.windowStartMs + windowMs;
                if (expiry <= now) await store.delete({ key });
                else remainingExpiry = Math.min(remainingExpiry, expiry);
            }
            nextExpiry = remainingExpiry;
        }
        if (await store.size({}) >= MAX_KEYS) throw new Error('Consent rate limit store is full.');
        await store.set(input);
    } };
}

/** Rate-limit the socket peer, grouping IPv6 by /64 and sharing one unknown bucket. */
export function createConsentLimiter(required: { clock: ClockPort }, optional: { max?: number; windowMs?: number } = {}): ConsentLimiter {
    const windowMs = optional.windowMs ?? 60_000;
    const limiter = createRateLimiter({
        clock: { nowMs: () => required.clock.now({}) },
        profile: { max: optional.max ?? 20, windowSeconds: windowMs / 1000, burst: 0 },
        store: boundedStore({ store: createMemoryCounterStore({}), windowMs }),
    });
    return { async allow({ address }) {
        const key = address ? consentRateLimitKey({ address }) : 'unknown';
        try { return (await limiter.check({ key })).allowed; }
        catch { return false; }
    } };
}
