import { isAbsolute, join } from "node:path";
import { z } from "zod";
import type { AppError, Outcome } from "@open-marketing/contracts";
import type { ElectronHostPort, ChildSupervisorPort, ServerChannel } from "../ports.js";
import { createServerSupervisor, type ServerEffects } from "../om-server.js";
import { createElectronHost, type ElectronEffects } from "../electron-host.js";
import { createBrowserHost, type BrowserHostEffects } from "../browser-host.js";
import { requestSignInLink } from "../sign-in-link.js";
import { createReminderNotifications, type ReminderEffects } from "../reminder-notifications.js";

const success: Outcome<void> = { ok: true, value: undefined };
const cancelled: Outcome<never> = { ok: false, error: { code: "cancelled", message: "Desktop startup was stopped", retryable: false } };
const remoteUrl = z.url().max(2048).refine(value => {
 if (!URL.canParse(value)) return false;
 const url = new URL(value);
 return url.protocol === "https:" && !url.username && !url.password;
});
/** Development only: the Vite dev server that npm run desktop:dev starts on loopback. */
const devServerUrl = z.url().max(2048).refine(value => {
 const url = new URL(value);
 return url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port !== "" && !url.username && !url.password;
});
const absolutePath = z.string().min(1).max(4096).refine(value => isAbsolute(value) && !value.includes("\0"));
const configuration = z.discriminatedUnion("mode", [
 z.strictObject({ mode: z.literal("remote"), studioUrl: remoteUrl }),
 z.strictObject({ mode: z.literal("local-sandbox"), nodeExecutable: absolutePath, serverEntry: absolutePath, stateRoot: absolutePath }),
]);

/** Relocatable local startup defaults; retains existing state and sealed credentials.
 * @returns The four OM environment fields; pure, with no filesystem access.
 * @example packagedEnv({ resourcesPath: "/Applications/Open Marketing.app/Contents/Resources", home: "/Users/owner" });
 * @complexity O(1) path joins, bounded by input path lengths.
 */
export function packagedEnv(required: { resourcesPath: string; home: string }, optional: { platform?: NodeJS.Platform } = {}): NodeJS.ProcessEnv {
 return {
  OM_MODE: "local-sandbox",
  OM_NODE_EXECUTABLE: join(required.resourcesPath, optional.platform === "win32" ? "node/node.exe" : "node/bin/node"),
  OM_SERVER_ENTRY: join(required.resourcesPath, "om/apps/server/dist/composition/serve.js"),
  OM_STATE_ROOT: join(required.home, ".open-marketing"),
 };
}

/** Inert shell lifecycle; ready server precedes window, shutdown cancels boot.
 * Remote services are never started/stopped. Repeated calls share in-flight work.
 * @returns start/stop with typed startup and cleanup failures; no API restart.
 * @example createDesktopApp({ host, children }).start();
 * @complexity O(1) owned state, excluding injected lifecycle calls.
 */
type AttachBrowser = (required: { channel: ServerChannel }) => { close(): void };
type CrashReport = { kind: "renderer" | "child"; reason: string; exitCode: number; process?: string };

export function createDesktopApp(required: { host: ElectronHostPort; studioUrl?: string; attachBrowser?: AttachBrowser; attachReminders?: AttachBrowser; onStartupCleanupFailure?: (error: AppError) => void } & (
 { mode?: "local-sandbox"; children: ChildSupervisorPort } | { mode: "remote"; children?: ChildSupervisorPort }
)): { start(): Promise<Outcome<void>>; stop(): Promise<Outcome<void>>; reopen(): Promise<Outcome<void>>;
 /** A new single-use link for signing in from a browser. Requires an active local server. */
 signInLink(): Promise<Outcome<string>>;
 /** Hands a window or helper process crash to the owned local server, which keeps it. */
 reportCrash(required: CrashReport): void } {
 let starting: Promise<Outcome<void>> | undefined;
 let stopping: Promise<Outcome<void>> | undefined;
 let stopped = false;
 let unsubscribe = () => {};
 let terminal: Outcome<void> | undefined;
 let browser: { close(): void } | undefined;
 let reminders: { close(): void } | undefined;
 let channel: ServerChannel | undefined;
 const { mode, children } = required;

 /** Attempt both owned resources; a failed window close must not leak the server. */
 async function cleanup(): Promise<Outcome<void>> {
  browser?.close();
  reminders?.close();
  const closed = await required.host.close({});
  if (mode === "remote") return closed;
  const reaped = await children.stop({ child: "server" });
  if (!reaped.ok) return reaped;
  return closed;
 }

 /** Subscribe before opening; replay makes an exit immediately after readiness observable. */
 async function startLocal(input: { children: ChildSupervisorPort }): Promise<Outcome<string>> {
  const ready = await input.children.start({ child: "server" });
  if (!ready.ok) return ready;
  if (stopped) return cancelled;
  // The in-app browser is driven only by the owned local server, over its IPC channel.
  channel = ready.value.channel;
  if (ready.value.channel && required.attachBrowser) browser = required.attachBrowser({ channel: ready.value.channel });
  if (ready.value.channel) reminders = required.attachReminders?.({ channel: ready.value.channel });
  unsubscribe = ready.value.onExit({ listener: outcome => {
   terminal = outcome;
   void stop();
  } });
  return { ok: true, value: ready.value.studioUrl };
 }

 /** Resolve readiness, open studio, and recheck cancellation after the asynchronous load. */
 async function startNow(): Promise<Outcome<void>> {
  let url: Outcome<string>;
  if (mode === "remote") url = resolveRemote({ studioUrl: required.studioUrl });
  else url = await startLocal({ children });
  if (!url.ok) return failStart({ failure: url });
  if (stopped) return terminal ?? cancelled;
  const opened = await required.host.open({ studioUrl: url.value });
  if (!opened.ok) return failStart({ failure: opened });
  if (stopped) return terminal ?? cancelled;
  return success;
 }

 async function failStart(input: { failure: Outcome<void> }): Promise<Outcome<void>> {
  const cleaned = await cleanup();
  if (!cleaned.ok) required.onStartupCleanupFailure?.(cleaned.error);
  return input.failure;
 }

 function start(): Promise<Outcome<void>> {
  if (stopped) return Promise.resolve(cancelled);
  starting ??= startNow();
  return starting;
 }

 /** Stop children before waiting for boot so a pending ready signal cannot deadlock quit. */
 function stop(): Promise<Outcome<void>> {
  stopped = true;
  unsubscribe();
  stopping ??= stopNow();
  return stopping;
 }

 async function stopNow(): Promise<Outcome<void>> {
  const cleaned = await cleanup();
  await starting;
  const closed = await required.host.close({});
  if (!cleaned.ok) return cleaned;
  return closed;
 }

 const signInLink = async (): Promise<Outcome<string>> => {
  if (stopped || !channel) return { ok: false, error: { code: "unavailable", message: "An active local server is required to create a sign-in link", retryable: false } };
  return requestSignInLink({ channel });
 };
 const reportCrash = ({ kind, ...crash }: CrashReport) => { channel?.send({ message: { om: "crash", t: kind, ...crash } }); };
 return { start, stop, signInLink, reportCrash, reopen: () => stopped ? Promise.resolve(cancelled) : required.host.reopen() };
}

/** Remote connections require HTTPS and use the server's sign-in flow. */
function resolveRemote(required: { studioUrl?: string }): Outcome<string> {
 const parsed = remoteUrl.safeParse(required.studioUrl);
 if (!parsed.success) return { ok: false, error: { code: "invalid_input", message: "Remote desktop requires an HTTPS studio URL without credentials", retryable: false } };
 return { ok: true, value: parsed.data };
}

/** Sole executable composition: parse selected environment fields, construct adapters.
 * No paths/ports are guessed. Missing configuration fails before spawning or opening.
 * @returns An inert desktop lifecycle, or a safe configuration failure.
 * @complexity O(1) bounded configuration and adapter construction.
 */
export function composeDesktop(required: { env: NodeJS.ProcessEnv; server: ServerEffects; electron: ElectronEffects; partition: string; onStartupCleanupFailure?: (error: AppError) => void; showError: (required: AppError) => void }, optional: { studioDevUrl?: string; browser?: BrowserHostEffects; reminders?: ReminderEffects } = {}): Outcome<ReturnType<typeof createDesktopApp>> {
 const mode = required.env.OM_MODE ?? "local-sandbox";
 let input: unknown;
 if (mode === "remote") input = { mode, studioUrl: required.env.OM_STUDIO_URL };
 else input = { mode, nodeExecutable: required.env.OM_NODE_EXECUTABLE, serverEntry: required.env.OM_SERVER_ENTRY, stateRoot: required.env.OM_STATE_ROOT };
 const parsed = configuration.safeParse(input);
 if (!parsed.success) return { ok: false, error: { code: "invalid_input", message: "Set OM_MODE=remote and OM_STUDIO_URL (HTTPS), or absolute OM_NODE_EXECUTABLE, OM_SERVER_ENTRY, OM_STATE_ROOT for local-sandbox", retryable: false } };
 const devServer = devServerUrl.safeParse(optional.studioDevUrl);
 if (optional.studioDevUrl !== undefined && !devServer.success) return { ok: false, error: { code: "invalid_input", message: "OM_STUDIO_DEV_URL must be http://127.0.0.1:<port>/", retryable: false } };
 const host = createElectronHost({ ...required.electron, partition: required.partition }, { devServer: devServer.data, localFolders: parsed.data.mode === "local-sandbox" });
 if (parsed.data.mode === "remote") return { ok: true, value: createDesktopApp({ host, ...parsed.data, onStartupCleanupFailure: required.onStartupCleanupFailure }) };
 const supervisor = createServerSupervisor({ ...required.server, ...parsed.data });
 let closing = false;
 const children: ChildSupervisorPort = {
  async start(input) {
   const result = await supervisor.start(input);
   if (result.ok) result.value.onExit({ listener: outcome => {
    if (!closing && !outcome.ok) required.showError(outcome.error);
   } });
   return result;
  },
  stop(input) { closing = true; return supervisor.stop(input); },
 };
 const effects = optional.browser;
 const downloadsDir = join(parsed.data.stateRoot, "browser-downloads");
 const attachBrowser: AttachBrowser | undefined = effects && (input => createBrowserHost({ ...effects, channel: input.channel, downloadsDir }));
 const reminderEffects = optional.reminders;
 const attachReminders: AttachBrowser | undefined = reminderEffects && (input => createReminderNotifications({ ...reminderEffects, channel: input.channel }));
 return { ok: true, value: createDesktopApp({ host, children, attachBrowser, attachReminders, onStartupCleanupFailure: required.onStartupCleanupFailure }) };
}
