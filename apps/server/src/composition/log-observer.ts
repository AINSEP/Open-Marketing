import type { ClockPort, ObserverPort } from '@open-marketing/contracts';

/** Routine database steps run many times a second, even when idle. Left in, they push every real
 * error out of the rotated log file. Failures and slow calls carry other outcomes and are written. */
const routine = new Set(['started', 'succeeded']);

/** The server's log lines, one JSON object per observed event.
 * @example createLogObserver({ clock, write: ({ text }) => process.stderr.write(text) });
 */
export function createLogObserver({ clock, write }: { clock: ClockPort; write(required: { text: string }): void }): ObserverPort {
    return { observe(event) {
        if (event.operation.startsWith('server.db.') && routine.has(event.outcome)) return;
        write({ text: JSON.stringify({ timestamp: clock.now({}), service: 'om-server', ...event }) + '\n' });
    } };
}
