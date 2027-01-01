import type { ClockPort, ObserverPort } from '@open-marketing/contracts';

/** Routine database steps run many times a second, even when idle. Left in, they push every real
 * error out of the rotated log file. Failures and slow calls carry other outcomes and are written. */
const routine = new Set(['started', 'succeeded']);

/** Outcome words for a failure, and the status of a server error reply. */
const failures = /^(failed|unavailable|invalid|5\d\d$)/;

type ActiveIds = () => { traceId: string; spanId: string } | undefined;

/** The server's log lines, one JSON object per observed event. `traceId` and `spanId` join a line to
 * the timing span running when it was written. Operations and outcomes are fixed words, never data.
 * @example createLogObserver({ clock, write: ({ text }) => process.stdout.write(text) });
 */
export function createLogObserver({ clock, write }: { clock: ClockPort; write(required: { text: string }): void },
    { activeIds }: { activeIds?: ActiveIds } = {}): ObserverPort & { includeMaskedCause: true } {
    return { includeMaskedCause: true, observe(event) {
        if (event.operation.startsWith('server.db.') && routine.has(event.outcome)) return;
        const timestamp = clock.now({});
        write({ text: JSON.stringify({ timestamp, time: new Date(timestamp).toISOString(), level: failures.test(event.outcome) ? 'error' : 'info',
            message: event.operation + ' ' + event.outcome, service: 'om-server', ...event, ...activeIds?.() }) + '\n' });
    } };
}
