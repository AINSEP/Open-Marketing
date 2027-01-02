import { z } from 'zod';
import { createAiTraceRecorder, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { endOnce, startOperation, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { assistantFailureDetailMaxChars, cliFailureSchema, cliRunSchema, modelFailureSchema, reportedUsageSchema, toolRequestedPayloadSchema, toolResultPayloadSchema } from '@open-marketing/contracts';
import type { CallContext, CliRunReport, ClockPort, ReportedUsage, RunEvent } from '@open-marketing/contracts';
import type { ModelTrace } from '../inbound/model.js';
import { redactFailureText } from '../failure-detail.js';
import { helperInterrupted, helperInterruptedSchema } from '../assistant-helper-status.js';
import type { RunAi } from '../runs.js';
import { createRunWaits } from './run-waits.js';
import { runSpanAttributes } from './work-trace.js';

const operation = 'server.assistant.run';
const deltaPayload = z.object({ text: z.string() });
const terminalReport = z.object({ usage: reportedUsageSchema.optional(), cliRun: cliRunSchema.optional() });

export interface TraceRun {
    runId: string; context: CallContext; conversationId: string; prompt: string; bearer: string;
    /** Which AI the run was admitted with. */
    ai?: RunAi;
}
interface Dependencies {
    sink: AiTraceSink; observability: ObservabilityPort; reporter: ErrorReporter; clock: ClockPort;
    exactSecrets: string[]; onFailure(required: { error: unknown }): void;
    /** Keeps one step of a CLI's start under the run. */
    recordStage?(required: { name: string; startedAt: number; endedAt: number }): void;
}

function traceToolRequest({ payload }: { payload: RunEvent['payload'] }) {
    const parsed = toolRequestedPayloadSchema.safeParse(payload);
    if (!parsed.success) return;
    const { operationId, name, input } = parsed.data.call;
    return { type: 'tool_use', id: operationId, name, input };
}

/** The tools a run has called, and the reason each failed call gave. */
type ToolNames = Map<string, { name: string; code?: string }>;

/** `errorMessage` is what the trace keeps as the failed call's error row, so it says which tool and why. */
function traceToolResult({ payload, tools }: { payload: RunEvent['payload']; tools: ToolNames }) {
    const parsed = toolResultPayloadSchema.safeParse(payload);
    if (!parsed.success || parsed.data.result.status === 'pending') return;
    const { operationId, result } = parsed.data;
    const tool = tools.get(operationId);
    const reply = { type: 'tool_result', toolUseId: operationId, content: JSON.stringify(result), isError: result.status !== 'completed' };
    if (result.status !== 'failed' || !tool) return reply;
    tool.code = result.error.code;
    return { ...reply, errorMessage: `${tool.name} failed (${result.error.code}): ${result.error.message}` };
}

/** Jini's trace calls most failures `execution`, and groups them all under one title. The tool and its error
 * code keep different failures apart and say why. */
function namedFailures({ sink, tools }: { sink: AiTraceSink; tools: ToolNames }): AiTraceSink {
    return Object.assign(Object.create(sink) as AiTraceSink, { record(event: Parameters<AiTraceSink['record']>[0]) {
        const unnamed = event.kind === 'tool_call' && event.isError && (event.errorClass ?? 'execution') === 'execution';
        // Jini's call id ends with the run event's operation id.
        const tool = unnamed ? tools.get(event.toolCallId.split(':').at(-1) ?? '') : undefined;
        // The sink keeps the class as written; its type lists only Jini's own classes.
        const named = tool?.code ? { ...event, errorClass: `${tool.name}:${tool.code}` } : undefined;
        sink.record((named ?? event) as Parameters<AiTraceSink['record']>[0]);
    } });
}

/** Use the server's validated run events so the sandbox never needs filesystem access. */
function assistantSignal({ event: { kind, payload }, tools }: { event: RunEvent; tools: ToolNames }) {
    switch (kind) {
        case 'tool_requested': {
            const request = traceToolRequest({ payload });
            if (request) tools.set(request.id, { name: request.name });
            return request;
        }
        case 'tool_result': return traceToolResult({ payload, tools });
        case 'delta': return { type: 'text_delta', delta: deltaPayload.parse(payload).text };
        case 'ended': return { type: 'end', reason: 'stop' };
        default: return undefined;
    }
}

function runOutcome({ kind, payload }: Pick<RunEvent, 'kind' | 'payload'>) {
    switch (kind) {
        case 'ended': return 'succeeded';
        case 'cancelled': return 'cancelled';
        // A CLI that was stopped says so in an error event.
        case 'error': return failureCode({ payload }) === 'cancelled' ? 'cancelled' : 'failed';
        default: return undefined;
    }
}

/** Run diagnostics work with or without a configured trace sink. Only redacted text is retained. */
export function createRunFailure({ exactSecrets, trace }: {
    exactSecrets: readonly string[]; trace?: Pick<ModelTrace, 'requesting' | 'usage'>;
}) {
    const secrets = [...exactSecrets];
    let attemptDetail: string | undefined;
    /** The title request runs beside the turn's steps, so its failure says nothing about why the turn failed. */
    const titleTrace: ModelTrace = {
        requesting(input) {
            if (!secrets.includes(input.apiKey)) secrets.push(input.apiKey);
            trace?.requesting(input);
        },
        usage(input) { trace?.usage(input); },
        failed() {},
    };
    const modelTrace: ModelTrace = {
        ...titleTrace,
        requesting(input) {
            attemptDetail = undefined;
            titleTrace.requesting(input);
        },
        failed({ error }) {
            const status = error.status === undefined ? '' : ' (HTTP ' + error.status + ')';
            const detail = redactFailureText({ text: error.vendorMessage, exactSecrets: secrets,
                maxChars: assistantFailureDetailMaxChars - status.length }) + status;
            attemptDetail = detail.trim() || undefined;
        },
    };
    return {
        modelTrace, titleTrace,
        event({ event }: { event: RunEvent }): RunEvent {
            if (event.kind !== 'error') return event;
            const payload = terminalFailure({ payload: event.payload });
            if (!payload) return event;
            const { detail, ...rest } = payload;
            const observed = payload.category === helperInterrupted.category ? undefined : attemptDetail;
            const safe = observed || redactFailureText({ text: detail, exactSecrets: secrets });
            return { ...event, payload: safe ? { ...rest, detail: safe } : rest };
        },
    };
}

function terminalFailure({ payload }: { payload: RunEvent['payload'] }) {
    return cliFailureSchema.safeParse(payload).data ?? modelFailureSchema.safeParse(payload).data ?? helperInterruptedSchema.safeParse(payload).data;
}

const expiredFailure = z.object({ code: z.literal('expired') });

/** The most exact fixed word for why a run ended: a run failure's own code is always `unavailable`. */
function failureCode({ payload }: Pick<RunEvent, 'payload'>): string {
    if (expiredFailure.safeParse(payload).success) return 'expired';
    const failure = terminalFailure({ payload });
    return failure?.category ?? failure?.code ?? 'interrupted';
}

function failureText({ payload }: Pick<RunEvent, 'payload'>): string {
    return expiredFailure.safeParse(payload).success ? 'Assistant run deadline reached' : terminalFailure({ payload })?.detail ?? 'Assistant run interrupted';
}

type Recorder = ReturnType<typeof createAiTraceRecorder>;

const tokenFacts = { inputTokens: 'om.ai.input_tokens', outputTokens: 'om.ai.output_tokens', cacheReadTokens: 'om.ai.cache_read_tokens',
    cacheWriteTokens: 'om.ai.cache_write_tokens', reasoningTokens: 'om.ai.reasoning_tokens' } as const satisfies Record<keyof ReportedUsage, string>;

/** One run's reported token counts, added up over its model requests. A count nobody reported stays absent. */
function createRunTokens() {
    const totals: Record<string, number> = {};
    return {
        add({ usage }: { usage: ReportedUsage }): void {
            for (const field of Object.keys(tokenFacts) as (keyof ReportedUsage)[]) {
                const count = usage[field];
                if (count !== undefined) totals[tokenFacts[field]] = (totals[tokenFacts[field]] ?? 0) + count;
            }
        },
        read: (): Readonly<Record<string, number>> => totals,
    };
}
type RunTokens = ReturnType<typeof createRunTokens>;

/** A CLI reports its model and token counts once, with the end of its turn; model runs report each request. */
function observeTerminal({ recorder, tokens, event }: { recorder: Recorder; tokens: RunTokens; event: RunEvent }): CliRunReport | undefined {
    const { usage, cliRun } = terminalReport.safeParse(event.payload).data ?? {};
    if (cliRun?.model) recorder.observe({ type: 'status', model: cliRun.model });
    if (runOutcome(event) === 'failed') recorder.observe({ type: 'error', message: failureText(event), code: failureCode(event) });
    if (usage && Object.values(usage).some(count => count !== undefined)) {
        // Usage closes a CLI turn, and may be what opens it, so the stop reason travels with it.
        recorder.observe({ type: 'usage', usage, ...(event.kind === 'ended' ? { stopReason: 'stop' } : {}) });
        tokens.add({ usage });
    }
    return cliRun;
}

/** What the run record has no field for goes on the run's span, under the same trace ID. */
function runFacts({ ai, cliRun, tokens, waits }: { ai?: RunAi; cliRun?: CliRunReport; tokens: RunTokens; waits: ReturnType<ReturnType<typeof createRunWaits>['read']> }): Record<string, string | number> {
    const facts = {
        'om.ai.provider': ai?.provider, 'om.ai.model': cliRun?.model ?? ai?.model, 'om.ai.cli': ai?.cli,
        'om.ai.native_event_id': cliRun?.nativeEvent?.eventId, 'om.ai.native_kind': cliRun?.nativeEvent?.kind,
        'om.ai.native_status': cliRun?.nativeEvent?.status, 'om.ai.native_code': cliRun?.nativeEvent?.code ?? undefined,
        'om.ai.native_reason': cliRun?.nativeEvent?.reason,
        'om.ai.retries': cliRun?.retries, 'om.queue_wait_ms': waits.queueMs, 'om.approval_wait_ms': waits.approvalMs,
        ...tokens.read(),
    };
    return Object.fromEntries(Object.entries(facts).filter((fact): fact is [string, string | number] => fact[1] !== undefined));
}

/** Own one Jini recorder and one incident receipt per admitted run. */
function startAssistantTrace(required: Dependencies & TraceRun) {
    const exactSecrets = [...required.exactSecrets, required.bearer];
    const identity = runSpanAttributes(required.context);
    const attributes = () => required.reporter.operationAttributes?.({ attributes: identity }, { exactSecrets });
    const tracker = startOperation({ observability: required.observability, name: operation, attributes: attributes() }, { exactSecrets });
    const traceId = tracker.traceIds?.()?.traceId;
    const waits = createRunWaits({ clock: required.clock });
    const tokens = createRunTokens();
    const tools: ToolNames = new Map();
    const admittedAt = required.clock.now({});
    let recorder: Recorder | undefined;
    let incidentId: string | undefined;
    function open({ model = required.ai?.model, provider = required.ai?.provider }: { model?: string; provider?: string } = {}) {
        if (recorder) return recorder;
        // The record waits for the first event, when every key to mask is known, but is dated from admission.
        let startedAt: number | undefined = admittedAt;
        recorder = createAiTraceRecorder({ sink: namedFailures({ sink: required.sink, tools }), runId: required.runId, agentId: 'om' }, {
            traceId, model, provider, sessionId: required.conversationId, exactSecrets,
            ...(required.ai?.cli ? { tags: ['cli:' + required.ai.cli] } : {}),
            now: () => startedAt ?? required.clock.now({}), onSinkError: error => required.onFailure({ error }),
        });
        recorder.start({ input: required.prompt });
        startedAt = undefined;
        return recorder;
    }
    const modelTrace: Pick<ModelTrace, 'requesting' | 'usage'> = {
        requesting({ model, provider, apiKey }) {
            if (!exactSecrets.includes(apiKey)) exactSecrets.push(apiKey);
            open({ model, provider }).observe({ type: 'status', label: 'requesting', model });
        },
        usage({ usage }) {
            recorder?.observe({ type: 'usage', usage });
            tokens.add({ usage });
        },
    };
    /** Each step lasts from the one before, so the wait ahead of an answer adds up to what was reached when. */
    function recordStages({ stages = [] }: { stages?: CliRunReport['stages'] }): void {
        tracker.run(() => {
            let startedAt = admittedAt;
            for (const { name, at } of stages) {
                const endedAt = Math.max(at, startedAt);
                required.recordStage?.({ name, startedAt, endedAt });
                startedAt = endedAt;
            }
        });
    }
    function close({ outcome, cliRun }: { outcome: NonNullable<ReturnType<typeof runOutcome>>; cliRun?: CliRunReport }): void {
        open().finish({ outcome });
        recordStages({ stages: cliRun?.stages });
        const attributes = required.reporter.operationAttributes?.({ attributes: runFacts({ ai: required.ai, cliRun, tokens, waits: waits.read() }) }, { exactSecrets });
        endOnce({ tracker, verdict: { outcome, failed: outcome === 'failed', ...(attributes ? { attributes } : {}) } });
    }
    return {
        modelTrace,
        attributes,
        run<T>({ work }: { work: () => Promise<T> }): Promise<T> {
            if (traceId !== undefined && required.observability.activeTraceIds?.()?.traceId === traceId) return work();
            return tracker.run(work);
        },
        /** A run somebody stopped is not an incident. */
        incident(event: RunEvent) {
            if (runOutcome(event) !== 'failed') return;
            // The recorder's own stack would group every run failure together; the failure's code keeps them apart.
            return incidentId ??= required.reporter.record({
                error: Object.assign(new Error(failureText(event)), { code: failureCode(event), stack: undefined }), step: 'Run assistant', operation, tracker,
            }, { exactSecrets }).errorId;
        },
        observe(event: RunEvent) {
            waits.observe(event);
            const outcome = runOutcome(event);
            const cliRun = outcome ? observeTerminal({ recorder: open(), tokens, event }) : undefined;
            const signal = assistantSignal({ event, tools });
            if (signal) open().observe(signal);
            if (outcome) close({ outcome, cliRun });
        },
    };
}

export function createAssistantTrace(required: Dependencies) {
    return {
        start: (run: TraceRun) => startAssistantTrace({ ...required, ...run }),
        deadline: (_input: Record<string, never>) => required.reporter.record({
            error: new Error('Assistant run deadline reached'), step: 'Run assistant', operation,
        }, { exactSecrets: required.exactSecrets }).errorId,
    };
}
export type AssistantTraceHost = ReturnType<typeof createAssistantTrace>;
