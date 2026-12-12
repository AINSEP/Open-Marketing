import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import { redactSecrets } from '@jini-ai/core';
import type { RunLifecycle } from '@jini-ai/daemon';
import { cliFailureSchema, type CliFailure, type CliSession } from '@open-marketing/contracts';
import type { CliTurnRunner } from './model.js';
import type { CliBridge, prepareCliBridge } from './cli-bridge.js';
import { nativeAttemptEvidence, nativeUsage } from './cli-session.js';

type Input = Parameters<CliTurnRunner['run']>[0];
type Evidence = ReturnType<typeof nativeAttemptEvidence>;
type Failed = (required: Pick<CliFailure, 'category' | 'reason'>) => void;
type Identity = Pick<CliSession, 'sessionKey' | 'systemDigest' | 'screenDigest'>;
export type CliProgress = 'bridge_ready' | 'bridge_failed' | 'bridge_closed' | 'tool_started' | 'tool_completed'
 | 'child_spawned' | 'child_error' | 'child_exited' | 'lifecycle_terminal' | 'lifecycle_interrupted';
type Attempt = { input: Input; runId: string; resume?: CliSession; lifecycle: RunLifecycle;
 trace(required: { outcome: CliProgress }): void;
 prepareBridge(required: Pick<Parameters<typeof prepareCliBridge>[0], 'tools' | 'signal' | 'executeTool'>): Promise<CliBridge>;
 launch(required: { bridge: CliBridge; failed: Failed; signal: AbortSignal }): Promise<Identity> };
type Result = { retry: true } | { retry: false; session?: CliSession };
const cliFailed = { code: 'unavailable', category: 'cli_failed' } as const;

/** Native tool receipts cannot authorize OM effects, but mark an attempt unsafe to replay. */
function nativeEvent(required: { event: unknown; input: Input; evidence: Evidence; failed: Failed; bridgeToken: string }): void {
 const { evidence, input, failed } = required;
 const envelope = z.object({ kind: z.string(), payload: z.unknown() }).safeParse(required.event);
 if (!envelope.success) return failed(cliFailed);
 if (envelope.data.kind === 'end') return evidence.observeEnd(envelope.data);
 if (envelope.data.kind !== 'agent') return;
 const data = z.object({ type: z.string() }).passthrough().safeParse(envelope.data.payload);
 if (!data.success) return failed(cliFailed);
 if (data.data.type === 'usage') return evidence.observeUsage({ payload: data.data });
 if (isNativeStepBoundary(data.data)) return input.onTextBoundary();
 if (['tool_use', 'tool_result', 'a2ui', 'mcp-ui'].includes(data.data.type)) {
  input.onTextBoundary();
  return evidence.observeTool();
 }
 if (data.data.type === 'text_delta') publishNativeText({ ...required, payload: data.data });
}

function publishNativeText(required: { payload: unknown; input: Input; evidence: Evidence; failed: Failed; bridgeToken: string }): void {
 const { input, evidence, failed, bridgeToken } = required;
 if (input.signal.aborted) return;
 const text = z.object({ delta: z.string().max(65536) }).safeParse(required.payload);
 if (!text.success) return failed(cliFailed);
 evidence.observeText({ text: text.data.delta });
 input.onText({ text: text.data.delta.replaceAll(bridgeToken, '[redacted]') });
}

/** Match Jini's normalized step markers, leaving in-step status and text chunks alone. */
function isNativeStepBoundary({ type, label, code }: { type: string; label?: unknown; code?: unknown }): boolean {
 return type === 'turn_end' || (type === 'status' && (code === 'step_start' || label === 'thinking' || label === 'running'));
}

function attemptControl(required: Attempt) {
 const { lifecycle, input, runId } = required;
 const lifetime = new AbortController();
 const signal = AbortSignal.any([input.signal, lifetime.signal]);
 const cancel = () => { void lifecycle.cancel({ runId, reason: 'OM run interrupted' }).catch(() => {}); };
 let failure: CliFailure | undefined;
 const failed: Failed = detail => { failure ??= { code: 'unavailable', ...detail }; lifetime.abort(); cancel(); };
 return { signal, cancel, failed, failure: () => failure, close: () => lifetime.abort() };
}

async function prepareAttemptBridge(required: Attempt, options: { signal: AbortSignal; evidence: Evidence }) {
 const { input } = required;
 try {
  const bridge = await required.prepareBridge({ tools: input.tools, signal: options.signal, executeTool: async request => {
   options.evidence.observeTool();
   required.trace({ outcome: 'tool_started' });
   const result = await input.executeTool(request);
   options.evidence.observeToolResult();
   required.trace({ outcome: 'tool_completed' });
   return result;
  } });
  required.trace({ outcome: 'bridge_ready' });
  return bridge;
 } catch { required.trace({ outcome: 'bridge_failed' }); throw { code: 'unavailable', category: 'bridge_failed' }; }
}

const diagnosticLimit = 8192;
const stderrError = /^(?:(?:\S+\s+){0,2}(?:error|fatal)\s*:|(?:error|fatal)\b)/i;

function diagnosticLine({ text, secrets }: { text: string; secrets: (string | undefined)[] }): string | undefined {
 const line = text.slice(0, diagnosticLimit + 1).split(/[\r\n\u2028\u2029]/u, 1)[0]?.trim();
 if (!line || line.length > diagnosticLimit || /^(?:[\[{]|at\s|File \"|Traceback\b)/i.test(line)) return;
 const visible = stripVTControlCharacters(line).replace(/[\p{Cc}\p{Cf}]/gu, '');
 if (!visible || /^[\[{]/.test(visible)) return;
 const safe = redactSecrets({ input: visible.replace(/\bBearer\s+[^\s"'<>]+/gi, '[REDACTED]') }, { policy: 'aggressive', exactSecrets: secrets });
 return safe.split(/[{}]|\[(?=\s*["[0-9])/, 1)[0]?.trim().slice(0, 240) || undefined;
}

function attemptDiagnostics(required: { secrets: (string | undefined)[] }) {
 let firstError: string | undefined, stderr = '', full = false;
 return {
  error({ payload }: { payload: unknown }): string | undefined {
   const message = z.object({ message: z.string() }).safeParse(payload).data?.message;
   if (message) firstError ??= diagnosticLine({ ...required, text: message });
   return firstError;
  },
  stderr({ payload }: { payload: unknown }): void {
   if (full) return;
   const chunk = z.object({ chunk: z.string() }).safeParse(payload).data?.chunk ?? '';
   full = stderr.length + chunk.length > diagnosticLimit;
   stderr += chunk.slice(0, diagnosticLimit - stderr.length);
  },
  reason(): string | undefined {
   if (firstError) return firstError;
   const lines = stderr.split(/\r?\n/);
   if (full) lines.pop();
   const text = lines.map(line => line.trim()).find(line => stderrError.test(line));
   return text && diagnosticLine({ ...required, text }) || undefined;
  },
 };
}

async function subscribeAttempt(required: Attempt, options: { evidence: Evidence; failed: Failed; bridgeToken: string }) {
 let streamError = false;
 const diagnostics = attemptDiagnostics({ secrets: [options.bridgeToken, required.input.run.runBearer] });
 const subscription = await required.lifecycle.stream({ runId: required.runId, onEvent: event => {
  if (event.kind === 'stderr') return diagnostics.stderr(event);
  if (event.kind === 'error') {
   streamError = true;
   const reason = diagnostics.error(event);
   // Let a failed resume finish and clean up before starting another native process.
   if (!required.resume) options.failed({ ...cliFailed, reason });
   return;
  }
  try { nativeEvent({ ...options, event, input: required.input }); }
  catch { options.failed(cliFailed); }
 } });
 if (subscription.kind !== 'ok') throw cliFailed;
 return { unsubscribe: subscription.unsubscribe, streamError: () => streamError, reason: diagnostics.reason };
}

/** Each attempt owns a distinct Jini run and bridge. Only a quiet, unconfirmed resume may retry. */
export async function executeNativeAttempt(required: Attempt): Promise<Result> {
 const { lifecycle, input, runId } = required;
 const control = attemptControl(required);
 const evidence = nativeAttemptEvidence();
 let bridge: CliBridge | undefined;
 let subscription: Awaited<ReturnType<typeof subscribeAttempt>> | undefined;
 if (input.signal.aborted) throw { code: 'unavailable', category: 'cancelled' };
 await lifecycle.start({ contextRef: input.run.runId }, { runId, agentId: input.context.settings.runtimeId });
 input.signal.addEventListener('abort', control.cancel, { once: true });
 try {
  bridge = await prepareAttemptBridge(required, { signal: control.signal, evidence });
  if (input.signal.aborted) throw { code: 'unavailable', category: 'cancelled' };
  subscription = await subscribeAttempt(required, { evidence, failed: control.failed, bridgeToken: bridge.token });
  const identity = await required.launch({ bridge, failed: control.failed, signal: control.signal });
  const terminal = await lifecycle.waitForTerminal({ runId }, { signal: control.signal });
  if (control.signal.aborted) throw { code: 'unavailable', category: 'timeout' };
  required.trace({ outcome: 'lifecycle_terminal' });
  return settleNativeAttempt({ ...required, ...evidence.read(), ...identity, state: terminal.state, streamError: subscription.streamError() });
 } catch (error) {
  await interruptNativeAttempt(required);
  throw attemptFailure({ error, failure: control.failure(), reason: subscription?.reason() });
 } finally {
  control.close(); input.signal.removeEventListener('abort', control.cancel); subscription?.unsubscribe();
  if (bridge) { await bridge.close({}); required.trace({ outcome: 'bridge_closed' }); }
 }
}

async function interruptNativeAttempt({ trace, lifecycle, input, runId }: Attempt): Promise<void> {
 trace({ outcome: 'lifecycle_interrupted' });
 await lifecycle.cancel({ runId, reason: 'OM run failed' }).catch(() => {});
 await lifecycle.finish({ runId, status: input.signal.aborted ? 'cancelled' : 'failed', code: null, signal: null, resumable: false }).catch(() => {});
}

function attemptFailure({ error, failure, reason }: { error: unknown; failure?: CliFailure; reason?: string }): unknown {
 const parsed = failure ?? cliFailureSchema.safeParse(error).data;
 return parsed?.category === 'cli_failed' && reason ? { ...parsed, reason } : parsed ?? error;
}

function settleNativeAttempt(required: Pick<Attempt, 'input' | 'resume'> & ReturnType<Evidence['read']> & Identity & { state: string; streamError: boolean }): Result {
 const { resume, sessionRef, snapshot, state, output, activity, streamError, sessionKey, systemDigest, screenDigest } = required;
 const succeeded = state === 'succeeded' && output && !streamError;
 const quiet = !activity && !snapshot;
 if (!succeeded && resume && state !== 'cancelled' && sessionRef !== resume.sessionRef && quiet) return { retry: true };
 const { usage, cumulativeCostUsdMicros } = nativeUsage({ snapshot, sessionRef, resume });
 if (usage) required.input.onUsage(usage);
 if (!succeeded) throw cliFailed;
 const session = sessionRef ? { sessionRef, sessionKey, systemDigest, screenDigest,
  ...(cumulativeCostUsdMicros === undefined ? {} : { cumulativeCostUsdMicros }) } : undefined;
 return { retry: false, session };
}
