import { consentRateLimitKey } from '@jini-ai/cookie-consent/node';
import { createMemoryCounterStore, createRateLimiter } from '@jini-ai/http-kit/rate-limit';
import type { ClockPort } from '@open-marketing/contracts';

export type ConsentLimiter = { allow(required: { address: string | undefined }): Promise<boolean> };
const MAX_KEYS = 4096;

/** Rate-limit the socket peer, grouping IPv6 by /64 and sharing one unknown bucket. */
export function createConsentLimiter(required: { clock: ClockPort }, optional: { max?: number; windowMs?: number } = {}): ConsentLimiter {
    const windowMs = optional.windowMs ?? 60_000;
    const limiter = createRateLimiter({
        clock: { nowMs: () => required.clock.now({}) },
        profile: { max: optional.max ?? 20, windowSeconds: windowMs / 1000, burst: 0 },
        store: createMemoryCounterStore({}, { maxKeys: MAX_KEYS }),
    });
    return { async allow({ address }) {
        const key = address ? consentRateLimitKey({ address }) : 'unknown';
        try { return (await limiter.check({ key })).allowed; }
        catch { /* Deny requests when the rate limit cannot be verified. */ return false; }
    } };
}
