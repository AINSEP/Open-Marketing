import { z } from 'zod';
import { createAiTraceRecorder, type AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import type { ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { endOnce, startOperation, type ErrorReporter } from '@jini-ai/core/errors/reporter';
import { toolRequestedPayloadSchema, toolResultPayloadSchema } from '@open-marketing/contracts';
import type { CallContext, ClockPort, RunEvent } from '@open-marketing/contracts';
import type { ModelTrace } from '../inbound/model.js';
import { runSpanAttributes } from './work-trace.js';

const operation = 'server.assistant.run';
const deltaPayload = z.object({ text: z.string() });

interface TraceRun {
    runId: string; context: CallContext; conversationId: string; prompt: string; bearer: string;
}
interface Dependencies {
    sink: AiTraceSink; observability: ObservabilityPort; reporter: ErrorReporter; clock: ClockPort;
    exactSecrets: string[]; onFailure(required: { error: unknown }): void;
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

/** Own one Jini recorder and one incident receipt per admitted run. */
function startAssistantTrace(required: Dependencies & TraceRun) {
    const exactSecrets = [...required.exactSecrets, required.bearer];
    const identity = runSpanAttributes(required.context);
    const attributes = () => required.reporter.operationAttributes?.({ attributes: identity }, { exactSecrets });
    const tracker = startOperation({ observability: required.observability, name: operation, attributes: attributes() }, { exactSecrets });
    const traceId = tracker.traceIds?.()?.traceId;
    let recorder: ReturnType<typeof createAiTraceRecorder> | undefined;
    let modelError: unknown;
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
    const modelTrace: ModelTrace = {
        requesting({ model, provider, apiKey }) {
            modelError = undefined;
            if (!exactSecrets.includes(apiKey)) exactSecrets.push(apiKey);
            open({ model, provider }).observe({ type: 'status', label: 'requesting', model });
        },
        usage({ usage }) { recorder?.observe({ type: 'usage', usage }); },
        failed({ error }) { modelError = error; },
    };
    return {
        modelTrace,
        attributes,
        run<T>({ work }: { work: () => Promise<T> }): Promise<T> {
            if (traceId !== undefined && required.observability.activeTraceIds?.()?.traceId === traceId) return work();
            return tracker.run(work);
        },
        incident({ kind }: RunEvent) {
            if (kind !== 'error') return;
            return incidentId ??= required.reporter.record({
                error: modelError ?? new Error('Assistant run interrupted'), step: 'Run assistant', operation, tracker,
            }, { exactSecrets }).errorId;
        },
        observe(event: RunEvent) {
            const signal = assistantSignal(event);
            if (signal) open().observe(signal);
            const outcome = runOutcome(event);
            if (!outcome) return;
            const ai = open();
            if (outcome === 'failed') ai.observe({ type: 'error', message: 'Assistant run interrupted', code: 'unavailable' });
            ai.finish({ outcome });
            endOnce({ tracker, verdict: { outcome, failed: outcome === 'failed' } });
        },
    };
}

export function createAssistantTrace(required: Dependencies) {
    return { start: (run: TraceRun) => startAssistantTrace({ ...required, ...run }) };
}
export type AssistantTraceHost = ReturnType<typeof createAssistantTrace>;
