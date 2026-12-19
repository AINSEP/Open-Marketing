/** In-memory outbound pacing. Never acquire safety's account barrier while this lane is held. */
import { TurnLock } from '@jini-ai/db/kernel';
import type { AppError, CallOptions, ClockPort, Outcome, PluginCapabilityDependencies } from '@open-marketing/contracts';

type Ticket = { start(): Promise<void>; cancel(): void };
type Entry = { lock: TurnLock; active: boolean; pending: Ticket[]; lastStart: number; untilMs: number; cleanup?: AbortController };
/** Owned by one plugin invocation and shared across all its fetches. */
export type EgressAttempt = { reachedWire: boolean; refused: boolean; cooldownUntil?: number; throttled?: boolean };
type LaneCall<T> = { key: string; attempt?: EgressAttempt; effect: 'read' | 'write';
    admit?(required: Record<string, never>): Outcome<void>;
    work(required: { markStarted(required: Record<string, never>): Outcome<void>; observeResponse(required: { response: Response }): void }): Promise<Outcome<T>> };

function refusal(required: { code: AppError['code']; message: string }): { ok: false; error: AppError } {
    return { ok: false, error: { ...required, retryable: required.code === 'limit_exceeded' } };
}

/** Preserve a checked vendor deadline as a standard relative retry hint. */
export function cooldownRefusal(required: { untilMs: number; now: number }): Extract<Outcome<never>, { ok: false }> {
    const { untilMs, now } = required;
    return { ok: false, error: { code: 'limit_exceeded', retryable: true,
        message: 'The ad platform asked OM to wait until ' + new Date(untilMs).toISOString(),
        retryAfterSeconds: Math.max(0, Math.ceil((untilMs - now) / 1000)) } };
}

/** Standard HTTP back-pressure only; accepts delta seconds or an HTTP date.
 * @complexity O(1) time/space, header bounded before parsing; no I/O. */
function retryUntil(required: { response: unknown; now: number }): number | undefined {
    if (!(required.response instanceof Response) || required.response.status !== 429) return undefined;
    const value = required.response.headers.get('Retry-After');
    if (!value || value.length > 128) return undefined;
    const isDate = /^(Mon|Tue|Wed|Thu|Fri|Sat|Sun), \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/.test(value);
    const until = /^\d+$/.test(value) ? required.now + Number(value) * 1000 : isDate ? Date.parse(value) : NaN;
    return Number.isFinite(until) && until > required.now && until <= 8640000000000000 ? until : undefined;
}

/** Per-account FIFO admission with cancellable tickets; TurnLock owns each actual request.
 * One holder + 16 waiting requests, <=1024 retained keys. Idle timing/cooldown state expires via
 * injected wait, so a sequential caller cannot bypass spacing by letting the previous call finish.
 * No timers, clocks, vendor names, disk state, retries or safety lock are constructed here.
 * @complexity O(1024) expiry sweep per new reservation; O(16) cancellation; bounded retained space.
 */
export function createEgressLane(required: { clock: ClockPort; wait: PluginCapabilityDependencies['wait'] }) {
    const entries = new Map<string, Entry>();
    const reports = new Set<string>();
    const quotas = new Map<string, { used: number; untilMs: number }>();
    /** Drops expired quota windows when full; true when the key fits within 1024 retained keys. */
    function quotaRoom(input: { key: string; now: number }): boolean {
        if (quotas.size < 1024) return true;
        for (const [key, quota] of quotas) {
            if (quota.untilMs <= input.now) quotas.delete(key);
        }
        return quotas.has(input.key) || quotas.size < 1024;
    }
    function reserveQuota(input: { key: string; units: number; limit: number; untilMs: number }): boolean {
        const now = required.clock.now({});
        const current = quotas.get(input.key);
        const used = current && current.untilMs > now ? current.used : 0;
        if (used + input.units > input.limit) return false;
        if (!quotaRoom({ key: input.key, now })) return false;
        quotas.set(input.key, { used: used + input.units, untilMs: input.untilMs });
        return true;
    }
    function prune() {
        const now = required.clock.now({});
        for (const [key, entry] of entries) {
            if (!entry.active && entry.pending.length === 0 && Math.max(entry.lastStart + 1000, entry.untilMs) <= now) {
                entry.cleanup?.abort();
                entries.delete(key);
            }
        }
    }
    function cleanup(input: { key: string; entry: Entry }) {
        const { key, entry } = input;
        entry.cleanup?.abort();
        if (entry.active || entry.pending.length) return;
        const milliseconds = Math.max(entry.lastStart + 1000, entry.untilMs) - required.clock.now({});
        if (milliseconds <= 0) { entries.delete(key); return; }
        const controller = new AbortController();
        entry.cleanup = controller;
        void required.wait({ milliseconds }, { signal: controller.signal }).then(result => {
            if (result.ok && !controller.signal.aborted) prune();
        }).catch(() => { /* Next reservation also sweeps expired entries. */ });
    }
    function reserve(input: { key: string }): Outcome<Entry> {
        prune();
        const existing = entries.get(input.key);
        if (!existing && entries.size >= 1024) return refusal({ code: 'limit_exceeded', message: 'Outbound lane capacity reached' });
        const entry = existing ?? { lock: new TurnLock(), active: false, pending: [], lastStart: -Infinity, untilMs: 0 };
        if (entry.pending.length >= 16) return refusal({ code: 'limit_exceeded', message: 'Outbound lane waiters exceeded' });
        entry.cleanup?.abort();
        entries.set(input.key, entry);
        return { ok: true, value: entry };
    }
    function recordCooldown(input: { entry: Entry; untilMs: number; attempt?: EgressAttempt }): void {
        const { entry } = input;
        entry.untilMs = Math.max(entry.untilMs, input.untilMs);
        if (input.attempt) input.attempt.cooldownUntil = Math.max(input.attempt.cooldownUntil ?? 0, Math.ceil(entry.untilMs));
    }
    function cooldown(input: { entry: Entry; effect: 'read' | 'write'; attempt?: EgressAttempt }): Outcome<void> {
        if (input.effect === 'read' && input.entry.untilMs > required.clock.now({})) {
            if (input.attempt) Object.assign(input.attempt, { refused: true, cooldownUntil: Math.ceil(input.entry.untilMs) });
            return cooldownRefusal({ untilMs: input.entry.untilMs, now: required.clock.now({}) });
        }
        return { ok: true, value: undefined };
    }
    async function perform<T>(input: LaneCall<T> & { entry: Entry }, options?: CallOptions): Promise<Outcome<T>> {
        const { entry } = input;
        function observeResponse(reply: { response: unknown }) {
            if (input.effect === 'read' && input.attempt && reply.response instanceof Response && reply.response.status === 429)
                input.attempt.throttled = true;
            const untilMs = retryUntil({ response: reply.response, now: required.clock.now({}) });
            if (untilMs !== undefined) recordCooldown({ ...input, untilMs });
        }
        await entry.lock.acquire('exclusive');
        try {
            const milliseconds = entry.lastStart + 1000 - required.clock.now({});
            if (milliseconds > 0) {
                const waited = await required.wait({ milliseconds }, options);
                if (!waited.ok) return waited;
            }
            if (options?.signal?.aborted) return refusal({ code: 'cancelled', message: 'Outbound request cancelled' });
            const allowed = cooldown(input);
            if (!allowed.ok) return allowed;
            const result = await input.work({ markStarted() {
                const allowed = cooldown(input);
                if (!allowed.ok) return allowed;
                return startRequest(input);
            }, observeResponse });
            if (result.ok) observeResponse({ response: result.value });
            return result;
        } finally { entry.lock.release('exclusive'); }
    }
    function startRequest(input: LaneCall<unknown> & { entry: Entry }): Outcome<void> {
        const admitted = input.admit?.({});
        if (admitted && !admitted.ok) return admitted;
        input.entry.lastStart = required.clock.now({});
        if (input.attempt) input.attempt.reachedWire = true;
        return { ok: true, value: undefined };
    }
    function startNext(input: { key: string; entry: Entry }) {
        const ticket = input.entry.pending.shift();
        if (!ticket) { input.entry.active = false; cleanup(input); return; }
        input.entry.active = true;
        void ticket.start();
    }
    return {
        reserveQuota,
        /** A multi-request report owns one slot through completion while each fetch stays paced. */
        async runReport<T>(input: { key: string; attempt?: EgressAttempt; work(): Promise<Outcome<T>> }): Promise<Outcome<T>> {
            if (reports.has(input.key) || reports.size >= 1024) {
                if (input.attempt) input.attempt.refused = true;
                return refusal({ code: 'limit_exceeded', message: 'Outbound report capacity reached' });
            }
            reports.add(input.key);
            try { return await input.work(); }
            finally { reports.delete(input.key); }
        },
        /** Monotonic call-local feedback; invalid values cannot erase pressure or create keys. */
        defer(input: { key: string; untilMs: number; attempt?: EgressAttempt }): void {
            if (!Number.isFinite(input.untilMs) || input.untilMs < 0 || input.untilMs > 8640000000000000) return;
            const existing = entries.get(input.key);
            const reserved = existing ? { ok: true as const, value: existing } : reserve(input);
            if (!reserved.ok) return;
            const entry = reserved.value;
            recordCooldown({ ...input, entry });
            cleanup({ ...input, entry });
        },
        /** Typed admission/cancellation failures occur before work; a thrown work effect still rejects. */
        async run<T>(input: LaneCall<T>, options?: CallOptions): Promise<Outcome<T>> {
            if (options?.signal?.aborted) return refusal({ code: 'cancelled', message: 'Outbound request cancelled' });
            const current = entries.get(input.key);
            if (current) {
                const allowed = cooldown({ ...input, entry: current });
                if (!allowed.ok) return allowed;
            }
            const reserved = reserve(input);
            if (!reserved.ok) {
                if (input.attempt) input.attempt.refused = true;
                return reserved;
            }
            const entry = reserved.value;
            return new Promise<Outcome<T>>((resolve, reject) => {
                const ticket: Ticket = {
                    cancel() {
                        const index = entry.pending.indexOf(ticket);
                        if (index < 0) return;
                        entry.pending.splice(index, 1);
                        options?.signal?.removeEventListener('abort', ticket.cancel);
                        resolve(refusal({ code: 'cancelled', message: 'Outbound request cancelled' }));
                        cleanup({ key: input.key, entry });
                    },
                    async start() {
                        options?.signal?.removeEventListener('abort', ticket.cancel);
                        try { resolve(await perform({ ...input, entry }, options)); }
                        catch (error) { reject(error); }
                        finally { startNext({ key: input.key, entry }); }
                    },
                };
                entry.pending.push(ticket);
                options?.signal?.addEventListener('abort', ticket.cancel, { once: true });
                if (!entry.active) startNext({ key: input.key, entry });
            });
        },
    };
}
