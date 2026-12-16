/** Electron executable entry; all Node/Electron effects enter the sole composition root here. */
import { app, BrowserWindow, dialog, screen, session, shell } from "electron";
import { spawn, spawnSync } from "node:child_process";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { claimSingleInstanceLock } from "@jini-ai/desktop-host";
import { createElectronShellPort } from "@jini-ai/desktop-host/electron";
import { decideBeforeQuit } from "@jini-ai/desktop-host/shutdown";
import type { Outcome } from "@open-marketing/contracts";
import { composeDesktop, packagedEnv, type createDesktopApp } from "./composition/index.js";
import { initialWindowBounds, type ElectronEffects } from "./electron-host.js";
import { createSignalGroup } from "./process-group.js";

// Keep the origin stable: localStorage preferences are scoped to session AND origin.
const localServerPort = 43120;

let desktop: ReturnType<typeof createDesktopApp> | undefined;
let quitting: Promise<void> | undefined;
let finished = false;
let primaryWindow: BrowserWindow | undefined;

const pickFolder: NonNullable<ElectronEffects['pickFolder']> = ({ window }) => createElectronShellPort({
 shell: { openExternal: ({ url }) => shell.openExternal(url), openPath: ({ path }) => shell.openPath(path) },
 app: { requestSingleInstanceLock: () => app.requestSingleInstanceLock(), quit: () => app.quit(),
  on: ({ event, listener }) => { app.on(event, listener); }, getRecentDocuments: () => app.getRecentDocuments() },
 dialog: { showOpenDialog: (_required, options) => dialog.showOpenDialog(window, { ...options, properties: ['openDirectory'] }) },
}).openFolderDialog({});

function showError(required: { message: string }): void {
 dialog.showErrorBox("Open Marketing desktop", required.message);
}

/** Native quit waits for bounded owned-child cleanup; cleanup errors are shown explicitly. */
async function quit(): Promise<void> {
 const result = await desktop?.stop();
 if (result && !result.ok) showError({ message: result.error.message });
 finished = true;
 app.quit();
}

function requestQuit(): void {
 // Assign the shared promise before destroying windows can reenter through Electron events.
 if (!finished) quitting ??= Promise.resolve().then(quit);
}

function focusPrimaryWindow(): void {
 if (!primaryWindow || primaryWindow.isDestroyed()) return;
 if (primaryWindow.isMinimized()) primaryWindow.restore();
 primaryWindow.focus();
}

/** Probe the fixed loopback port before spawning; report collisions without changing origin.
 * The server still owns its actual bind, so this probe never substitutes for readiness.
 * @returns A safe native-boundary failure or success after closing the probe socket.
 */
function checkLocalPort(): Promise<Outcome<void>> {
 return new Promise(resolve => {
  const probe = createServer();
  probe.once("error", error => {
   const occupied = "code" in error && error.code === "EADDRINUSE";
   const message = occupied ? `Local server port ${localServerPort} is already in use. Close the other process and reopen Open Marketing.` : `Unable to use local server port ${localServerPort}.`;
   resolve({ ok: false, error: { code: "unavailable", message, retryable: false } });
  });
  probe.listen(localServerPort, "127.0.0.1", () => probe.close(error => {
   if (error) resolve({ ok: false, error: { code: "unavailable", message: "Unable to close the local port check", retryable: false } });
   else resolve({ ok: true, value: undefined });
  }));
 });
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

/** Only source launches forward the opt-in trace configuration to the local server. */
function localTraceEnvironment() {
 const { OM_TRACE_PATH, OM_TRACE_SCENARIO, OM_TRACE_COMMIT, NODE_ENV } = process.env;
 if (app.isPackaged || !OM_TRACE_PATH) return {};
 return { OM_TRACE_PATH, OM_TRACE_SCENARIO, OM_TRACE_COMMIT, NODE_ENV: studioDevUrl ? 'development' : NODE_ENV };
}

/** Packaged apps take the bundle icon; a source run would otherwise show Electron's default in the Dock. */
function showSourceRunDockIcon(): void {
 if (process.platform === "darwin" && !app.isPackaged) app.dock?.setIcon(fileURLToPath(new URL("../build/icon.png", import.meta.url)));
}

/** Resolve configured paths/environment after Electron readiness; no inherited server env. */
async function start(): Promise<void> {
 await app.whenReady();
 // Chromium installs its own SIGTERM/SIGINT/SIGHUP handlers during startup, replacing any set earlier; its
 // quit path left the process alive 15-45s after cleanup finished. Registering after ready puts Node's in place.
 for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(signal, requestQuit);
 if (quitting || finished) return;
 showSourceRunDockIcon();
 const env = app.isPackaged ? { ...process.env, ...packagedEnv({ resourcesPath: process.resourcesPath, home: app.getPath("home") }, { platform: process.platform }) } : process.env;
 const composed = composeDesktop({
  env,
  partition: "persist:om-desktop",
  showError,
  server: {
   platform: process.platform,
   spawn: required => spawn(required.nodeExecutable, serverDevLoader ? ["--import", serverDevLoader, required.serverEntry] : [required.serverEntry],
    { env: { ...hostLoginEnvironment(), ...required.env, OM_PORT: String(localServerPort), ...studioDevServer(), ...localTraceEnvironment() }, shell: false, detached: true, windowsHide: true, stdio: ["ignore", "pipe", "pipe", "ipc"] }),
   signalGroup: createSignalGroup({
    platform: process.platform,
    kill: required => { process.kill(required.pid, required.signal); },
    taskkill: required => spawnSync("taskkill", ["/pid", String(required.pid), "/T", "/F"], { windowsHide: true, timeout: 10_000 }).status,
   }),
   schedule: required => { const timer = setTimeout(required.callback, required.delayMs); return () => clearTimeout(timer); },
   now: () => performance.now(),
  },
  electron: {
   pickFolder,
   screen,
   createSession: required => session.fromPartition(required.partition, { cache: false }),
   createWindow: required => {
    const window = new BrowserWindow({ ...required, ...initialWindowBounds({ workArea: screen.getPrimaryDisplay().workArea }) });
    primaryWindow = window;
    window.once("closed", requestQuit); // the Studio window owns the app: open browser windows never keep it alive
    return window;
   },
  },
 }, { studioDevUrl, browser: {
  createSession: required => session.fromPartition(required.partition),
  createWindow: required => new BrowserWindow(required),
  fromWebContents: required => BrowserWindow.fromWebContents(required.contents),
  makeDirectory: async required => { await mkdir(required.path, { recursive: true, mode: 0o700 }); },
  chromeVersion: process.versions.chrome,
 } });
 if (!composed.ok) { showError({ message: composed.error.message }); requestQuit(); return; }
 if (env.OM_MODE !== "remote") {
  const available = await checkLocalPort();
  if (!available.ok) { showError({ message: available.error.message }); requestQuit(); return; }
 }
 if (quitting || finished) return;
 desktop = composed.value;
 const result = await desktop.start();
 if (!result.ok) { showError({ message: result.error.message }); requestQuit(); }
}

// Electron event wrappers retain the foreign event ABI; lifecycle logic stays above.
if (claimSingleInstanceLock({ app: {
 requestSingleInstanceLock: () => app.requestSingleInstanceLock(),
 quit: () => app.quit(),
 onSecondInstance: ({ listener }) => { app.on("second-instance", listener); },
}, onSecondInstance: focusPrimaryWindow })) {
 app.on("before-quit", event => {
  const action = decideBeforeQuit({ phase: finished ? "drained" : quitting ? "draining" : "idle", nothingToDrain: desktop === undefined });
  if (action === "proceed") { finished = true; return; }
  event.preventDefault();
  if (action === "drain") requestQuit();
 });
 app.on("window-all-closed", requestQuit);
 void start();
}
