/** Adapted from Tovu apps/desktop/src/tovu-server.ts (Apache-2.0).
 * OM changes: minimal readiness, explicit sandbox env, injected effects, POSIX group cleanup.
 * Imports/factories are inert; no Tovu runtime dependency.
 */
import type { EventEmitter } from "node:events";
import type { ChildProcess } from "node:child_process";
import { z } from "zod";
import { createRedactedLines } from "./line-redaction.js";
import type { Outcome } from "@open-marketing/contracts";
import type { ChildSupervisorPort, ServerChannel, ServerReady } from "./ports.js";

type Child = Pick<ChildProcess, "pid" | "stdout" | "stderr" | "exitCode" | "signalCode"> & Pick<EventEmitter, "once"> &
 Partial<Pick<ChildProcess, "send" | "connected"> & Pick<EventEmitter, "on" | "off">>;
/** Narrow Node effects supplied at the executable composition boundary.
 * schedule returns cancellation; now is monotonic milliseconds.
 */
export interface ServerEffects {
 platform: NodeJS.Platform;
 spawn(required: { nodeExecutable: string; serverEntry: string; env: Record<string, string> }): Child;
 signalGroup(required: { pid: number; signal: NodeJS.Signals | 0 }): void;
 schedule(required: { callback: () => void; delayMs: number }): () => void;
 now(required: Record<string, never>): number;
 /** Local app log only. Receives the exit code and a redacted stderr tail; never shown in a failure message. */
 log?(required: { message: string }): void;
 /** Local server log only. Receives each stderr line, redacted, as it arrives. */
 logServer?(required: { line: string }): void;
}

type Failure = Extract<Outcome<never>, { ok: false }>;
const success: Outcome<void> = { ok: true, value: undefined };
const readySchema = z.strictObject({ studioUrl: z.url().max(2048).refine(value => {
 if (!URL.canParse(value)) return false;
 const url = new URL(value);
 return url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) > 0 && !url.username && !url.password;
}) });
const noGroup = z.object({ code: z.literal("ESRCH") });
const stderrTailChars = 4096;

// The packaged shell and server ship separately. Only the reserved server exit status crosses this boundary.
const newerDatabaseExitCode = 78;
const newerDatabaseMessage = "Your data was written by a newer version of the app. Update the app to open it. "
 + "To restore a daily backup instead, quit the app and stop its server. In the local data folder, move om.sqlite and any matching "
 + "-wal, -shm and -journal files together into a recovery folder. Copy a compatible daily backup from database-backups into the local "
 + "data folder as om.sqlite, then restart the app.";
const labelledSecret = /((?:token|secret|passw(?:or)?d|api[_-]?key|authorization|bearer|cookie)["'\s:=]+(?:(?:bearer|basic)\s+)?)[^\s"'&,;]+/gi;
const queryValue = /([?&][^=\s&#]+=)[^\s&#]+/g;
const opaqueWord = /[A-Za-z0-9_+=-]{40,}/g;

/** The last 4096 characters of server stderr with credential-shaped values replaced.
 * Stack frames and paths stay readable; labelled values, URL query values and long opaque words do not.
 * @example redactStderrTail({ text: "token=abc" }) // "token=[redacted]"
 * @complexity O(n) time and space in the bounded tail.
 */
export function redactStderrTail(required: { text: string }): string {
 return required.text.slice(-stderrTailChars).replace(labelledSecret, "$1[redacted]").replace(queryValue, "$1[redacted]").replace(opaqueWord, "[redacted]").trim();
}

function failure(required: { code?: Failure["error"]["code"]; message: string }): Failure {
 return { ok: false, error: { code: required.code ?? "unavailable", message: required.message, retryable: false } };
}

/** Strict, bounded server readiness; no credentials or third-party diagnostics escape.
 * @returns A loopback studio URL or a protocol failure.
 * @complexity O(n) time/space for a line bounded to 4096 characters.
 */
function parseReady(required: { line: string }): Outcome<string> {
 try {
  const parsed = readySchema.safeParse(JSON.parse(required.line.slice(9)));
  if (!parsed.success) return failure({ code: "protocol_mismatch", message: "Server readiness must contain only a loopback studioUrl" });
  return { ok: true, value: parsed.data.studioUrl };
 } catch {
  return failure({ code: "protocol_mismatch", message: "Server emitted malformed OM_READY JSON" });
 }
}

/** Capture exit before waiting for readiness; replay closes the ready/subscribe race.
 * Only stdout carries readiness. Stderr never reaches a failure: a bounded, redacted tail goes to the local log on exit.
 * @complexity O(n) stream work, constant 4096-character buffer, O(l) exit listeners.
 */
function watchChild(required: { child: Child; effects: ServerEffects; bootTimeoutMs: number }) {
 let settled = false;
 let exited = required.child.exitCode !== null || required.child.signalCode !== null;
 let exit: Outcome<void> | undefined;
 let pending = "";
 let stderrTail = "";
 const listeners = new Set<(outcome: Outcome<void>) => void>();
 let resolve!: (outcome: Outcome<string>) => void;
 const ready = new Promise<Outcome<string>>(done => { resolve = done; });
 let cancelTimer = () => {};

 function finish(input: { outcome: Outcome<string> }): void {
  if (settled) return;
  settled = true;
  pending = "";
  cancelTimer();
  resolve(input.outcome);
 }

 function publishExit(input: { outcome: Failure }): void {
  exit = input.outcome;
  finish({ outcome: input.outcome });
  for (const listener of listeners) listener(input.outcome);
  listeners.clear();
 }

 // Node stream and process callbacks retain the foreign ABI at this narrow wrapper.
 function readChunk({ chunk }: { chunk: string }): void {
  if (settled) return;
  let offset = 0;
  while (offset < chunk.length) {
   const newline = chunk.indexOf("\n", offset);
   const end = newline < 0 ? chunk.length : newline;
   if (!appendSegment({ chunk, offset, end })) return;
   if (newline < 0) return;
   consumeLine();
   if (settled) return;
   offset = newline + 1;
  }
 }

 function appendSegment(input: { chunk: string; offset: number; end: number }): boolean {
  if (pending.length + input.end - input.offset > 4096) {
   finish({ outcome: failure({ code: "limit_exceeded", message: "Server stdout line exceeds 4096 characters" }) });
   return false;
  }
  pending += input.chunk.slice(input.offset, input.end);
  return true;
 }

 function consumeLine(): void {
  const line = pending.trimEnd();
  pending = "";
  if (line.startsWith("OM_READY ")) finish({ outcome: parseReady({ line }) });
 }

 const serverLines = createRedactedLines({ redact: redactStderrTail, emit: line => required.effects.logServer?.(line) });

 function keepStderr({ chunk }: { chunk: string }): void {
  stderrTail = (stderrTail + chunk).slice(-stderrTailChars);
  serverLines.push({ chunk });
 }

 /** Exit can arrive before stderr is fully read: log once stderr ends, or after 500 ms at most. */
 function logExit(input: { code: number | null; signal: NodeJS.Signals | null }): void {
  const stderr = required.child.stderr;
  let logged = false;
  let cancel = () => {};
  const write = () => {
   if (logged) return;
   logged = true;
   cancel();
   stderr?.off("end", write);
   serverLines.flush();
   const tail = redactStderrTail({ text: stderrTail });
   required.effects.log?.({ message: `OM server exited code=${input.code ?? "none"} signal=${input.signal ?? "none"}${tail ? `; stderr tail:\n${tail}` : "; no stderr"}` });
  };
  if (!stderr || stderr.readableEnded) { write(); return; }
  stderr.once("end", write);
  cancel = required.effects.schedule({ callback: write, delayMs: 500 });
 }

 required.child.once("exit", (code: number | null, signal: NodeJS.Signals | null) => {
  exited = true;
  logExit({ code, signal });
  const message = code === newerDatabaseExitCode ? newerDatabaseMessage : "Local OM server exited; desktop is closing";
  publishExit({ outcome: failure({ message }) });
 });
 required.child.once("error", (error: Error & { code?: string }) => {
  required.effects.log?.({ message: `OM server could not run: ${error.code ?? error.name}` });
  publishExit({ outcome: failure({ message: "Unable to run the configured OM server" }) });
 });
 required.child.stdout?.setEncoding("utf8");
 required.child.stdout?.on("data", chunk => readChunk({ chunk }));
 required.child.stderr?.setEncoding("utf8");
 required.child.stderr?.on("data", chunk => keepStderr({ chunk }));
 cancelTimer = required.effects.schedule({ callback: () => finish({ outcome: failure({ message: "OM server did not report readiness within the boot deadline" }) }), delayMs: required.bootTimeoutMs });
 if (exited) publishExit({ outcome: failure({ message: "OM server exited before readiness" }) });
 if (!required.child.stdout || !required.child.stderr) finish({ outcome: failure({ message: "OM server output pipes are unavailable" }) });

 return {
  ready,
  isExited: () => exited,
  cancel: () => finish({ outcome: failure({ code: "cancelled", message: "OM server startup was stopped" }) }),
  onExit(input: { listener: (outcome: Outcome<void>) => void }): () => void {
   if (exit) input.listener(exit);
   else listeners.add(input.listener);
   return () => { listeners.delete(input.listener); };
  },
 };
}

/** Boot readiness deadline. A real workspace restores every installed MCP add-on before OM_READY; on an Intel Mac
 * with ~70 connectors that took ~55 s, so 60 s killed the app on every launch. Five minutes leaves room for slow disks. */
export const DEFAULT_BOOT_TIMEOUT_MS = 300_000;

type Owned = { child: Child; watch: ReturnType<typeof watchChild> };

/** The child's IPC channel when it was spawned with an "ipc" stdio slot. Sends after disconnect are dropped. */
function childChannel(required: { child: Child }): ServerChannel | undefined {
 const { child } = required;
 if (!child.send || !child.on || !child.off) return undefined;
 return {
  send: input => { if (child.connected) child.send!(input.message, () => undefined); },
  onMessage: input => {
   const listener: NodeJS.MessageListener = message => input.listener({ message });
   child.on!("message", listener);
   return () => { child.off!("message", listener); };
  },
 };
}

/** Signal/query only the detached group we own. ESRCH alone proves absence. */
function signalOwned(required: { effects: ServerEffects; pid: number; signal: NodeJS.Signals | 0 }): Outcome<boolean> {
 try {
  required.effects.signalGroup({ pid: required.pid, signal: required.signal });
  return { ok: true, value: true };
 } catch (error) {
  if (noGroup.safeParse(error).success) return { ok: true, value: false };
  return failure({ message: "Unable to inspect or terminate the owned OM process group" });
 }
}

/** Poll until the child is reaped AND its group is absent, bounded by a monotonic deadline.
 * A parent exit alone does not establish descendant cleanup.
 * @complexity O(timeout/50ms) OS queries, O(1) space.
 */
async function waitGone(required: { owned: Owned; effects: ServerEffects; timeoutMs: number }): Promise<Outcome<boolean>> {
 const deadline = required.effects.now({}) + required.timeoutMs;
 while (true) {
  const present = signalOwned({ effects: required.effects, pid: required.owned.child.pid!, signal: 0 });
  if (!present.ok) return present;
  if (!present.value && required.owned.watch.isExited()) return { ok: true, value: true };
  if (required.effects.now({}) >= deadline) return { ok: true, value: false };
  await new Promise<void>(resolve => { required.effects.schedule({ callback: resolve, delayMs: 50 }); });
 }
}

/** Windows has no SIGTERM: signalling the group ends it at once, before the server can record a clean stop.
 * So the server is first asked over its channel. True when it then ended by itself. */
async function stoppedWhenAsked(required: { owned: Owned; effects: ServerEffects; graceMs: number }): Promise<boolean> {
 const channel = childChannel({ child: required.owned.child });
 if (required.effects.platform !== "win32" || !channel || !required.owned.child.connected) return false;
 channel.send({ message: { om: "stop" } });
 const gone = await waitGone({ ...required, timeoutMs: required.graceMs });
 return gone.ok && gone.value;
}

/** SIGTERM group, grace, SIGKILL group, then verify/reap. Cleanup failures stay explicit. */
async function stopOwned(required: { owned: Owned; effects: ServerEffects; graceMs: number }): Promise<Outcome<void>> {
 required.owned.watch.cancel();
 if (required.owned.child.pid === undefined) return success;
 if (await stoppedWhenAsked(required)) return success;
 const term = signalOwned({ effects: required.effects, pid: required.owned.child.pid, signal: "SIGTERM" });
 if (!term.ok) return term;
 const graceful = await waitGone({ ...required, timeoutMs: required.graceMs });
 if (!graceful.ok) return graceful;
 if (graceful.value) return success;
 const killed = signalOwned({ effects: required.effects, pid: required.owned.child.pid, signal: "SIGKILL" });
 if (!killed.ok) return killed;
 const gone = await waitGone({ ...required, timeoutMs: 1000 });
 if (!gone.ok) return gone;
 if (!gone.value) return failure({ message: "Owned OM process group did not terminate after SIGKILL" });
 return success;
}

/** One local server per supervisor; repeated start/stop share work. No restart or agent API.
 * Paths are validated by composition. The child inherits only the four explicit sandbox vars.
 * @returns An inert supervisor; Windows ends the owned process tree through the injected signalGroup.
 * @example supervisor.start({ child: "server" });
 * @complexity O(1) owned state plus bounded boot/shutdown stream/poll work.
 */
export function createServerSupervisor(required: ServerEffects & { nodeExecutable: string; serverEntry: string; stateRoot: string }, options: { bootTimeoutMs?: number; stopGraceMs?: number } = {}): ChildSupervisorPort {
 let owned: Owned | undefined;
 let starting: Promise<Outcome<ServerReady>> | undefined;
 let stopping: Promise<Outcome<void>> | undefined;

 async function startNow(): Promise<Outcome<ServerReady>> {
  try {
   const child = required.spawn({ nodeExecutable: required.nodeExecutable, serverEntry: required.serverEntry, env: { OM_MODE: "local-sandbox", OM_DESKTOP_PID: String(process.pid), OM_STATE_ROOT: required.stateRoot, OM_HOST: "127.0.0.1", OM_PORT: "0" } });
   owned = { child, watch: watchChild({ child, effects: required, bootTimeoutMs: options.bootTimeoutMs ?? DEFAULT_BOOT_TIMEOUT_MS }) };
  } catch {
   return failure({ message: "Unable to spawn the configured OM server" });
  }
  const ready = await owned.watch.ready;
  if (!ready.ok) {
   const cleaned = await stop();
   // The boot error is what the user can act on; a failed cleanup after it only goes to the log.
   if (!cleaned.ok) required.log?.({ message: cleaned.error.message });
   return ready;
  }
  return { ok: true, value: { studioUrl: ready.value, onExit: owned.watch.onExit, channel: childChannel({ child: owned.child }) } };
 }

 function start(): Promise<Outcome<ServerReady>> {
   if (stopping) return Promise.resolve(failure({ code: "cancelled", message: "OM server is stopping" }));
  starting ??= startNow();
  return starting;
 }

 function stop(): Promise<Outcome<void>> {
  if (stopping) return stopping;
  if (!owned) return Promise.resolve(success);
  stopping = stopOwned({ owned, effects: required, graceMs: options.stopGraceMs ?? 5000 });
  return stopping;
 }

 return { start, stop };
}
