import { expect, it } from 'vitest';
import { createConsentLimiter } from '../src/inbound/consent-limit.js';

const clockAt = (state: { now: number }) => ({ now: () => state.now });

it('counts concurrent receipts against one per-address budget and resets after the window', async () => {
    const state = { now: 1000 };
    const limiter = createConsentLimiter({ clock: clockAt(state) }, { max: 2, windowMs: 100 });
    const from = ({ address }: { address: string | undefined }) => limiter.allow({ address });
    expect(await Promise.all([from({ address: '203.0.113.1' }), from({ address: '203.0.113.1' }), from({ address: '203.0.113.1' })])).toEqual([true, true, false]);
    expect(await from({ address: '203.0.113.2' })).toBe(true);
    state.now += 100;
    expect(await from({ address: '203.0.113.1' })).toBe(true);
});

it('groups one IPv6 /64 into a single budget and shares one bucket when the address is unknown', async () => {
    const limiter = createConsentLimiter({ clock: clockAt({ now: 1 }) }, { max: 1 });
    expect(await limiter.allow({ address: '2001:db8:1:1::1' })).toBe(true);
    expect(await limiter.allow({ address: '2001:db8:1:1::2' })).toBe(false);
    expect(await limiter.allow({ address: undefined })).toBe(true);
    expect(await limiter.allow({ address: undefined })).toBe(false);
});

it('refuses churn at capacity, keeps active buckets usable and reclaims staggered expiry', async () => {
    const state = { now: 1000 };
    const limiter = createConsentLimiter({ clock: clockAt(state) }, { max: 2, windowMs: 100 });
    expect(await limiter.allow({ address: undefined })).toBe(true);
    state.now = 1001;
    const peers = Array.from({ length: 4096 }, (_, index) => limiter.allow({ address: '10.20.' + Math.floor(index / 256) + '.' + index % 256 }));
    const admitted = await Promise.all(peers);
    expect(admitted.filter(Boolean)).toHaveLength(4095);
    state.now = 1099;
    expect(await limiter.allow({ address: '203.0.113.19' })).toBe(false);
    expect(await limiter.allow({ address: '10.20.0.0' })).toBe(true);
    expect(await limiter.allow({ address: '10.20.0.0' })).toBe(false);
    state.now = 1100;
    expect(await limiter.allow({ address: '203.0.113.19' })).toBe(true);
    expect(await limiter.allow({ address: '203.0.113.20' })).toBe(false);
    state.now = 1101;
    expect(await limiter.allow({ address: '203.0.113.20' })).toBe(true);
    expect(await limiter.allow({ address: '10.20.0.0' })).toBe(true);
});
