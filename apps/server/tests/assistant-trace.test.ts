import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { RunEvent } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createAssistantTrace, type TraceRun } from '../src/composition/assistant-trace.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace' };

function fixture({ ai }: { ai?: TraceRun['ai'] }) {
    let now = 1000;
    const records: Record<string, unknown>[] = [];
    const ends: { outcome: string; failed: boolean; attributes?: Record<string, unknown> }[] = [];
    const sink: AiTraceSink = { record(event) { records.push(event as unknown as Record<string, unknown>); } };
    const trace = createAssistantTrace({ clock: { now: () => now }, exactSecrets: [], onFailure() {}, sink,
        observability: { ...createNoopObservabilityPort({}), trackOperation: () => ({ run: work => work(), end: verdict => { ends.push(verdict as typeof ends[number]); } }) },
        reporter: {
            describe() { throw new Error('Unexpected refusal display'); },
            record() { return { errorId: 'ERR-ABCD-ABCD-ABCD-ABCD' }; },
            operationAttributes: ({ attributes }) => attributes,
        } });
    const run = trace.start({ runId: 'run', context, conversationId: 'chat', prompt: 'fixture', bearer: 'fixture-bearer', ...(ai ? { ai } : {}) });
    let sequence = 0;
    function observe({ after, kind, payload }: { after: number; kind: RunEvent['kind']; payload: unknown }) {
        now += after;
        sequence += 1;
        run.observe({ protocolVersion: 1, eventId: 'event-' + sequence, sequence, kind, runId: 'run', correlationId: context.correlationId,
            traceId: context.traceId, payload: payload as RunEvent['payload'] });
    }
    const of = ({ kind }: { kind: string }) => records.filter(record => record.kind === kind);
    return { observe, of, ends, run };
}

it('dates the record and the first reply from admission and names the chosen AI', () => {
    const f = fixture({ ai: { provider: 'anthropic', model: 'fixture-model', cli: 'claude' } });
    f.observe({ after: 40, kind: 'delta', payload: { text: 'Hello' } });
    f.observe({ after: 10, kind: 'ended', payload: {} });
    expect(f.of({ kind: 'run_started' })).toEqual([expect.objectContaining({ at: 1000, provider: 'anthropic', model: 'fixture-model', tags: ['cli:claude'] })]);
    expect(f.of({ kind: 'run_finished' })).toEqual([expect.objectContaining({ at: 1050 })]);
    expect(f.of({ kind: 'model_turn' })).toEqual([expect.objectContaining({ ttftMs: 40, stopReason: 'stop', usage: null })]);
});

it('records a CLI model, each reported token count, retries and both waits', () => {
    const f = fixture({ ai: { provider: 'anthropic', cli: 'claude' } });
    f.observe({ after: 25, kind: 'started', payload: {} });
    const call = { type: 'tool_result', operationId: 'operation' };
    f.observe({ after: 5, kind: 'tool_result', payload: { ...call, result: { status: 'pending' } } });
    f.observe({ after: 300, kind: 'tool_result', payload: { ...call, result: { status: 'completed' } } });
    f.observe({ after: 5, kind: 'ended', payload: { usage: { inputTokens: 12, outputTokens: 3, reasoningTokens: 2 },
        cliRun: { model: 'fixture-concrete', retries: 1 } } });
    expect(f.of({ kind: 'model_turn' }).at(-1)).toMatchObject({ model: 'fixture-concrete', stopReason: 'stop',
        usage: { inputTokens: 12, outputTokens: 3, reasoningTokens: 2, cacheReadTokens: null, cacheWriteTokens: null } });
    expect(f.ends).toEqual([{ outcome: 'succeeded', failed: false, attributes: { 'om.ai.provider': 'anthropic', 'om.ai.model': 'fixture-concrete',
        'om.ai.cli': 'claude', 'om.ai.retries': 1, 'om.queue_wait_ms': 25, 'om.approval_wait_ms': 300 } }]);
});

it('leaves out what was never reported or waited for', () => {
    const f = fixture({});
    f.observe({ after: 5, kind: 'ended', payload: {} });
    expect(f.of({ kind: 'run_started' })).toHaveLength(1);
    expect(f.ends).toEqual([{ outcome: 'succeeded', failed: false, attributes: {} }]);
});

it('keeps the counts of a failed run in the turn that carries its error', () => {
    const f = fixture({ ai: { provider: 'openai', cli: 'codex' } });
    f.observe({ after: 5, kind: 'error', payload: { code: 'unavailable', category: 'cli_failed', usage: { inputTokens: 7 } } });
    expect(f.of({ kind: 'model_turn' })).toEqual([expect.objectContaining({ error: 'model_error', usage: expect.objectContaining({ inputTokens: 7, outputTokens: null }) })]);
});
