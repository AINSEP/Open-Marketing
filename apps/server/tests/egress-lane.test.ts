/** Written-only lane regressions; time, waits and all HTTP replies are injected. */
import { expect, it } from 'vitest';
import type { Outcome, PluginCapabilityDependencies } from '@open-marketing/contracts';
import { createEgressLane } from '../src/composition/egress-lane.js';

const success = { ok: true as const, value: undefined };
async function drain() { for (let i = 0; i < 20; i++) await Promise.resolve(); }
function gate() {
    let release = () => {};
    const promise = new Promise<void>(resolve => { release = resolve; });
    return { promise, release };
}
function fixture() {
    let now = 0;
    const timers = new Set<{ at: number; finish(result: Outcome<void>): void }>();
    const wait: PluginCapabilityDependencies['wait'] = (input, options) => new Promise(resolve => {
        const abort = () => timer.finish({ ok: false, error: { code: 'cancelled', message: 'Cancelled fixture wait', retryable: false } });
        const timer = { at: now + input.milliseconds, finish(result: Outcome<void>) {
            timers.delete(timer); options?.signal?.removeEventListener('abort', abort); resolve(result);
        } };
        timers.add(timer);
        options?.signal?.addEventListener('abort', abort, { once: true });
        if (options?.signal?.aborted) abort();
    });
    return { lane: createEgressLane({ clock: { now: () => now }, wait }), now: () => now,
        async tick(input: { ms: number }) {
            now += input.ms;
            for (const timer of [...timers]) if (timer.at <= now) timer.finish(success);
            await drain();
        }, timers };
}

it('serializes same-key work and spaces starts; another key runs in parallel', async () => {
    const f = fixture(), first = gate(), starts: number[] = [];
    let active = 0, maximum = 0;
    const one = f.lane.run({ key: 'one', effect: 'read', async work({ markStarted }) {
        expect(markStarted({})).toEqual(success);
        active++; maximum = Math.max(maximum, active); starts.push(f.now()); await first.promise; active--; return success;
    } });
    const two = f.lane.run({ key: 'one', effect: 'read', async work({ markStarted }) {
        expect(markStarted({})).toEqual(success);
        active++; maximum = Math.max(maximum, active); starts.push(f.now()); active--; return success;
    } });
    let parallel = false;
    await f.lane.run({ key: 'two', effect: 'read', async work() { parallel = true; return success; } });
    expect(parallel).toBe(true); expect(starts).toEqual([0]);
    first.release(); await one; await drain();
    await f.tick({ ms: 999 }); expect(starts).toEqual([0]);
    await f.tick({ ms: 1 }); await two;
    expect(starts).toEqual([0, 1000]); expect(maximum).toBe(1);
});

it('slow preflight cannot compress actual fetch starts or stamp a refusal', async () => {
    const f = fixture(), checked = gate(), starts: number[] = [];
    const first = f.lane.run({ key: 'account', effect: 'read', async work({ markStarted }) {
        await checked.promise;
        expect(markStarted({})).toEqual(success);
        starts.push(f.now()); return success;
    } });
    const refused = f.lane.run({ key: 'account', effect: 'read', async work() {
        return { ok: false, error: { code: 'forbidden', message: 'Fixture binding gone', retryable: false } };
    } });
    const next = f.lane.run({ key: 'account', effect: 'read', async work({ markStarted }) {
        expect(markStarted({})).toEqual(success);
        starts.push(f.now()); return success;
    } });
    await f.tick({ ms: 2000 }); checked.release(); await first; await drain();
    expect(starts).toEqual([2000]);
    await f.tick({ ms: 1000 });
    expect(await refused).toMatchObject({ ok: false, error: { code: 'forbidden' } });
    await drain();
    expect(starts).toEqual([2000, 3000]);
    expect(await next).toEqual(success);
});

it('rejects the seventeenth waiter and cancellation immediately frees admission', async () => {
    const f = fixture(), held = gate();
    const one = f.lane.run({ key: 'one', effect: 'read', async work() { await held.promise; return success; } });
    const controllers = Array.from({ length: 16 }, () => new AbortController());
    const waiting = controllers.map(controller => f.lane.run({ key: 'one', effect: 'read', async work() { return success; } }, { signal: controller.signal }));
    expect(await f.lane.run({ key: 'one', effect: 'read', async work() { throw new Error('Overflow ran'); } }))
        .toMatchObject({ ok: false, error: { code: 'limit_exceeded', retryable: true } });
    controllers[0]!.abort();
    expect(await waiting[0]).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    const replacement = new AbortController();
    const accepted = f.lane.run({ key: 'one', effect: 'read', async work() { throw new Error('Cancelled ticket ran'); } }, { signal: replacement.signal });
    replacement.abort();
    expect(await accepted).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    for (const controller of controllers) controller.abort();
    await Promise.all(waiting); held.release(); await one;
});

it('cancels the spacing wait without starting work and retains sequential start spacing', async () => {
    const f = fixture();
    await f.lane.run({ key: 'one', effect: 'read', async work({ markStarted }) { return markStarted({}); } });
    const controller = new AbortController();
    const waiting = f.lane.run({ key: 'one', effect: 'read', async work() { throw new Error('Cancelled spacing ran'); } }, { signal: controller.signal });
    await drain(); controller.abort();
    expect(await waiting).toMatchObject({ ok: false, error: { code: 'cancelled' } });
    let started = false;
    const next = f.lane.run({ key: 'one', effect: 'read', async work() { started = true; return success; } });
    await drain(); expect(started).toBe(false);
    await f.tick({ ms: 1000 }); await next; expect(started).toBe(true);
});

it('caps retained keys at 1024 and removes idle keys after spacing expires', async () => {
    const f = fixture();
    for (let i = 0; i < 1024; i++) await f.lane.run({ key: String(i), effect: 'read', async work({ markStarted }) { return markStarted({}); } });
    expect(await f.lane.run({ key: 'overflow', effect: 'read', async work() { throw new Error('Overflow ran'); } }))
        .toMatchObject({ ok: false, error: { code: 'limit_exceeded' } });
    await f.tick({ ms: 1000 });
    expect(f.timers.size).toBe(0);
    expect(await f.lane.run({ key: 'new', effect: 'read', async work() { return success; } })).toEqual(success);
});

it('keeps cooldown feedback local to a key and monotonic, while writes still run', async () => {
    const f = fixture();
    f.lane.defer({ key: 'one', untilMs: 10000 });
    f.lane.defer({ key: 'one', untilMs: 5000 });
    f.lane.defer({ key: 'one', untilMs: NaN });
    expect(await f.lane.run({ key: 'one', effect: 'read', async work() { throw new Error('Cooldown read ran'); } }))
        .toEqual({ ok: false, error: { code: 'limit_exceeded', retryable: true, retryAfterSeconds: 10, message: 'The ad platform asked OM to wait until 1970-01-01T00:00:10.000Z' } });
    expect(await f.lane.run({ key: 'one', effect: 'write', async work() { return success; } })).toEqual(success);
    expect(await f.lane.run({ key: 'two', effect: 'read', async work() { return success; } })).toEqual(success);
    await f.tick({ ms: 10000 });
    expect(await f.lane.run({ key: 'one', effect: 'read', async work() { return success; } })).toEqual(success);
});

it.each(['10', 'Thu, 01 Jan 1970 00:00:10 GMT'])('honors Retry-After %s on a 429', async header => {
    const f = fixture();
    await f.lane.run({ key: 'one', effect: 'read', async work({ markStarted }) {
        expect(markStarted({})).toEqual(success);
        return { ok: true, value: new Response(null, { status: 429, headers: { 'Retry-After': header } }) };
    } });
    expect(await f.lane.run({ key: 'one', effect: 'read', async work() { throw new Error('Throttled read ran'); } }))
        .toMatchObject({ ok: false, error: { code: 'limit_exceeded', message: expect.stringContaining('00:00:10.000Z') } });
});

it.each(['garbage', '-1', 'NaN', '9'.repeat(129)])('ignores malformed Retry-After %s', async header => {
    const f = fixture();
    await f.lane.run({ key: 'one', effect: 'read', async work({ markStarted }) {
        expect(markStarted({})).toEqual(success);
        return { ok: true, value: new Response(null, { status: 429, headers: { 'Retry-After': header } }) };
    } });
    const next = f.lane.run({ key: 'one', effect: 'read', async work() { return success; } });
    await drain(); await f.tick({ ms: 1000 }); expect(await next).toEqual(success);
});

it('shares weighted quota across callers, isolates keys, and expires the window', async () => {
    const f = fixture();
    const quota = { key: 'one', units: 2, limit: 3, untilMs: 1000 };
    expect(f.lane.reserveQuota(quota)).toBe(true);
    expect(f.lane.reserveQuota(quota)).toBe(false);
    expect(f.lane.reserveQuota({ ...quota, key: 'two' })).toBe(true);
    expect(f.lane.reserveQuota({ ...quota, units: 1 })).toBe(true);
    await f.tick({ ms: 1000 });
    expect(f.lane.reserveQuota({ ...quota, untilMs: 2000 })).toBe(true);
});
