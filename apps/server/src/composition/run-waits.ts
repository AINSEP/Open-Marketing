import { z } from 'zod';
import type { ClockPort, RunEvent } from '@open-marketing/contracts';

/** A tool step waiting for approval says `pending`; any later step for the same call ends the wait. */
const toolStep = z.object({ operationId: z.string(), result: z.object({ status: z.string() }).optional() });
const lastKinds: ReadonlySet<RunEvent['kind']> = new Set(['ended', 'error', 'cancelled']);

/**
 * How long one run waited: from admission until it started, and on the person's approval.
 * A wait that never happened stays absent. Overlapping approvals are counted once.
 */
export function createRunWaits({ clock }: { clock: ClockPort }) {
    const admittedAt = clock.now({});
    const waiting = new Set<string>();
    let queued: number | undefined;
    let approval: number | undefined;
    let waitingSince = 0;
    function settle(): void { approval = (approval ?? 0) + clock.now({}) - waitingSince; }
    function toolResult({ payload }: { payload: RunEvent['payload'] }): void {
        const step = toolStep.safeParse(payload).data;
        if (!step) return;
        if (step.result?.status === 'pending') {
            if (!waiting.size) waitingSince = clock.now({});
            waiting.add(step.operationId);
        } else if (waiting.delete(step.operationId) && !waiting.size) settle();
    }
    return {
        observe({ kind, payload }: RunEvent): void {
            if (kind === 'started') queued ??= clock.now({}) - admittedAt;
            if (kind === 'tool_result') toolResult({ payload });
            if (lastKinds.has(kind) && waiting.size) { waiting.clear(); settle(); }
        },
        read(): { queueMs?: number; approvalMs?: number } { return { queueMs: queued, approvalMs: approval }; },
    };
}
