import { expect, it, vi } from 'vitest';
import { executeNativeAttempt } from '../src/runtime/cli-attempt.js';

it('reports a run that could not be cancelled or closed after it broke', async () => {
    const trace = vi.fn();
    const refuse = async () => { throw new Error('The run store is closed'); };
    const attempt = {
        runId: 'run-attempt', exactSecrets: [], trace, reached: () => undefined, detail: () => undefined,
        input: { signal: new AbortController().signal, tools: [], run: { runId: 'run' }, context: { settings: { runtimeId: 'claude' } } },
        lifecycle: { start: async () => undefined, stream: async () => ({ kind: 'ok', unsubscribe: () => undefined }),
            waitForTerminal: refuse, cancel: refuse, finish: refuse },
        prepareBridge: async () => ({ url: 'http://127.0.0.1:39999/mcp', token: 'fixture-bridge-token', close: async () => undefined }),
        launch: async () => ({ sessionKey: 'session', systemDigest: 'system', screenDigest: 'screen' }),
    } as unknown as Parameters<typeof executeNativeAttempt>[0];
    await expect(executeNativeAttempt(attempt)).rejects.toThrow('The run store is closed');
    expect(trace.mock.calls.map(([event]) => event.outcome)).toEqual(['bridge_ready', 'lifecycle_interrupted', 'cancel_failed', 'finish_failed', 'bridge_closed']);
});
