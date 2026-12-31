/** Automatic updates for the packaged desktop app.
 * The lifecycle, controller and manual check are Jini's (`@jini-ai/desktop-host`); this module only
 * binds them to Open Marketing's skip policy, wording and log lines. Imports and factories start
 * nothing: `start()` on the returned updater is the only effect, and main.ts calls it.
 */
import type { AppUpdater } from "electron-updater";
import { z } from "zod";
import {
 createDesktopUpdater, createUpdateCheckNow, explainOthersOpen, isNetworkUpdateError, promptUpdateReady,
 showNativeNotice, updaterSkipReason as evaluateUpdaterEnvironment,
} from "@jini-ai/desktop-host/electron/updates";
import type {
 CheckableUpdater, DesktopUpdater, NativeDialogPort, UpdateCheckCopy, UpdateCheckOutcome, UpdateNotice, UpdateNoticeArgs,
 UpdateReadyPromptCopy, WindowListPort,
} from "@jini-ai/desktop-host/electron/updates";
import { createAutoUpdateController } from "@jini-ai/desktop-host/shell/auto-update-controller";
import type { AutoUpdateControllerDeps } from "@jini-ai/desktop-host/shell/auto-update-controller";

/** Set to 1 to run no updater (the install smoke test does, so it never reaches the network). */
export const disableUpdaterEnv = "OM_DESKTOP_DISABLE_UPDATER";

/** electron-updater's `autoUpdater`, as both the controller and a manual check use it. */
export type NativeUpdater = AutoUpdateControllerDeps["updater"] & CheckableUpdater & Pick<AppUpdater, "on">;

/** Why this launch runs no updater, or null when it may. One gate for launch and the manual check.
 * Only packaged macOS and Windows builds exist on the release feed; dev launches never check.
 * @example updaterSkipReason({ isPackaged: false, platform: "darwin", env: {} }); // "not packaged (dev launch)"
 * @complexity O(1).
 */
export function updaterSkipReason(required: { isPackaged: boolean; platform: NodeJS.Platform; env: NodeJS.ProcessEnv }, optional: { windowsStore?: boolean } = {}): string | null {
 return evaluateUpdaterEnvironment({
  environment: {
   isPackaged: required.isPackaged,
   windowsStore: optional.windowsStore === true,
   platform: required.platform,
   disabledByEnv: required.env[disableUpdaterEnv] === "1",
   // The headless install smoke test is the only self-test launch; it sets the disable variable.
   selftest: false,
  },
  supportedPlatforms: ["darwin", "win32"],
  reasons: {
   notPackaged: "not packaged (dev launch)",
   windowsStore: "Microsoft Store build (the Store updates it)",
   unsupportedPlatform: ({ platform }) => `no published build for ${platform}`,
   disabled: `${disableUpdaterEnv}=1`,
   selftest: "self-test launch",
  },
 });
}

const readyCopy: UpdateReadyPromptCopy = {
 message: "An update to Open Marketing is ready",
 detail: ({ version }) => `Open Marketing ${version} has finished downloading. Restart to finish updating, or choose Later and it installs when you quit.`,
 restartLabel: "Restart",
 laterLabel: "Later",
};

const othersOpenCopy = {
 message: "Close the other Open Marketing windows first",
 detail: ({ count }: { count: number }) => `${count === 1 ? "Another copy" : `${count} other copies`} of Open Marketing ${count === 1 ? "is" : "are"} open. Close ${count === 1 ? "it" : "them"}, then restart to update.`,
};

/** Plain guidance for an updater failure; raw diagnostics only reach the log. */
function plainUpdateError(required: { message: string }, optional: { operation?: "check" | "download" } = {}): string {
 if (isNetworkUpdateError({ message: required.message })) return "Open Marketing couldn’t reach the update server. Check your internet connection and try again.";
 return optional.operation === "download"
  ? "Open Marketing couldn’t download the update. Choose Check for Updates to try again."
  : "Open Marketing couldn’t check for updates. Try Check for Updates again in a few minutes.";
}

type VersionOutcome = Extract<UpdateCheckOutcome, { kind: "up-to-date" | "downloading" | "available" }>;

function versionNotice(required: { outcome: VersionOutcome; currentVersion: string }): UpdateNotice {
 const { outcome, currentVersion } = required;
 if (outcome.kind === "up-to-date") return { type: "info", message: `You’re up to date (${outcome.version})`, detail: "This is the newest version of Open Marketing." };
 if (outcome.kind === "downloading") return { type: "info", message: `Downloading Open Marketing ${outcome.version}…`, detail: `You have ${currentVersion}. Open Marketing asks you to restart when the download finishes.` };
 return { type: "info", message: `Open Marketing ${outcome.version} is available`, detail: `You have ${currentVersion}. Automatic updates are off for this launch.` };
}

/** What the person reads for each outcome of Check for Updates…; `ready` reuses the restart prompt. */
export function updateCheckNotice(required: UpdateNoticeArgs): UpdateNotice | null {
 const { outcome, currentVersion, isPackaged, errorMessage = "", errorDetails = "" } = required;
 switch (outcome.kind) {
  case "ready": return null;
  case "unavailable": return isPackaged
   ? { type: "info", message: "Updates are off for this copy of Open Marketing", detail: `Reason: ${outcome.reason}.` }
   : { type: "info", message: "Updates only work in the installed app", detail: `This is a development copy of Open Marketing (${currentVersion}).` };
  case "error": return { type: "error", message: "Couldn’t check for updates", detail: plainUpdateError({ message: errorMessage }) + errorDetails };
  default: return versionNotice({ outcome, currentVersion });
 }
}

const errorText = (required: { error: unknown }): string => required.error instanceof Error ? required.error.message : String(required.error);

/** Every notice the manual check can show. Details are the updater's message, kept out of the dialog headline. */
export const updateCheckCopy: UpdateCheckCopy = {
 notice: updateCheckNotice,
 downloadFailed: ({ version, error }) => ({
  type: "error",
  message: `Couldn’t download Open Marketing ${version}`,
  detail: `${plainUpdateError({ message: errorText({ error }) }, { operation: "download" })}\n\nDetails: ${errorText({ error })}`,
 }),
 checkFailedDetails: ({ error }) => `\n\nDetails: ${errorText({ error })}`,
};

/** Everything the Electron entry supplies; nothing here imports Electron. */
export interface UpdateHostPorts<W> {
 isPackaged: boolean;
 platform: NodeJS.Platform;
 env: NodeJS.ProcessEnv;
 windowsStore?: boolean;
 currentVersion: () => string;
 /** Resolves electron-updater's `autoUpdater`. Called only after the skip gate passes, so a dev launch never loads it. */
 loadNativeUpdater: () => Promise<NativeUpdater>;
 /** True until a quit drain begins. */
 quitIdle: () => boolean;
 /** Controller inputs read when a controller is created: platform, pid, presence dir, clock, quit, log. */
 controllerDeps: () => Omit<AutoUpdateControllerDeps, "updater" | "promptUpdateReady" | "explainOthersOpen">;
 dialog: NativeDialogPort<W>;
 windows: WindowListPort<W>;
 log: (required: { message: string }) => void;
}

type UpdateState = UpdateCheckOutcome | { kind: "idle" | "checking" };
const releaseVersion = z.string().max(128).regex(/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.+-]+)?$/);

/** Keep only the last display outcome. Jini alone decides readiness and installation. */
function displayState(required: { outcome: UpdateState }): UpdateState {
 const { outcome } = required;
 return "version" in outcome && !releaseVersion.safeParse(outcome.version).success ? { kind: "error" } : outcome;
}

export interface DesktopUpdates {
 getUpdateState: () => UpdateState;
 installAndRestart: () => boolean;
 updater: DesktopUpdater<NativeUpdater>;
 /** One manual check; repeat calls while it runs join it. Resolves when its notice has been shown. */
 checkNow: () => Promise<UpdateCheckOutcome>;
}

/** Bind Jini's updater lifecycle and manual check to Open Marketing. Updates default on and there is
 * no Settings toggle yet, so the preference reads true and a save has nothing to persist.
 * @example createDesktopUpdates({ ports }).updater.startInBackground();
 * @complexity O(1) per call beyond the injected ports.
 */
export function createDesktopUpdates<W>(required: { ports: UpdateHostPorts<W> }, optional: { createController?: typeof createAutoUpdateController } = {}): DesktopUpdates {
 const { ports } = required;
 const { createController = createAutoUpdateController } = optional;
 const skipReason = () => updaterSkipReason({ isPackaged: ports.isPackaged, platform: ports.platform, env: ports.env }, { windowsStore: ports.windowsStore === true });
 const automaticUpdates = () => true;
 let last: UpdateState = { kind: "idle" };
 const failed = () => { last = { kind: "error" }; };
 // Observe the same native events for scheduled and menu checks, once per controller.
 function observe({ native }: { native: NativeUpdater }): void {
  native.on("checking-for-update", () => { last = { kind: "checking" }; });
  native.on("update-available", info => { last = { kind: "downloading", version: info.version }; });
  native.on("update-not-available", () => { last = { kind: "up-to-date", version: ports.currentVersion() }; });
  native.on("error", failed);
 }
 const prompt = ({ version }: { version: string }) => promptUpdateReady({ dialog: ports.dialog, windows: ports.windows, automaticUpdates, version, copy: readyCopy });
 const updater = createDesktopUpdater({ ports: {
  automaticUpdates,
  saveAutomaticUpdates: () => {},
  skipReason,
  loadNativeUpdater: ports.loadNativeUpdater,
  quitIdle: ports.quitIdle,
  promptUpdateReady: prompt,
  createController: ({ updater: native, promptUpdateReady: ready }) => {
   observe({ native });
   return createController({
    ...ports.controllerDeps(), updater: native, promptUpdateReady: ready,
    explainOthersOpen: ({ count }) => explainOthersOpen({ dialog: ports.dialog, count, copy: othersOpenCopy }),
   });
  },
  reporter: {
   skipped: ({ reason }) => ports.log({ message: `auto-update off: ${reason}` }),
   startFailed: ({ error }) => { failed(); ports.log({ message: `auto-update not started: ${errorText({ error })}` }); },
  },
 } });
 const { checkNow } = createUpdateCheckNow({
  isPackaged: ports.isPackaged,
  currentVersion: ports.currentVersion,
  skipReason,
  automaticUpdates,
  readyVersion: updater.readyVersion,
  loadUpdater: updater.loadUpdaterForCheck,
  showReadyPrompt: updater.showReadyPrompt,
  notify: notice => showNativeNotice({ dialog: ports.dialog, windows: ports.windows, notice, okLabel: "OK" }),
  log: ports.log,
  copy: updateCheckCopy,
  describeErrorForLog: errorText,
  describeErrorMessage: errorText,
 });
 function getUpdateState(): UpdateState {
  const reason = skipReason();
  if (reason !== null) return { kind: "unavailable", reason };
  const version = updater.readyVersion();
  return displayState({ outcome: version === null ? last : { kind: "ready", version } });
 }
 function installAndRestart(): boolean {
  if (!ports.quitIdle() || getUpdateState().kind !== "ready") return false;
  updater.state.controller?.requestRestart();
  return true;
 }
 return { updater, getUpdateState, installAndRestart, checkNow: async () => {
  const outcome = await checkNow();
  last = outcome;
  return outcome;
 } };
}
