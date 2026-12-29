import type { CallContext, ClockPort, IdPort, UnitOfWork } from '@open-marketing/contracts';
import type { Schedule } from '../composition/storage-preference.js';
import type { TraceReader } from '../observability/reader.js';
import { appendAlerts } from './store.js';

export const failureNoticePeriodMs = 15 * 60_000;
const baselinePeriods = 96;

type Input = { context: CallContext; clock: ClockPort; ids: IdPort; unit: UnitOfWork;
    countFailures: TraceReader['failureCounts'] };

export async function evaluateFailureNotices(required: Input) {
    // The completed period has a stable key even if the process restarts or retries the check.
    const period = Math.floor(required.clock.now({}) / failureNoticePeriodMs);
    const end = period * failureNoticePeriodMs;
    const recent = end - failureNoticePeriodMs;
    const counts = required.countFailures({ start: recent - baselinePeriods * failureNoticePeriodMs, recent, end });
    if (!counts || counts.recent < 10 || counts.recent <= 4 * counts.baseline / baselinePeriods) return;
    await appendAlerts({ ...required, candidates: [{ kind: 'failure_burst', dedupKey: 'failure-burst-' + period }] });
}

export function startFailureNotices(required: Input & { schedule: Schedule; enabled(): Promise<boolean> }) {
    let stopped = false;
    let pending: Promise<void> | undefined;
    let cancel: () => void;
    function schedule() {
        cancel = required.schedule({ delayMs: 60_000, callback: tick });
    }
    function tick() {
        pending = check().catch(() => { /* Notice evaluation must not stop the local server. */ })
            .finally(() => { if (!stopped) schedule(); });
    }
    async function check() {
        if (await required.enabled() && !stopped) await evaluateFailureNotices(required);
    }
    schedule();
    return async () => { stopped = true; cancel(); await pending; };
}
