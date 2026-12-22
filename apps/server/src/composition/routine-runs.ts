import { createHash } from 'node:crypto';
import type { RoutineJobHandler } from '@jini-ai/daemon';
import { approvalPayloadSchema, type CallContext, type ClockPort, type ConfirmationCard, type IdPort, type RunEvent, type UnitOfWork } from '@open-marketing/contracts';
import { appendAlerts } from '../alerts/index.js';
import type { OwnerRunPort } from '../ports.js';
import { runDeadlineMs } from '../run-limits.js';

type Result = { status: 'succeeded' | 'failed'; text?: string; summary?: string; error?: string; errorCode?: string };
type JobStart = { routine: { id: string; name: string }; runId: string; input: unknown; catchUp: boolean; slotAt: number | null; signal: AbortSignal };
type AgentRunInput = { prompt: string; notifyWhen: 'always' | 'judged' };
// Jini reads this verdict but does not ask the model for it.
const verdictRequest = '\n\nEnd your reply with only a JSON object {"notify": boolean, "text": string}: whether the owner needs to hear about this, and what to tell them.';
/** Mirrors the Jini handler factory's starter. */
export type StartAgentRun = (context: JobStart) => { refs?: Record<string, string>; completion: Promise<Result> };
type Deps = { runs: OwnerRunPort; context: CallContext; unit: UnitOfWork; clock: ClockPort; ids: IdPort };
type Transcript = { status: string; text: string; cards: Map<string, ConfirmationCard>; settled: Map<string, string> };
type Delivery = { conversationId?: string; late: boolean };

const pollMs = 1_000;

/** One key per occurrence, shared with the delivery port so each scheduled run raises one notice. */
export function routineNoticeKey({ runId }: { runId: string }): string {
    return createHash('sha256').update(JSON.stringify(['routine', runId])).digest('hex');
}

/** Recurring assistant runs over the same run path a chat uses. An approval card is never answered here:
 * it expires with the run and the owner is told the action was not done.
 * @example const runs = createRoutineRuns({ runs: owner, context, unit, clock, ids }); runs.start(jobContext);
 * @complexity O(run events) per run; polls only while a run is active.
 */
export function createRoutineRuns(required: Deps) {
    const active = new Set<string>();
    const inflight = new Set<Promise<Result>>();
    const windows = new Map<string, { from: number; to: number }>();
    const deliveries = new Map<string, Delivery>();
    const now = () => required.clock.now({});

    async function notice(input: { job: JobStart; body: string; conversationId?: string }): Promise<void> {
        const title = input.job.routine.name.slice(0, 200) || 'Scheduled run';
        const appended = await appendAlerts({ context: required.context, unit: required.unit, clock: required.clock, ids: required.ids,
            candidates: [{ kind: 'reminder', dedupKey: routineNoticeKey(input.job), title, body: input.body.slice(0, 4000),
                ...(input.conversationId ? { conversationId: input.conversationId } : {}) }] });
        if (!appended.ok) throw new Error(appended.error.message);
    }

    async function perform(job: JobStart): Promise<Result> {
        const late = job.catchUp ? 'This ran late because the app was closed or asleep.\n' : '';
        const context = { ...required.context, correlationId: required.ids.next({}), traceId: required.ids.next({}) };
        const input = job.input as AgentRunInput;
        const prompt = input.notifyWhen === 'judged' ? input.prompt + verdictRequest : input.prompt;
        const started = await required.runs.start({ context, prompt });
        if (!started.ok) {
            await notice({ job, body: late + 'NOT done: the assistant could not start. ' + started.error.message });
            return failed({ code: 'ROUTINE_RUN_NOT_STARTED', message: started.error.message });
        }
        const { runId, conversationId } = started.value;
        deliveries.set(job.runId, { conversationId, late: job.catchUp });
        active.add(runId);
        try {
            const transcript = await follow({ runs: required.runs, context, runId, signal: job.signal });
            const missed = notDone(transcript);
            if (missed) await notice({ job, conversationId, body: late + missed + (transcript.text ? '\n\n' + transcript.text : '') });
            if (transcript.status === 'completed') return { status: 'succeeded', text: transcript.text };
            return failed({ code: 'ROUTINE_RUN_NOT_COMPLETED', message: 'The assistant run ' + transcript.status + '.' });
        } finally { active.delete(runId); }
    }

    /** A turn that came due while the previous one was still going is dropped, not queued. */
    function overlapped(job: JobStart): boolean {
        const last = windows.get(job.routine.id);
        return job.slotAt !== null && !!last && job.slotAt > last.from && job.slotAt <= last.to;
    }

    const start: StartAgentRun = job => {
        if (overlapped(job)) return { completion: Promise.resolve(failed({ code: 'ROUTINE_STILL_RUNNING', message: 'Skipped: the previous run was still going.' })) };
        const from = now();
        const completion = perform(job).finally(() => {
            windows.set(job.routine.id, { from, to: now() });
            inflight.delete(completion);
        });
        inflight.add(completion);
        return { completion };
    };

    return {
        start,
        delivery: ({ runId }: { runId: string }) => deliveries.get(runId),
        isScheduledRun: ({ runId }: { runId?: string }) => !!runId && active.has(runId),
        async settled(_required: Record<string, never>) { await Promise.allSettled(inflight); },
    };
}

/** The Jini agent-run handler with OM's run deadline, which covers a card waiting to expire. */
export function agentRunHandler(required: { create(input: { startRun: StartAgentRun }): RoutineJobHandler; startRun: StartAgentRun }): RoutineJobHandler {
    const handler = required.create({ startRun: required.startRun });
    return { ...handler, defaultLimits: { ...handler.defaultLimits, timeMs: runDeadlineMs } };
}

function failed({ code, message }: { code: string; message: string }): Result {
    return { status: 'failed', errorCode: code, error: code + ': ' + message };
}

async function follow(required: { runs: OwnerRunPort; context: CallContext; runId: string; signal: AbortSignal }): Promise<Transcript> {
    const transcript: Transcript = { status: 'running', text: '', cards: new Map(), settled: new Map() };
    let after = 0;
    for (;;) {
        if (required.signal.aborted) {
            await required.runs.cancel({ context: required.context, runId: required.runId });
            return { ...transcript, status: 'cancelled' };
        }
        const page = await required.runs.events({ context: required.context, runId: required.runId, after });
        if (!page.ok) return { ...transcript, status: 'interrupted' };
        for (const event of page.value.events) collect({ transcript, event });
        after = page.value.events.at(-1)?.sequence ?? after;
        const more = page.value.events.length > 0;
        if (page.value.status !== 'running' && !more) return { ...transcript, status: page.value.status };
        if (!more) await pause({ signal: required.signal });
    }
}

function collect({ transcript, event }: { transcript: Transcript; event: RunEvent }): void {
    if (event.kind === 'delta') {
        transcript.text += (event.payload as { text?: string }).text ?? '';
        return;
    }
    const approval = approvalPayloadSchema.safeParse(event.payload);
    if (!approval.success) return;
    if (approval.data.type === 'confirmation') transcript.cards.set(approval.data.card.cardId, approval.data.card);
    else transcript.settled.set(approval.data.cardId, approval.data.status);
}

/** What the owner must be told the run did not do, or undefined when nothing was left undone. */
function notDone(transcript: Transcript): string | undefined {
    const waiting = [...transcript.cards.values()].filter(card => transcript.settled.get(card.cardId) !== 'completed');
    if (waiting.length) return 'NOT done, because nobody approved it: ' + waiting.map(describeCard).join('; ') + '. Open the chat to ask for it again.';
    if (transcript.status !== 'completed') return 'NOT done: the assistant run did not finish. Open the chat to ask for it again.';
    return undefined;
}

function describeCard(card: ConfirmationCard): string {
    return card.reviewTitle ?? String(card.arguments.tool ?? card.classification);
}

function pause({ signal }: { signal: AbortSignal }): Promise<void> {
    return new Promise(resolve => {
        const done = () => { clearTimeout(timer); signal.removeEventListener('abort', done); resolve(); };
        const timer = setTimeout(done, pollMs);
        signal.addEventListener('abort', done, { once: true });
    });
}
