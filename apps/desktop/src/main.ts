import type { AppError } from "@open-marketing/contracts";
/** Electron executable entry; all Node/Electron effects enter the sole composition root here. */
import { app, BrowserWindow, dialog, Menu, Notification, screen, session, shell } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { claimSingleInstanceLock } from "@jini-ai/desktop-host";
import { createElectronShellPort } from "@jini-ai/desktop-host/electron";
import { presenceDirPath } from "@jini-ai/desktop-host/electron/updates";
import { registerSpellCheckContextMenu } from "@jini-ai/desktop-host/shell/spellcheck-menu";
import { decideBeforeQuit, routeQuitSignals } from "@jini-ai/desktop-host/shutdown";
import type { Outcome } from "@open-marketing/contracts";
import { composeDesktop, packagedEnv, type createDesktopApp } from "./composition/index.js";
import { initialWindowBounds, type ElectronEffects } from "./electron-host.js";
import { createSignalGroup } from "./process-group.js";
import { buildMenuTemplate } from "./app-menu.js";
import { spellCheckLabels } from "./spellcheck-labels.js";
import { bindUpdateBridge } from "./update-bridge.js";
import { createDesktopUpdates } from "./updates.js";
import { localPortCandidates, localPortFirst, localPortRangeLabel, pickLocalPort } from "./local-port.js";
import { showBootFailure } from "./boot-failure.js";
import { shellFailureCause } from "./failure-cause.js";
import { browserPartition } from "./browser-host.js";
import { createDesktopLog } from "./desktop-log.js";
import { claimOrReport, namedQuit } from "./exit-reasons.js";
import type { ReminderEffects } from "./reminder-notifications.js";
import { activateAction, quitsWhenLastWindowCloses } from "./lifecycle.js";
import { markRun } from "./run-marker.js";
import { announceStarting, type StartingWindow } from "./starting-window.js";
import { boundsKey, createBoundsStore, rememberWindowBounds, startupBounds } from "./window-bounds.js";

// Keep the origin stable: localStorage preferences are scoped to session AND origin.
// 43120 first; if taken, the next free slot in the range (each slot is a stable origin).
let localServerPort: number = localPortFirst;
const studioPartition = "persist:om-desktop";

let desktop: ReturnType<typeof createDesktopApp> | undefined;
let quitting: Promise<void> | undefined;
let finished = false;
let studioStarted = false;
let primaryWindow: BrowserWindow | undefined;
let updates: ReturnType<typeof createDesktopUpdates> | undefined;
let browserSignIn: Promise<void> | undefined;

const pickFolder: NonNullable<ElectronEffects['pickFolder']> = ({ window }) => createElectronShellPort({
 shell: { openExternal: ({ url }) => shell.openExternal(url), openPath: ({ path }) => shell.openPath(path) },
 app: { requestSingleInstanceLock: () => app.requestSingleInstanceLock(), quit: () => app.quit(),
  on: ({ event, listener }) => { app.on(event, listener); }, getRecentDocuments: () => app.getRecentDocuments() },
 dialog: { showOpenDialog: (_required, options) => dialog.showOpenDialog(window, { ...options, properties: ['openDirectory'] }) },
}).openFolderDialog({});

/** Local-only log under the app's logs path; created on first use because getPath("logs") needs no ready event. */
const logTarget = {
 directory: app.getPath("logs"),
 now: () => new Date(),
 files: {
  makeDirectory: ({ path }) => { mkdirSync(path, { recursive: true, mode: 0o700 }); },
  append: ({ path, text }) => { appendFileSync(path, text, { mode: 0o600 }); },
  size: ({ path }) => { try { return statSync(path).size; } catch { /* A missing log has no bytes to rotate. */ return 0; } },
  rename: ({ from, to }) => { renameSync(from, to); },
  remove: ({ path }) => { rmSync(path, { force: true }); },
 },
} satisfies Parameters<typeof createDesktopLog>[0];
const log = createDesktopLog(logTarget);
const serverLog = createDesktopLog(logTarget, { name: "server" });

const openLogFolder = () => { void shell.openPath(app.getPath("logs")); };

/** Plain-language failure window with Open log folder and Quit; the message is logged first. */
function showError(required: AppError): void {
 showBootFailure(required, {
  log: ({ message }) => log.error({ message }),
  openLogFolder,
  quit: () => quitFor({ reason: "Quit in the start failure window" })(),
  createWindow: options => {
   const window = new BrowserWindow({ ...options, show: false, resizable: false, minimizable: false, maximizable: false,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
   return {
    loadUrl: ({ url }) => window.loadURL(url),
    onNavigate: ({ listener }) => { window.webContents.on("will-navigate", listener); },
    onClosed: ({ listener }) => { window.on("closed", listener); },
    show: () => { if (!window.isDestroyed()) window.show(); },
   };
  },
 });
}

const boundsStore = createBoundsStore({ files: {
 read: ({ path }) => { try { return readFileSync(path, "utf8"); } catch { /* Without saved bounds the window opens at its default size. */ return undefined; } },
 write: ({ path, text }) => { writeFileSync(path, text, { mode: 0o600 }); },
} });

/** Studio's own window: remembered bounds, spelling/copy/paste context menu and crash logging. */
function onStudioWindowCreated({ window }: { window: BrowserWindow }): void {
 const key = boundsKey({ userDataDir: app.getPath("userData") });
 const tracked = {
  getNormalBounds: () => window.getNormalBounds(),
  isMinimized: () => window.isMinimized(),
  onGeometryChange: ({ listener }: { listener: () => void }) => { window.on("resize", listener); window.on("move", listener); },
  onClose: ({ listener }: { listener: () => void }) => { window.on("close", listener); },
 };
 rememberWindowBounds({ window: tracked, store: boundsStore, key, schedule: ({ callback, delayMs }) => { const timer = setTimeout(callback, delayMs); return () => clearTimeout(timer); } });
 registerSpellCheckContextMenu({ labels: spellCheckLabels, webContents: window.webContents, menuBuilder: Menu });
}

async function openSignInLink(): Promise<void> {
 const result = await desktop?.signInLink();
 if (!result) { log.error({ message: "sign-in [unavailable]: The local server is still starting" }); return; }
 if (!result.ok) {
  const { code, message, cause } = result.error;
  log.error({ message: `sign-in [${code}]: ${message}${cause ? ` (${cause})` : ""}` });
  return;
 }
 try { await shell.openExternal(result.value); }
 catch (error) {
  log.error({ message: `sign-in [unavailable]: The default browser could not open the sign-in link (${shellFailureCause({ error })})` });
 }
}

/** One sign-in link at a time, so repeated clicks open one browser tab. */
function openSignInOnce(): void {
 if (browserSignIn) return;
 browserSignIn = openSignInLink().finally(() => { browserSignIn = undefined; });
}

function openSettings(): void {
 if (!primaryWindow || primaryWindow.isDestroyed()) return;
 focusPrimaryWindow();
 // Studio routes by hash; this only changes the page the already-loaded Studio shows.
 void primaryWindow.webContents.executeJavaScript('location.hash = "settings"', true)
  .catch((error: unknown) => { console.log(`[om-desktop] could not open Settings: ${error instanceof Error ? error.message : 'unknown error'}`); });
}

function openReminder(): void {
 if (!primaryWindow || primaryWindow.isDestroyed()) return;
 void primaryWindow.webContents.executeJavaScript('location.hash = "activity?tab=alerts"', true)
  .catch((error: unknown) => { log.error({ message: `could not open the reminder: ${shellFailureCause({ error })}` }); });
}

const reminderEffects: ReminderEffects = {
 notifications: {
  isSupported: () => Notification.isSupported(),
  create: required => {
   const notification = new Notification(required);
   return {
    on: ({ event, listener }: { event: "click" | "close" | "failed"; listener: (args: { error: string }) => void }) => {
     if (event === "failed") notification.on("failed", (_event, error) => listener({ error }));
     else if (event === "click") notification.on("click", () => listener({ error: "" }));
     else notification.on("close", () => listener({ error: "" }));
    },
    show: () => notification.show(),
   };
  },
 },
 // macOS keeps the app running after its window closes; a clicked reminder brings it back.
 resolveWindow: async () => {
  if (!primaryWindow || primaryWindow.isDestroyed()) await desktop?.reopen();
  return primaryWindow;
 },
 openReminder,
 log: ({ message }) => log.error({ message }),
};

/** Native quit waits for bounded owned-child cleanup; cleanup errors are shown explicitly. */
async function quit(): Promise<void> {
 const result = await desktop?.stop();
 if (result && !result.ok) showError(result.error);
 finished = true;
 app.quit();
}

function requestQuit(): void {
 // Assign the shared promise before destroying windows can reenter through Electron events.
 if (!finished) quitting ??= Promise.resolve().then(quit);
}

const quitFor = ({ reason }: { reason: string }) => namedQuit({ reason, quit: requestQuit, report: required => log.info(required) });

function focusPrimaryWindow(): void {
 if (!primaryWindow || primaryWindow.isDestroyed()) return;
 if (primaryWindow.isMinimized()) primaryWindow.restore();
 primaryWindow.focus();
}

/** True when a loopback listener can bind the port right now (probe socket closed again). */
function isPortFree({ port }: { port: number }): Promise<boolean> {
 return new Promise(resolve => {
  const probe = createServer();
  probe.once("error", () => resolve(false));
  probe.listen(port, "127.0.0.1", () => probe.close(error => resolve(!error)));
 });
}

/** Choose the first free loopback port in the range; the server still owns its actual bind.
 * @returns The chosen port (stored for the server env) or a boot failure naming the range.
 */
async function checkLocalPort(): Promise<Outcome<void>> {
 const port = await pickLocalPort({ ports: localPortCandidates() }, { isFree: isPortFree });
 if (port === undefined) {
  const message = `Local server ports ${localPortRangeLabel()} are all in use. Close the other Open Marketing processes and reopen Open Marketing.`;
  return { ok: false, error: { code: "unavailable", message, retryable: false } };
 }
 localServerPort = port;
 return { ok: true, value: undefined };
}

/** Local CLIs find the owner's sign-in, and installed Chrome connects to the X11 session. */
const hostLoginKeys = ["PATH", "HOME", "USER", "LANG", "LC_ALL", "LC_CTYPE", "CLAUDE_CONFIG_DIR", "CODEX_HOME", "XDG_CONFIG_HOME", "DISPLAY", "XAUTHORITY",
 // Windows: the runtime, networking and per-user paths need these; none carries a credential.
 "SystemRoot", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "PATHEXT", "COMSPEC", "ProgramData", "ProgramFiles", "windir"] as const;
const hostLoginEnvironment = () => Object.fromEntries(hostLoginKeys.flatMap(key => process.env[key] ? [[key, process.env[key]]] : []));

/** Development builds may forward the one explicit paused-campaign flag; packaged apps never do. */

/** Development only (npm run desktop:dev): Studio comes from Vite through the server; packaged apps never read it. */
const studioDevUrl = !app.isPackaged && process.env.OM_STUDIO_DEV_URL ? process.env.OM_STUDIO_DEV_URL : undefined;
const studioDevServer = () => studioDevUrl ? { OM_STUDIO_DEV_URL: studioDevUrl } : {};
const serverDevLoader = studioDevUrl && process.env.OM_DEV_SERVER_LOADER;

/** Source launches may opt into a full trace. Otherwise the server keeps metadata beside the app DB.
 * A full or read-only disk must not stop startup. The server handles that fallback too. */
function localTraceEnvironment({ env }: { env: NodeJS.ProcessEnv }) {
 const child = { ...env };
 const { OM_TRACE_PATH, OM_TRACE_SCENARIO, OM_TRACE_COMMIT, NODE_ENV } = process.env;
 delete child.OM_TRACE_PATH;
 delete child.OM_TRACE_SCENARIO;
 delete child.OM_TRACE_COMMIT;
 delete child.OM_TRACE_CAPTURE;
 if (app.isPackaged || !OM_TRACE_PATH) return child;
 return { ...child, OM_TRACE_PATH, OM_TRACE_SCENARIO, OM_TRACE_COMMIT, NODE_ENV: studioDevUrl ? 'development' : NODE_ENV };
}

function diagnosticStorageEnvironment() {
 return {
  OM_DESKTOP_LOGS: app.getPath("logs"),
  OM_DESKTOP_CRASH_DUMPS: app.getPath("crashDumps"),
  OM_DESKTOP_SESSION_DATA: app.getPath("sessionData"),
  OM_DESKTOP_CACHE_PARTITIONS: [studioPartition, browserPartition].map(name => name.slice("persist:".length)).join(","),
 };
}

/** Packaged apps take the bundle icon; a source run would otherwise show Electron's default in the Dock. */
function showSourceRunDockIcon(): void {
 if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(fileURLToPath(new URL("../build/icon.png", import.meta.url)));
}

/** Jini's updater bound to this app. Nothing runs until `updater.startInBackground()`; a dev, unsupported or disabled launch stops at its skip gate. */
function createUpdates(): NonNullable<typeof updates> {
 return createDesktopUpdates({ ports: {
  isPackaged: app.isPackaged,
  platform: process.platform,
  env: process.env,
  windowsStore: process.windowsStore,
  currentVersion: () => app.getVersion(),
  loadNativeUpdater: async () => (await import("electron-updater")).default.autoUpdater,
  quitIdle: () => !quitting && !finished,
  controllerDeps: () => ({
   platform: process.platform,
   pid: process.pid,
   presenceDir: presenceDirPath({ userDataDir: app.getPath("userData"), directoryName: "update-presence" }),
   now: () => Date.now(),
   // Same shutdown path as any quit: before-quit drains the server, then the installer takes over.
   quit: () => app.quit(),
   log: ({ message }) => console.log(`[om-desktop] ${message}`),
  }),
  dialog,
  windows: BrowserWindow,
  log: ({ message }) => console.log(`[om-desktop] ${message}`),
 } });
}

/** Crashes of a renderer or any Electron child process are logged and kept in the local trace log. */
function logProcessCrashes(): void {
 app.on("render-process-gone", (_event, _contents, details) => {
  log.error({ message: `render-process-gone reason=${details.reason} exitCode=${details.exitCode}` });
  if (details.reason !== "clean-exit") desktop?.reportCrash({ kind: "renderer", reason: details.reason, exitCode: details.exitCode });
 });
 app.on("child-process-gone", (_event, details) => {
  log.error({ message: `child-process-gone type=${details.type} reason=${details.reason} exitCode=${details.exitCode}` });
  if (details.reason !== "clean-exit") desktop?.reportCrash({ kind: "child", reason: details.reason, exitCode: details.exitCode, process: details.type });
 });
}

/** A run that never reaches the quit event is reported at the next start. */
function recordUncleanRuns(): void {
 const release = markRun({
  path: join(app.getPath("userData"), "running-marker"),
  files: {
   read: ({ path }) => { try { return readFileSync(path, "utf8"); } catch { /* An unreadable marker provides no evidence of a previous crash. */ return undefined; } },
   write: ({ path, text }) => { mkdirSync(app.getPath("userData"), { recursive: true }); writeFileSync(path, text, { mode: 0o600 }); },
   remove: ({ path }) => { rmSync(path, { force: true }); },
  },
  now: () => new Date(),
  report: ({ message }) => log.error({ message }),
 });
 app.on("quit", release);
}

/** False when the local server cannot start. The failure is shown unless the app is already quitting. */
async function localPortReady(): Promise<boolean> {
 const available = await checkLocalPort();
 if (quitting || finished) return false;
 if (!available.ok) showError(available.error);
 return available.ok;
}

/** Resolve configured paths/environment after Electron readiness; no inherited server env. */
async function start(): Promise<void> {
 await app.whenReady();
 // Chromium installs its own SIGTERM/SIGINT/SIGHUP handlers during startup, replacing any set earlier; its
 // quit path left the process alive 15-45s after cleanup finished. Registering after ready puts Node's in place.
 // The graceful quit still runs desktop.stop() (process-group cleanup); the deadline is only the last resort.
 routeQuitSignals({ processLike: { on: ({ signal, listener }) => { process.on(signal, listener); } }, quit: quitFor({ reason: "a stop signal" }), forceExit: () => app.exit(0), deadlineMs: 30_000 });
 log.info({ message: `starting ${app.name} ${app.getVersion()} (${process.platform}-${process.arch}, packaged=${app.isPackaged})` });
 if (quitting || finished) return;
 showSourceRunDockIcon();
 updates = createUpdates();
 Menu.setApplicationMenu(Menu.buildFromTemplate(buildMenuTemplate({ platform: process.platform, appName: app.name, packaged: app.isPackaged }, { actions: {
  openSettings,
  checkForUpdates: () => { void updates?.checkNow(); },
  openExternal: ({ url }) => { void shell.openExternal(url); },
  openLogsFolder: openLogFolder,
  ...(process.env.OM_MODE === "remote" ? {} : { openInBrowser: openSignInOnce }),
 } })));
 const env = app.isPackaged ? { ...process.env, ...packagedEnv({ resourcesPath: process.resourcesPath, home: app.getPath("home") }, { platform: process.platform }) } : process.env;
 const composed = composeDesktop({
  env,
  partition: studioPartition,
  showError: error => {
   // Closing Studio after a server crash must leave the failure window available.
   studioStarted = false;
   showError(error);
  },
  onStartupCleanupFailure: error => log.error({ message: `startup cleanup failed [${error.code}]: ${error.message}` }),
  server: {
   platform: process.platform,
   spawn: required => spawn(required.nodeExecutable, serverDevLoader ? ["--import", serverDevLoader, required.serverEntry] : [required.serverEntry],
    { env: { ...hostLoginEnvironment(), ...localTraceEnvironment({ env: required.env }), OM_PORT: String(localServerPort), OM_APP_VERSION: app.getVersion(),
      OM_DESKTOP_STARTUP: JSON.stringify({ startedAt: Math.round(performance.timeOrigin), endedAt: Date.now() }),
      ...studioDevServer(), ...diagnosticStorageEnvironment() }, shell: false, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] }),
   signalGroup: createSignalGroup({
    platform: process.platform,
    kill: required => { process.kill(required.pid, required.signal); },
    taskkill: required => spawnSync("taskkill", ["/pid", String(required.pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }).status,
   }),
   schedule: required => { const timer = setTimeout(required.callback, required.delayMs); return () => clearTimeout(timer); },
   now: () => performance.now(),
   log: ({ message }) => log.error({ message }),
   logServer: ({ line }) => serverLog.info({ message: line }),
  },
  electron: {
   pickFolder,
   bindUpdates: required => { if (updates) bindUpdateBridge({ ...required, updates, app }); },
   screen,
   createSession: required => session.fromPartition(required.partition, { cache: false }),
   openExternal: ({ url }) => { void shell.openExternal(url); },
   onWindowCreated: onStudioWindowCreated,
   createWindow: required => {
    const fallback = initialWindowBounds({ workArea: screen.getPrimaryDisplay().workArea });
    const bounds = startupBounds({ store: boundsStore, key: boundsKey({ userDataDir: app.getPath("userData") }), displays: screen.getAllDisplays(), fallback });
    const window = new BrowserWindow({ ...required, ...bounds });
    primaryWindow = window;
    // The Studio window owns the app on Windows/Linux: closing it quits. On macOS the app stays for the dock.
    window.once("closed", () => { if (studioStarted && quitsWhenLastWindowCloses({ platform: process.platform })) quitFor({ reason: "the app window was closed" })(); });
    return window;
   },
  },
 }, { studioDevUrl, reminders: reminderEffects, browser: {
  createSession: required => session.fromPartition(required.partition),
  createWindow: required => new BrowserWindow(required),
  fromWebContents: required => BrowserWindow.fromWebContents(required.contents),
  makeDirectory: ({ path }) => { mkdirSync(path, { recursive: true, mode: 0o700 }); },
  chromeVersion: process.versions.chrome,
 } });
 if (!composed.ok) { showError(composed.error); return; }
 if (env.OM_MODE !== "remote" && !await localPortReady()) return;
 if (quitting || finished) return;
 desktop = composed.value;
 const starting = announceStarting({ systemLocale: app.getLocale() }, { createWindow: createStartingWindow,
  schedule: required => { const timer = setTimeout(required.callback, required.delayMs); return () => clearTimeout(timer); } });
 const result = await desktop.start();
 starting.dismiss();
 if (quitting || finished) return;
 if (!result.ok) { showError(result.error); return; }
 studioStarted = true;
 updates.updater.startInBackground();
}

/** The "still starting" window: a plain local page with no preload that cannot navigate anywhere. */
function createStartingWindow(required: { width: number; height: number; title: string }): StartingWindow {
 const window = new BrowserWindow({ ...required, show: false, resizable: false, maximizable: false, fullscreenable: false,
  webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false } });
 window.webContents.on("will-navigate", event => { event.preventDefault(); });
 return {
  loadUrl: ({ url }) => window.loadURL(url),
  show: () => window.show(),
  destroy: () => { if (!window.isDestroyed()) window.destroy(); },
 };
}

/** macOS dock click: focus the window, or reopen it after the user closed it. */
function onActivate(): void {
 const action = activateAction({ platform: process.platform, hasWindow: !!primaryWindow && !primaryWindow.isDestroyed(), running: desktop !== undefined && !quitting && !finished });
 if (action === "focus") focusPrimaryWindow();
 else if (action === "reopen") void desktop?.reopen().then(result => { if (!result.ok) log.error({ message: `reopen failed [${result.error.code}]: ${result.error.message}` }); });
}

// Electron event wrappers retain the foreign event ABI; lifecycle logic stays above.
const claimLock = () => claimSingleInstanceLock({ app: {
 requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
 quit: () => app.quit(),
 onSecondInstance: ({ listener }) => { app.on("second-instance", listener); },
}, onSecondInstance: focusPrimaryWindow });

if (claimOrReport({ claim: claimLock, report: required => log.info(required) })) {
 app.on("before-quit", event => {
  const action = decideBeforeQuit({ phase: finished ? "drained" : quitting ? "draining" : "idle", nothingToDrain: desktop === undefined });
  if (action === "proceed") {
   finished = true;
   // After the drain: true holds this quit while a downloaded update installs.
   if (updates?.updater.finalQuitHeldForUpdate()) event.preventDefault();
   return;
  }
  event.preventDefault();
  if (action === "drain") quitFor({ reason: "a quit request from the menu or the system" })();
 });
 app.on("will-quit", () => updates?.updater.willQuit());
 app.on("window-all-closed", () => { if (studioStarted && quitsWhenLastWindowCloses({ platform: process.platform })) quitFor({ reason: "every window was closed" })(); });
 app.on("activate", onActivate);
 logProcessCrashes();
 recordUncleanRuns();
 void start();
}
