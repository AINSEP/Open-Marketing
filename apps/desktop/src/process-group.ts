/** Owned-process-tree signalling for the server supervisor. POSIX signals the detached group;
 * Windows has no process groups, so taskkill /T ends the tree. Effects are injected; the factory is inert.
 */
import type { ServerEffects } from "./om-server.js";

export interface ProcessGroupEffects {
 platform: NodeJS.Platform;
 /** process.kill: signal 0 only probes; throws ESRCH when the process is absent. */
 kill(required: { pid: number; signal: NodeJS.Signals | 0 }): void;
 /** Run `taskkill /pid <pid> /T /F`; returns the exit status (128 means no such process). */
 taskkill(required: { pid: number }): number | null;
}

const absent = () => Object.assign(new Error("No such process"), { code: "ESRCH" });

/** Build the supervisor's signalGroup effect for the host platform.
 * @returns A function that throws {code:"ESRCH"} only when the owned process or group is absent.
 * @example signalGroup({ platform: "win32", kill, taskkill })({ pid: 42, signal: "SIGTERM" });
 * @complexity O(1) per call, excluding the injected OS calls.
 */
export function createSignalGroup(required: ProcessGroupEffects): ServerEffects["signalGroup"] {
 if (required.platform !== "win32") return input => { required.kill({ pid: -input.pid, signal: input.signal }); };
 return input => {
  if (input.signal === 0) { required.kill({ pid: input.pid, signal: 0 }); return; }
  const status = required.taskkill({ pid: input.pid });
  if (status === 128) throw absent();
  if (status !== 0) throw new Error("taskkill failed");
 };
}
