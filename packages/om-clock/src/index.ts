// JINI gap: Clock exposes nowMs() and has no epoch validator or rewindable fake with OM's mutation guards.
/** Supplies UTC epoch milliseconds; consumers must not infer elapsed monotonic time. */
export interface Clock {
    now(required: Record<string, never>): number;
}
/** An invalid time or delta supplied to the clock. */
export class ClockRangeError extends RangeError {
    readonly code = 'invalid_input';

    constructor({ message }: { message: string }) {
        super(message);
        this.name = 'ClockRangeError';
    }
}

/** Reject invalid epoch values. @complexity O(1) time/space. */
export function assertEpochMilliseconds({ value }: { value: number }): void {
    if (!Number.isSafeInteger(value) || value < 0)
        throw new ClockRangeError({ message: 'Time must be nonnegative safe integer epoch milliseconds' });
}
/** Controllable clock for deterministic tests; set may rewind explicitly. */
export interface FakeClock extends Clock {
    set(required: {
        value: number;
    }): void;
    advance(required: {
        milliseconds: number;
    }): void;
}
/** Create an isolated clock. Invalid times/deltas throw before mutation.
 * @complexity O(1) time/space for construction and operations.
 */
export function createFakeClock({ initial }: {
    initial: number;
}): FakeClock {
    assertEpochMilliseconds({ value: initial });
    let current = initial === 0 ? 0 : initial;
    return Object.freeze({
        now: () => current,
        set({ value }: {
            value: number;
        }): void {
            assertEpochMilliseconds({ value: value });
            current = value === 0 ? 0 : value;
        },
        advance({ milliseconds }: {
            milliseconds: number;
        }): void {
            if (!Number.isSafeInteger(milliseconds) || milliseconds < 0)
                throw new ClockRangeError({ message: 'Clock advance requires a nonnegative safe integer millisecond delta' });
            const next = current + milliseconds;
            if (!Number.isSafeInteger(next))
                throw new ClockRangeError({ message: 'Clock advance would exceed the maximum safe epoch milliseconds' });
            current = next;
        },
    });
}
