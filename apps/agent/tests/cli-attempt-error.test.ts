import { expect, it, vi } from 'vitest';
import { executeNativeAttempt } from '../src/runtime/cli-attempt.js';

type Attempt = Parameters<typeof executeNativeAttempt>[0];
type Stream = Parameters<Attempt['lifecycle']['stream']>[0];

it('carries the first redacted native error into the terminal failure and trace', async () => {
 const runBearer = 'fixture-run-secret';
 const bridgeToken = 'fixture-bridge-secret';
 const trace = vi.fn<Attempt['trace']>();
 const detail = 'error (RATE_LIMITED): Free usage limit reached for [REDACTED:email]. Keys: [REDACTED:exact_secret], [REDACTED:exact_secret]';
 const lifecycle = {
  async start() {},
  async stream({ onEvent }: Stream) {
   onEvent({ kind: 'error', payload: { message: 'Free usage limit reached for operator@example.test. Keys: ' + runBearer + ', ' + bridgeToken } } as Parameters<Stream['onEvent']>[0]);
   onEvent({ kind: 'error', payload: { message: 'Secondary failure during cleanup' } } as Parameters<Stream['onEvent']>[0]);
   return { kind: 'ok', unsubscribe() {} };
  },
  async waitForTerminal() { return { state: 'failed' }; },
  async cancel() {},
  async finish() {},
 };
 const attempt = {
  runId: 'attempt', trace, exactSecrets: [runBearer], detail: ({ message }: { message?: string }) => message,
  input: { run: { runId: 'run' }, context: { settings: { runtimeId: 'fixture' } }, tools: [], signal: new AbortController().signal },
  lifecycle, async prepareBridge() { return { token: bridgeToken, async close() {} }; },
  async launch() { return { sessionKey: 'key', systemDigest: 'system', screenDigest: 'screen' }; },
 } as unknown as Attempt;

 await expect(executeNativeAttempt(attempt)).rejects.toMatchObject({ code: 'unavailable', category: 'RATE_LIMITED', detail });
 expect(trace).toHaveBeenCalledWith({ outcome: 'native_error', category: 'RATE_LIMITED', detail });
});
