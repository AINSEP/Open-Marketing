// JINI gap: createHelperProcessSupervisor counts restarts in a fixed window only. It does not forgive earlier crashes once
// the helper has stayed up, and its restart does not say whether the start failed.
export type RestartScheduler = (input: { delayMs: number; run(): Promise<void> }) => () => void;

const backoffMs = [1000, 2000, 4000];
const windowMs = 60_000;
const healthyMs = 30_000;

/** Schedule up to three automatic starts in a rolling minute. The scheduler must defer the callback. */
export function createRestartPolicy({ now, schedule }: { now(): number; schedule: RestartScheduler }) {
    let attempts: number[] = [];
    let healthySince: number | undefined;
    let pending: { cancel(): void } | undefined;

    return {
        healthy() { healthySince = now(); },
        reset() { attempts = []; healthySince = undefined; },
        cancel() {
            const scheduled = pending;
            pending = undefined;
            scheduled?.cancel();
        },
        retry({ run }: { run(): Promise<void> }): boolean {
            const time = now();
            const wasHealthy = healthySince !== undefined && time - healthySince >= healthyMs;
            attempts = wasHealthy ? [] : attempts.filter(at => time - at < windowMs);
            healthySince = undefined;
            const delayMs = backoffMs[attempts.length];
            if (delayMs === undefined) return false;
            const scheduled = { cancel: schedule({ delayMs, async run() {
                if (pending !== scheduled) return;
                pending = undefined;
                attempts.push(now());
                await run();
            } }) };
            pending = scheduled;
            return true;
        },
    };
}
