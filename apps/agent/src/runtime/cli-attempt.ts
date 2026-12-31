import { failureCause } from "@open-marketing/contracts";
import { z } from 'zod';
import type { RunLifecycle } from '@jini-ai/daemon';
import { cliRunSchema, assistantFailureDetailMaxChars, type CliRunReport, type CliSession } from '@open-marketing/contracts';
import type { CliTurnRunner } from './model.js';
import type { CliBridge, prepareCliBridge } from './cli-bridge.js';
import { nativeAttemptEvidence, nativeUsage } from './cli-session.js';
import { reportOwnPlugin } from './cli-own-plugins.js';
import { errorEventDetail, errorEventFailure, errorEventRefusal, redactedErrorText, serviceFailure, type Failed, type Failure } from './cli-failure.js';
import { toolStepLimitNotice } from './reply-limit.js';

type Input = Parameters<CliTurnRunner['run']>[0];
type Evidence = ReturnType<typeof nativeAttemptEvidence>;
type Identity = Pick<CliSession, 'sessionKey' | 'systemDigest' | 'screenDigest'>;
type CliStages = NonNullable<CliRunReport['stages']>;
export type ReachStage = (required: { name: string }) => void;
export type CliProgress = 'bridge_ready' | 'bridge_failed' | 'bridge_closed' | 'tool_started' | 'tool_completed'
 | 'login_environment_failed' | 'child_spawned' | 'child_error' | 'child_exited' | 'lifecycle_terminal' | 'lifecycle_interrupted';
export type CliAttemptProgress = { outcome: CliProgress; detail?: never }
 | { outcome: 'cancel_failed' | 'finish_failed'; detail: ReturnType<typeof failureCause> }
 | { outcome: 'native_error'; category: Failure['category']; detail: string };
type Attempt = { input: Input; runId: string; resume?: CliSession; lifecycle: RunLifecycle; reached: ReachStage;
 trace(required: CliAttemptProgress): void;
 exactSecrets: readonly (string | undefined)[];
 detail(required: { message?: string }): string | undefined;
 prepareBridge(required: Pick<Parameters<typeof prepareCliBridge>[0], 'tools' | 'signal' | 'executeTool'>): Promise<CliBridge>;
 launch(required: { bridge: CliBridge; failed: Failed; signal: AbortSignal }): Promise<Identity> };
type Result = { retry: true; detail?: string; category?: Failure['category'] } | { retry: false; session?: CliSession };
const cliFailed = { code: 'unavailable', category: 'cli_failed' } as const;

/** Keeps the first time each start point was reached and reports the list so far, so any ending carries it. */
export function createCliStages(required: { report(required: { stages: CliStages }): void }): ReachStage {
 const stages: CliStages = [];
 return ({ name }) => {
  if (stages.length >= 32 || stages.some(stage => stage.name === name)) return;
  stages.push({ name, at: Date.now() });
  required.report({ stages: [...stages] });
 };
}

/** Thinking, a tool and answer text are told apart, so a long wait can be put on one of them. */
function noteStage({ reached, type, label }: { reached: ReachStage; type: string; label?: unknown }): void {
 reached({ name: 'stream.first-event' });
 if (type.startsWith('thinking') || label === 'thinking') reached({ name: 'stream.first-thinking' });
 if (type === 'tool_use') reached({ name: 'stream.first-tool' });
 if (type === 'text_delta') reached({ name: 'stream.first-text' });
}

/** Native tool receipts cannot authorize OM effects, but mark an attempt unsafe to replay. */
function nativeEvent(required: { event: unknown; input: Input; evidence: Evidence; failed: Failed; secrets: readonly (string | undefined)[]; reached: ReachStage }): void {
 const { evidence, input, failed } = required;
 const envelope = z.object({ kind: z.string(), payload: z.unknown() }).safeParse(required.event);
 if (!envelope.success) return failed({ ...cliFailed, detail: 'The CLI sent an event that Open Marketing could not read.' });
 if (envelope.data.kind === 'end') return evidence.observeEnd(envelope.data);
 if (envelope.data.kind !== 'agent') return;
 const data = z.object({ type: z.string() }).passthrough().safeParse(envelope.data.payload);
 if (!data.success) return failed({ ...cliFailed, detail: 'The CLI sent an agent event without a type.' });
 noteStage({ reached: required.reached, type: data.data.type, label: data.data.label });
 if (data.data.type === 'usage') return evidence.observeUsage({ payload: data.data });
 if (data.data.type === 'status') reportModel({ input, status: data.data });
 if (isNativeStepBoundary(data.data)) return input.onTextBoundary();
 if (['tool_use', 'tool_result', 'a2ui', 'mcp-ui'].includes(data.data.type)) {
  input.onTextBoundary();
  reportOwnPlugin({ input, event: data.data });
  return evidence.observeTool();
 }
 if (data.data.type !== 'text_delta' || input.signal.aborted) return;
 const text = z.object({ delta: z.string() }).safeParse(data.data);
 if (!text.success) return failed({ ...cliFailed, detail: 'The CLI sent an event that Open Marketing could not read.' });
 evidence.observeText({ text: text.data.delta });
 input.onText({ text: text.data.delta, exactSecrets: replySecrets(required) });
}

/** A CLI left on its default model only says which one it used in its status events. */
function reportModel({ input, status }: { input: Input; status: Readonly<Record<string, unknown>> }): void {
 if (typeof status.model === 'string' && status.model) input.onReport?.({ model: status.model.slice(0, 200) });
}

/** Short provider values are ordinary words or flags, which must stay readable in a reply. */
function replySecrets({ secrets }: { secrets: readonly (string | undefined)[] }): string[] {
 return secrets.filter((secret): secret is string => (secret?.length ?? 0) >= 12);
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
  .then(() => lifecycle.cancel({ runId, reason })).catch(error => { required.trace({ outcome: 'cancel_failed', detail: failureCause({ error }) }); });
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
 } catch (error) {
  required.trace({ outcome: 'bridge_failed' });
  throw { code: 'unavailable', category: 'bridge_failed', detail: redactedErrorText({ error, exactSecrets: required.exactSecrets }) };
 }
}

type NativeFrame = Parameters<Parameters<RunLifecycle['stream']>[0]['onEvent']>[0];

/** The daemon assigns the cursor. Never retain native text, arguments or session references. */
function reportTerminal({ event, input }: { event: NativeFrame; input: Input }): void {
 if (event.kind !== 'end' && event.kind !== 'error') return;
 const reason = z.enum(['max_tool_turns', 'stop', 'length', 'cancelled', 'error']).safeParse(event.kind === 'end' ? event.payload.reason : undefined).data;
 const facts = event.kind === 'end' ? { status: event.payload.status, code: event.payload.code, reason } : {};
 const nativeEvent = cliRunSchema.shape.nativeEvent.safeParse({ ...facts, kind: event.kind, eventId: event.eventId });
 if (nativeEvent.success) input.onReport?.({ nativeEvent: nativeEvent.data });
}

async function subscribeAttempt(required: Attempt, options: { evidence: Evidence; failed: Failed; remember: Failed; bridgeToken: string }) {
 let streamError = false;
 const reason = ({ error }: { error: unknown }) => ({ ...cliFailed,
  detail: redactedErrorText({ error, exactSecrets: [...required.exactSecrets, options.bridgeToken] }) });
 const subscription = await required.lifecycle.stream({ runId: required.runId, onEvent: event => {
  if (!streamError) reportTerminal({ event, input: required.input });
  // Let a failed resume finish and clean up before starting another native process.
  if (event.kind === 'error') {
   if (streamError) return;
   streamError = true;
   const category = errorEventRefusal({ payload: event.payload }) ?? errorEventFailure({ payload: event.payload }) ?? cliFailed.category;
   const header = event.kind + ' (' + category + ')';
   const text = errorEventDetail({ payload: event.payload, exactSecrets: [...required.exactSecrets, options.bridgeToken] });
   const detail = (text ? header + ': ' + text : header)
    .slice(0, assistantFailureDetailMaxChars).replace(/[\uD800-\uDBFF]$/u, '').trimEnd();
   required.trace({ outcome: 'native_error', category, detail });
   const failure = { ...cliFailed, category, detail };
   return required.resume ? options.remember(failure) : options.failed(failure);
  }
  try { nativeEvent({ ...options, event, input: required.input, reached: required.reached, secrets: [...required.exactSecrets, options.bridgeToken] }); }
  catch (error) { options.failed(reason({ error })); }
 } });
 if (subscription.kind !== 'ok') throw { ...cliFailed, detail: 'Open Marketing could not follow the CLI output (' + subscription.kind + ').' };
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
  required.reached({ name: 'cli.launch' });
  const identity = await required.launch({ bridge, failed: control.failed, signal: control.signal });
  const terminal = await lifecycle.waitForTerminal({ runId }, { signal: control.signal });
  if (control.signal.aborted) throw { code: 'unavailable', category: 'timeout' };
  required.trace({ outcome: 'lifecycle_terminal' });
  return settleNativeAttempt({ ...required, ...evidence.read(), ...identity, state: terminal.state,
   streamError: subscription.streamError(), failure: control.failure() });
 } catch (error) {
  required.trace({ outcome: 'lifecycle_interrupted' });
  await control.cancel({ reason: 'OM run failed' });
  await lifecycle.finish({ runId, status: input.signal.aborted ? 'cancelled' : 'failed', code: null, signal: null, resumable: false })
   .catch(error => { required.trace({ outcome: 'finish_failed', detail: failureCause({ error }) }); });
  throw attemptFailure({ attempt: required, failure: control.failure(), error });
 } finally {
  control.close(); input.signal.removeEventListener('abort', control.interrupt); subscription?.unsubscribe();
  if (bridge) { await bridge.close({}); required.trace({ outcome: 'bridge_closed' }); }
 }
}

function settleNativeAttempt(required: Pick<Attempt, 'input' | 'resume'> & ReturnType<Evidence['read']> & Identity & { state: string; streamError: boolean; failure?: Failure; detail: Attempt['detail'] }): Result {
 const { resume, sessionRef, snapshot, state, output, activity, streamError, sessionKey, systemDigest, screenDigest, capped } = required;
 const succeeded = state === 'succeeded' && (output || capped) && !streamError;
 const quiet = !activity && !snapshot;
 if (!succeeded && resume && state !== 'cancelled' && sessionRef !== resume.sessionRef && quiet)
  return { retry: true, category: required.failure?.category, detail: required.detail({ message: required.failure?.detail }) };
 const usage = nativeUsage({ runtimeId: required.input.context.settings.runtimeId ?? '', snapshot });
 if (usage) required.input.onUsage(usage);
 if (!succeeded) throw { ...cliFailed, ...required.failure, detail: required.failure?.detail ?? unansweredDetail({ state, output }) };
 if (capped) reportToolStepLimit({ input: required.input });
 const session = sessionRef ? { sessionRef, sessionKey, systemDigest, screenDigest } : undefined;
 return { retry: false, session };
}

function reportToolStepLimit({ input }: { input: Input }): void {
 input.onTextBoundary();
 input.onText({ text: toolStepLimitNotice });
}

/** A clean exit has no exit code to show, so name the missing answer instead of the last stderr line. */
function unansweredDetail({ state, output }: { state: string; output: boolean }): string | undefined {
 return state === 'succeeded' && !output ? 'The CLI finished without writing an answer.' : undefined;
}

function attemptFailure({ attempt, failure, error }: { attempt: Attempt; failure?: Failure; error: unknown }) {
 const parsed = z.object({ category: z.string(), detail: z.string().optional() }).safeParse(error);
 const detail = attempt.detail({ message: failure?.detail ?? parsed.data?.detail });
 if (failure || detail) return { code: 'unavailable', category: attemptCategory({ attempt, category: failure?.category ?? parsed.data?.category }), detail };
 return error;
}

/** A failed run with no error event may still name the cause on stderr. */
function attemptCategory({ attempt, category = cliFailed.category }: { attempt: Attempt; category?: string }): string {
 return category === cliFailed.category ? serviceFailure({ text: attempt.detail({}) }) ?? category : category;
}
