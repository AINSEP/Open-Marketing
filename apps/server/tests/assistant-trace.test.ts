import type { AiTraceSink } from '@jini-ai/core/contracts/ai-trace';
import { createNoopObservabilityPort } from '@jini-ai/core/contracts/observability';
import type { RunEvent } from '@open-marketing/contracts';
import { expect, it } from 'vitest';
import { createAssistantTrace, type TraceRun } from '../src/composition/assistant-trace.js';
import { explainFailure } from '../src/observability/reader.js';
import { openRecorder } from './recorder.fixture.js';

const context = { scope: { ownerId: 'owner', workspaceId: 'workspace' }, principal: { kind: 'owner' as const, ownerId: 'owner' },
    correlationId: 'correlation', traceId: 'trace' };

function fixture({ ai }: { ai?: TraceRun['ai'] }) {
    let now = 1000;
    const records: Record<string, unknown>[] = [];
    const ends: { outcome: string; failed: boolean; attributes?: Record<string, unknown> }[] = [];
    const sink: AiTraceSink = { record(event) { records.push(event as unknown as Record<string, unknown>); } };
    const stages: { name: string; startedAt: number; endedAt: number }[] = [];
    const trace = createAssistantTrace({ clock: { now: () => now }, exactSecrets: [], onFailure() {}, sink,
        recordStage: stage => { stages.push(stage); },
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
    return { observe, of, ends, run, stages };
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
        cliRun: { model: 'fixture-concrete', retries: 1, nativeEvent: { eventId: 'run:fresh:7', kind: 'end', status: 'succeeded', code: 0 } } } });
    expect(f.of({ kind: 'model_turn' }).at(-1)).toMatchObject({ model: 'fixture-concrete', stopReason: 'stop',
        usage: { inputTokens: 12, outputTokens: 3, reasoningTokens: 2, cacheReadTokens: null, cacheWriteTokens: null } });
    expect(f.ends).toEqual([{ outcome: 'succeeded', failed: false, attributes: { 'om.ai.provider': 'anthropic', 'om.ai.model': 'fixture-concrete',
        'om.ai.cli': 'claude', 'om.ai.retries': 1, 'om.ai.native_event_id': 'run:fresh:7',
        'om.ai.native_kind': 'end', 'om.ai.native_status': 'succeeded', 'om.ai.native_code': 0, 'om.queue_wait_ms': 25, 'om.approval_wait_ms': 300,
        'om.ai.input_tokens': 12, 'om.ai.output_tokens': 3, 'om.ai.reasoning_tokens': 2 } }]);
});

it('keeps each step of a CLI start, lasting from the one before', () => {
    const f = fixture({});
    f.observe({ after: 900, kind: 'ended', payload: { cliRun: { stages: [{ name: 'process.spawn', at: 1100 }, { name: 'stream.first-text', at: 1700 }] } } });
    expect(f.stages).toEqual([{ name: 'process.spawn', startedAt: 1000, endedAt: 1100 }, { name: 'stream.first-text', startedAt: 1100, endedAt: 1700 }]);
});

it('adds up the reported counts of a run that made several model requests, apart from any other run', () => {
    const first = fixture({ ai: { provider: 'openai', model: 'fixture-model' } });
    const second = fixture({ ai: { provider: 'openai', model: 'fixture-model' } });
    const request = { model: 'fixture-model', provider: 'openai', apiKey: 'fixture-key' };
    first.run.modelTrace.requesting(request);
    second.run.modelTrace.requesting(request);
    first.run.modelTrace.usage({ usage: { inputTokens: 10, outputTokens: 1 } });
    second.run.modelTrace.usage({ usage: { inputTokens: 500 } });
    first.run.modelTrace.usage({ usage: { inputTokens: 20, cacheReadTokens: 0 } });
    for (const { observe } of [second, first]) observe({ after: 5, kind: 'ended', payload: {} });
    const ai = { 'om.ai.provider': 'openai', 'om.ai.model': 'fixture-model' };
    expect(first.ends.map(({ attributes }) => attributes)).toEqual([{ ...ai, 'om.ai.input_tokens': 30, 'om.ai.output_tokens': 1, 'om.ai.cache_read_tokens': 0 }]);
    expect(second.ends.map(({ attributes }) => attributes)).toEqual([{ ...ai, 'om.ai.input_tokens': 500 }]);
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

const terminal = ({ kind, payload }: { kind: RunEvent['kind']; payload: RunEvent['payload'] }): RunEvent => ({ protocolVersion: 1, eventId: 'terminal', sequence: 1,
    kind, runId: 'run', correlationId: context.correlationId, traceId: context.traceId, payload });

/** One run that ended this way, as the local store holds it. */
async function storedRun({ event }: { event: RunEvent }) {
    const recorder = await openRecorder();
    try {
        const run = recorder.assistant.start({ runId: 'run', context, conversationId: 'chat', prompt: 'fixture', bearer: 'fixture-bearer-token' });
        const incidents = [run.incident(event), run.incident(event)];
        run.observe(event);
        const [stored] = await recorder.query({ sql: 'SELECT trace_id, outcome, error_code AS code, error_message AS message FROM runs' });
        const spans = await recorder.spans({ name: 'server.assistant.run' });
        const errors = await recorder.errors({});
        return { incidents, run: stored!, spans: spans.map(row => [row.outcome, row.failed]), explained: explainFailure({ path: recorder.path, run: 'run' }),
            errors: errors.filter(row => row.operation === 'server.assistant.run').map(row => [row.message, (row.attributes as Record<string, unknown>)['om.code']]), all: errors };
    } finally { await recorder.close({}); }
}

it.each([
    ['login_required', { code: 'unavailable', category: 'login_required', detail: 'Sign in to the CLI.' }, 'Sign in to the CLI.'],
    ['RATE_LIMITED', { code: 'unavailable', category: 'RATE_LIMITED' }, 'Assistant run interrupted'],
    ['unavailable', { code: 'unavailable' }, 'Assistant run interrupted'],
    ['expired', { code: 'expired' }, 'Assistant run deadline reached'],
    ['interrupted', { unexpected: true }, 'Assistant run interrupted'],
] as const)('keeps the code %s of a failed run in its run, its one incident and its explanation', async (code, payload, message) => {
    const stored = await storedRun({ event: terminal({ kind: 'error', payload }) });
    expect(stored.incidents[0]).toMatch(/^ERR-/);
    expect(stored.incidents[1]).toBe(stored.incidents[0]);
    expect(stored.run).toMatchObject({ outcome: 'failed', code, message });
    expect(stored.spans).toEqual([['failed', 1]]);
    expect(stored.errors).toEqual([[message, code]]);
    expect(stored.explained).toMatch(new RegExp('final failure +run +' + code));
});

it.each([
    ['cancelled', {}],
    ['error', { code: 'unavailable', category: 'cancelled', detail: 'Stopped.' }],
] as const)('keeps a chat somebody stopped (%s) as cancelled, with no error', async (kind, payload) => {
    const stored = await storedRun({ event: terminal({ kind, payload }) });
    expect(stored.incidents).toEqual([undefined, undefined]);
    expect(stored.run).toMatchObject({ outcome: 'cancelled' });
    expect(stored.spans).toEqual([['cancelled', 0]]);
    expect(stored.all).toEqual([]);
    expect(stored.explained).toMatch(/cancelled +server\.assistant\.run/);
    expect(stored.explained).not.toMatch(/fail/);
});
