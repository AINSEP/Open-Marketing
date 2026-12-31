import { expect, it, vi } from 'vitest';
import { createNoopTracker } from '@jini-ai/observability';
import { createNoopObservabilityPort, type ObservabilityPort } from '@jini-ai/core/contracts/observability';
import { createTiming } from '../src/observability/timing.js';
import { createSpanOverrides } from '../src/observability/span-overrides.js';
import { createLogObserver } from '../src/composition/log-observer.js';
import { observeFailureCause } from '../src/failure-detail.js';

function fixture() {
    const end = vi.fn(), record = vi.fn(), reportError = vi.fn();
    const port: ObservabilityPort = { ...createNoopObservabilityPort({}), reportError, trackOperation: () => ({
        end, run: work => work(),
    }) };
    const timing = createTiming({ tracker: createNoopTracker({}), port, local: { port, overrides: createSpanOverrides(), signals: { record } } });
    return { timing, end, record, reportError };
}

it('diagnostic regression keeps fast and over-budget failed statements', async () => {
    const { timing, end } = fixture();
    const describe = () => ({ operation: 'select' });
    await timing.request({ request: { method: 'GET', path: '/health' }, async run() {
        timing.query({ describe, failed: true, durationMs: 1 });
        for (let index = 0; index < 21; index++) timing.query({ describe, failed: false, durationMs: 60 });
        timing.query({ describe, failed: true, durationMs: 60 });
        return { status: 200, body: {} };
    } });
    expect(end).toHaveBeenCalledTimes(22);
    expect(end.mock.calls.filter(([result]) => result.failed)).toHaveLength(2);
});

it('diagnostic regression marks a failed startup step', () => {
    const { timing, end } = fixture();
    const phase = { name: 'services', startedAt: 1, endedAt: 2 };
    timing.boot({ phases: [phase], steps: [{ ...phase, name: 'opening', failed: true }] });
    expect(end.mock.calls[1]![0]).toMatchObject({ outcome: 'error', failed: true });
});

it('diagnostic regression gives thrown jobs a bounded code', async () => {
    const { timing, record } = fixture();
    await expect(timing.job({ kind: 'read', failed: () => false, run: async () => { throw new TypeError('private'); } })).rejects.toThrow('private');
    expect(record).toHaveBeenLastCalledWith(expect.objectContaining({ state: 'failed', errorCode: 'TypeError' }));
});

it('diagnostic regression retains the stack of a returned server failure', async () => {
    const { timing, reportError } = fixture();
    await timing.request({ request: { method: 'GET', path: '/health' }, run: async () => ({ status: 503, body: {} }) });
    expect(reportError.mock.calls[0]![0].error.stack).toContain('keepFailure');
});

it('diagnostic regression keeps masked cause frames', () => {
    const observe = vi.fn();
    const error = new Error('failed for person@example.test');
    observeFailureCause({ observer: { observe }, context: { traceId: 'trace', correlationId: 'request' }, operation: 'read', error });
    const message = observe.mock.calls[0]![0].vendorMessage;
    expect(message).toContain('failed for');
    expect(message).toContain('failure-records.test.ts');
    expect(message).not.toContain('person');
});

it('keeps safe cause details on private server paths without copying arbitrary text', () => {
    const lines: string[] = [];
    const observer = createLogObserver({ clock: { now: () => 1 }, write: ({ text }) => { lines.push(text); } });
    const error = Object.assign(new Error('private conversation and filename'), { code: 'ENOENT' });
    observeFailureCause({ observer, context: { traceId: 'trace', correlationId: 'request' }, operation: 'read', error }, { classOnly: true });
    expect(lines[0]).toContain('no such file or directory');
    expect(lines[0]).toContain('failure-records.test.ts');
    expect(lines[0]).not.toContain('private conversation');
});
