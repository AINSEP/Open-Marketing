import { z } from 'zod';
import type { RunLifecycle } from '@jini-ai/daemon';
import type { CliSession } from '@open-marketing/contracts';
import type { CliTurnRunner } from './model.js';
import type { CliBridge, prepareCliBridge } from './cli-bridge.js';
import { nativeAttemptEvidence, nativeUsage } from './cli-session.js';
import { nativeErrorText, redactCliDetail, type Failed, type Failure } from './cli-failure.js';

type Input = Parameters<CliTurnRunner['run']>[0];
type NativeDisplay = ReturnType<typeof nativeCommandDisplay>;
type Evidence = ReturnType<typeof nativeAttemptEvidence>;
type Identity = Pick<CliSession, 'sessionKey' | 'systemDigest' | 'screenDigest'>;
export type CliProgress = 'bridge_ready' | 'bridge_failed' | 'bridge_closed' | 'tool_started' | 'tool_completed'
 | 'child_spawned' | 'child_error' | 'child_exited' | 'lifecycle_terminal' | 'lifecycle_interrupted';
type Attempt = { input: Input; runId: string; resume?: CliSession; lifecycle: RunLifecycle;
 trace(required: { outcome: CliProgress }): void;
 exactSecrets: readonly (string | undefined)[];
 detail(required: { message?: string }): string | undefined;
 prepareBridge(required: Pick<Parameters<typeof prepareCliBridge>[0], 'tools' | 'signal' | 'executeTool'>): Promise<CliBridge>;
 launch(required: { bridge: CliBridge; failed: Failed; signal: AbortSignal }): Promise<Identity> };
type Result = { retry: true; detail?: string } | { retry: false; session?: CliSession };
const cliFailed = { code: 'unavailable', category: 'cli_failed' } as const;

/** Native tool receipts cannot authorize OM effects, but mark an attempt unsafe to replay. */
function nativeEvent(required: { event: unknown; input: Input; evidence: Evidence; failed: Failed; bridgeToken: string; display: NativeDisplay }): void {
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
  required.display({ payload: data.data });
  return evidence.observeTool();
 }
 if (data.data.type !== 'text_delta' || input.signal.aborted) return;
 const text = z.object({ delta: z.string().max(65536) }).safeParse(data.data);
 if (!text.success) return failed(cliFailed);
 evidence.observeText({ text: text.data.delta });
 input.onText({ text: text.data.delta.replaceAll(required.bridgeToken, '[redacted]') });
}

const commandStart = z.object({ type: z.literal('tool_use'), id: z.string().min(1).max(256),
 name: z.enum(['Bash', 'bash', 'Shell', 'shell_command', 'exec_command', 'run_shell_command']),
 input: z.object({ command: z.string().max(65536).optional() }) });
const commandEnd = z.object({ type: z.literal('tool_result'), toolUseId: z.string().min(1).max(256), isError: z.boolean() });

function nativeCommandDisplay({ input, exactSecrets }: { input: Input; exactSecrets: readonly (string | undefined)[] }) {
 const ids = new Map<string, string>();
 const completed = new Set<string>();
 return ({ payload }: { payload: unknown }): void => {
  if (!input.onNativeCommand || input.signal.aborted) return;
  const start = commandStart.safeParse(payload).data;
  if (start && !ids.has(start.id) && ids.size < 100) {
   const id = 'native-command-' + (ids.size + 1);
   const command = redactCliDetail({ text: start.input.command, exactSecrets })?.slice(0, 1024);
   ids.set(start.id, id);
   input.onNativeCommand({ type: 'native_command', id, state: 'started', ...(command ? { command } : {}) });
   return;
  }
  const end = commandEnd.safeParse(payload).data;
  const id = end && ids.get(end.toolUseId);
  if (id && !completed.has(id)) {
   completed.add(id);
   input.onNativeCommand({ type: 'native_command', id, state: end.isError ? 'failed' : 'completed' });
  }
 };
}

/** Match Jini's normalized step markers, leaving in-step status and text chunks alone. */
function isNativeStepBoundary({ type, label, code }: { type: string; label?: unknown; code?: unknown }): boolean {
 return type === 'turn_end' || (type === 'status' && (code === 'step_start' || label === 'thinking' || label === 'running'));
}

function attemptControl(required: Attempt) {
 const { lifecycle, input, runId } = required;
 const lifetime = new AbortController();
 const signal = AbortSignal.any([input.signal, lifetime.signal]);
 let cancellation: Promise<unknown> | undefined;
 const cancel = ({ reason }: { reason: string }) => cancellation ??= Promise.resolve()
  .then(() => lifecycle.cancel({ runId, reason })).catch(() => {});
 const interrupt = () => { void cancel({ reason: 'OM run interrupted' }); };
 let failure: Failure | undefined;
 const remember: Failed = ({ category, detail }) => {
  failure ??= { category };
  failure.detail ??= detail;
 };
 const failed: Failed = reason => { remember(reason); lifetime.abort(); interrupt(); };
 return { signal, cancel, interrupt, failed, remember, failure: () => failure, close: () => lifetime.abort() };
}

async function prepareAttemptBridge(required: Attempt, options: { signal: AbortSignal; evidence: Evidence }) {
 const { input } = required;
 try {
  const bridge = await required.prepareBridge({ tools: input.tools, signal: options.signal, executeTool: async request => {
   options.evidence.observeTool();
   required.trace({ outcome: 'tool_started' });
   const result = await input.executeTool(request);
   required.trace({ outcome: 'tool_completed' });
   return result;
  } });
  required.trace({ outcome: 'bridge_ready' });
  return bridge;
 } catch { required.trace({ outcome: 'bridge_failed' }); throw { code: 'unavailable', category: 'bridge_failed' }; }
}

async function subscribeAttempt(required: Attempt, options: { evidence: Evidence; failed: Failed; remember: Failed; bridgeToken: string }) {
 let streamError = false;
 const display = nativeCommandDisplay({ input: required.input, exactSecrets: [...required.exactSecrets, options.bridgeToken] });
 const subscription = await required.lifecycle.stream({ runId: required.runId, onEvent: event => {
  // Let a failed resume finish and clean up before starting another native process.
  if (event.kind === 'error') {
   streamError = true;
   const failure = { ...cliFailed, detail: redactCliDetail({ text: nativeErrorText({ error: event.payload }),
    exactSecrets: [...required.exactSecrets, options.bridgeToken] }) };
   return required.resume ? options.remember(failure) : options.failed(failure);
  }
  try { nativeEvent({ ...options, event, input: required.input, display }); }
  catch { options.failed(cliFailed); }
 } });
 if (subscription.kind !== 'ok') throw cliFailed;
 return { unsubscribe: subscription.unsubscribe, streamError: () => streamError };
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
 input.signal.addEventListener('abort', control.interrupt, { once: true });
 try {
  bridge = await prepareAttemptBridge(required, { signal: control.signal, evidence });
  if (input.signal.aborted) throw { code: 'unavailable', category: 'cancelled' };
  subscription = await subscribeAttempt(required, { evidence, failed: control.failed, remember: control.remember, bridgeToken: bridge.token });
  const identity = await required.launch({ bridge, failed: control.failed, signal: control.signal });
  const terminal = await lifecycle.waitForTerminal({ runId }, { signal: control.signal });
  if (control.signal.aborted) throw { code: 'unavailable', category: 'timeout' };
  required.trace({ outcome: 'lifecycle_terminal' });
  return settleNativeAttempt({ ...required, ...evidence.read(), ...identity, state: terminal.state,
   streamError: subscription.streamError(), failure: control.failure() });
 } catch (error) {
  required.trace({ outcome: 'lifecycle_interrupted' });
  await control.cancel({ reason: 'OM run failed' });
  await lifecycle.finish({ runId, status: input.signal.aborted ? 'cancelled' : 'failed', code: null, signal: null, resumable: false }).catch(() => {});
  throw attemptFailure({ attempt: required, failure: control.failure(), error });
 } finally {
  control.close(); input.signal.removeEventListener('abort', control.interrupt); subscription?.unsubscribe();
  if (bridge) { await bridge.close({}); required.trace({ outcome: 'bridge_closed' }); }
 }
}

function settleNativeAttempt(required: Pick<Attempt, 'input' | 'resume'> & ReturnType<Evidence['read']> & Identity & { state: string; streamError: boolean; failure?: Failure; detail: Attempt['detail'] }): Result {
 const { resume, sessionRef, snapshot, state, output, activity, streamError, sessionKey, systemDigest, screenDigest } = required;
 const succeeded = state === 'succeeded' && output && !streamError;
 const quiet = !activity && !snapshot;
 if (!succeeded && resume && state !== 'cancelled' && sessionRef !== resume.sessionRef && quiet)
  return { retry: true, detail: required.detail({ message: required.failure?.detail }) };
 const { usage, cumulativeCostUsdMicros } = nativeUsage({ snapshot, sessionRef, resume });
 if (usage) required.input.onUsage(usage);
 if (!succeeded) throw { ...cliFailed, ...required.failure };
 const session = sessionRef ? { sessionRef, sessionKey, systemDigest, screenDigest,
  ...(cumulativeCostUsdMicros === undefined ? {} : { cumulativeCostUsdMicros }) } : undefined;
 return { retry: false, session };
}

function attemptFailure({ attempt, failure, error }: { attempt: Attempt; failure?: Failure; error: unknown }) {
 const parsed = z.object({ category: z.string(), detail: z.string().optional() }).safeParse(error);
 const detail = attempt.detail({ message: failure?.detail ?? parsed.data?.detail });
 if (failure || detail) return { code: 'unavailable', category: failure?.category ?? parsed.data?.category ?? 'cli_failed', detail };
 return error;
}
