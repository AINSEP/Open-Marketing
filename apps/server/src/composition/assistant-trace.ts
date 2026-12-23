import { z } from 'zod';
import { createAiTraceRecorder, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { endOnce, startOperation, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { assistantFailureDetailMaxChars, cliFailureSchema, modelFailureSchema, toolRequestedPayloadSchema, toolResultPayloadSchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, RunEvent } from '@open-marketing/contracts';
import type { ModelTrace } from '../inbound/model.js';
import { redactFailureText } from '../failure-detail.js';
import { runSpanAttributes } from './work-trace.js';

const operation = 'server.assistant.run';
const deltaPayload = z.object({ text: z.string() });

export interface TraceRun {
    runId: string; context: CallContext; conversationId: string; prompt: string; bearer: string;
}
interface Dependencies {
    sink: AiTraceSink; observability: ObservabilityPort; reporter: ErrorReporter; clock: ClockPort;
    exactSecrets: string[]; onFailure(required: { error: unknown }): void;
    /** Record error codes without their message text, which can repeat what the person typed. */
    codesOnly?: boolean;
}

function traceToolRequest({ payload }: { payload: RunEvent['payload'] }) {
    const parsed = toolRequestedPayloadSchema.safeParse(payload);
    if (!parsed.success) return;
    const { operationId, name, input } = parsed.data.call;
    return { type: 'tool_use', id: operationId, name, input };
}

function traceToolResult({ payload }: { payload: RunEvent['payload'] }) {
    const parsed = toolResultPayloadSchema.safeParse(payload);
    if (!parsed.success || parsed.data.result.status === 'pending') return;
    const { operationId, result } = parsed.data;
    return { type: 'tool_result', toolUseId: operationId, content: JSON.stringify(result), isError: result.status !== 'completed' };
}

/** The reason a tool call failed, for the errors store. Refusals and interruptions are not faults. */
function failedToolCall({ kind, payload }: RunEvent, { codesOnly = false }: { codesOnly?: boolean }): Error | undefined {
    if (kind !== 'tool_result') return;
    const result = toolResultPayloadSchema.safeParse(payload).data?.result;
    if (result?.status === 'failed') return new Error(codesOnly ? result.error.code : result.error.code + ': ' + result.error.message);
}

/** Use the server's validated run events so the sandbox never needs filesystem access. */
function assistantSignal({ kind, payload }: RunEvent) {
    switch (kind) {
        case 'tool_requested': return traceToolRequest({ payload });
        case 'tool_result': return traceToolResult({ payload });
        case 'delta': return { type: 'text_delta', delta: deltaPayload.parse(payload).text };
        case 'ended': return { type: 'end', reason: 'stop' };
        default: return undefined;
    }
}

function runOutcome({ kind }: RunEvent) {
    switch (kind) {
        case 'ended': return 'succeeded';
        case 'cancelled': return 'cancelled';
        case 'error': return 'failed';
        default: return undefined;
    }
}

/** Run diagnostics work with or without a configured trace sink. Only redacted text is retained. */
export function createRunFailure({ exactSecrets, trace }: {
    exactSecrets: readonly string[]; trace?: Pick<ModelTrace, 'requesting' | 'usage'>;
}) {
    const secrets = [...exactSecrets];
    let firstModelDetail: string | undefined;
    const modelTrace: ModelTrace = {
        requesting(input) {
            if (!secrets.includes(input.apiKey)) secrets.push(input.apiKey);
            trace?.requesting(input);
        },
        usage(input) { trace?.usage(input); },
        failed({ error }) {
            const status = error.status === undefined ? '' : ' (HTTP ' + error.status + ')';
            const detail = redactFailureText({ text: error.vendorMessage, exactSecrets: secrets,
                maxChars: assistantFailureDetailMaxChars - status.length }) + status;
            if (detail) firstModelDetail ??= detail.trim();
        },
    };
    return {
        modelTrace,
        event({ event }: { event: RunEvent }): RunEvent {
            if (event.kind !== 'error') return event;
            const payload = terminalFailure({ payload: event.payload });
            if (!payload) return event;
            const { detail, ...rest } = payload;
            const safe = firstModelDetail || redactFailureText({ text: detail, exactSecrets: secrets });
            return { ...event, payload: safe ? { ...rest, detail: safe } : rest };
        },
    };
}

function terminalFailure({ payload }: { payload: RunEvent['payload'] }) {
    return cliFailureSchema.safeParse(payload).data ?? modelFailureSchema.safeParse(payload).data;
}

/** Own one Jini recorder and one incident receipt per admitted run. */
function startAssistantTrace(required: Dependencies & TraceRun) {
    const exactSecrets = [...required.exactSecrets, required.bearer];
    const identity = runSpanAttributes(required.context);
    const attributes = () => required.reporter.operationAttributes?.({ attributes: identity }, { exactSecrets });
    const tracker = startOperation({ observability: required.observability, name: operation, attributes: attributes() }, { exactSecrets });
    const traceId = tracker.traceIds?.()?.traceId;
    let recorder: ReturnType<typeof createAiTraceRecorder> | undefined;
    let incidentId: string | undefined;
    function open({ model, provider }: { model?: string; provider?: string } = {}) {
        if (recorder) return recorder;
        recorder = createAiTraceRecorder({ sink: required.sink, runId: required.runId, agentId: 'om' }, {
            traceId, model, provider, sessionId: required.conversationId, exactSecrets,
            now: () => required.clock.now({}), onSinkError: error => required.onFailure({ error }),
        });
        recorder.start({ input: required.prompt });
        return recorder;
    }
    const modelTrace: Pick<ModelTrace, 'requesting' | 'usage'> = {
        requesting({ model, provider, apiKey }) {
            if (!exactSecrets.includes(apiKey)) exactSecrets.push(apiKey);
            open({ model, provider }).observe({ type: 'status', label: 'requesting', model });
        },
        usage({ usage }) { recorder?.observe({ type: 'usage', usage }); },
    };
    return {
        modelTrace,
        attributes,
        run<T>({ work }: { work: () => Promise<T> }): Promise<T> {
            if (traceId !== undefined && required.observability.activeTraceIds?.()?.traceId === traceId) return work();
            return tracker.run(work);
        },
        incident({ kind, payload }: RunEvent) {
            if (kind !== 'error') return;
            return incidentId ??= required.reporter.record({
                error: new Error(required.codesOnly ? 'Assistant run failed' : terminalFailure({ payload })?.detail ?? 'Assistant run interrupted'), step: 'Run assistant', operation, tracker,
            }, { exactSecrets }).errorId;
        },
        observe(event: RunEvent) {
            const signal = assistantSignal(event);
            if (signal) open().observe(signal);
            const failed = failedToolCall(event, required);
            if (failed) required.reporter.record({ error: failed, step: 'Call tool', operation: 'om.tools.invoke', tracker }, { exactSecrets });
            const outcome = runOutcome(event);
            if (!outcome) return;
            const ai = open();
            if (outcome === 'failed') ai.observe({ type: 'error',
                message: terminalFailure(event)?.detail ?? 'Assistant run interrupted', code: 'unavailable' });
            ai.finish({ outcome });
            endOnce({ tracker, verdict: { outcome, failed: outcome === 'failed' } });
        },
    };
}

export function createAssistantTrace(required: Dependencies) {
    return { start: (run: TraceRun) => startAssistantTrace({ ...required, ...run }) };
}
export type AssistantTraceHost = ReturnType<typeof createAssistantTrace>;
