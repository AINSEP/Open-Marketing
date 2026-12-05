/** Secure Electron adapter; the real Electron module is loaded only by main.ts. */
import type { BrowserWindow, BrowserWindowConstructorOptions, Rectangle, Screen, Session } from "electron";
import { z } from "zod";
import { isSameOrigin } from "@jini-ai/desktop-host/electron/navigation-policy";
import { boundsOnScreen } from "@jini-ai/desktop-host/electron/usability";
import type { Outcome } from "@open-marketing/contracts";
import { bindFolderDialog, folderPreload } from './folder-dialog.js';
import type { ElectronHostPort } from "./ports.js";

/** Electron construction effects injected from the composition root. */
export interface ElectronEffects {
 createSession(required: { partition: string }): Session;
 createWindow(required: BrowserWindowConstructorOptions): BrowserWindow;
 pickFolder?(required: { window: BrowserWindow }): Promise<string | null>;
 screen: Pick<Screen, "getAllDisplays" | "getCursorScreenPoint" | "getDisplayNearestPoint">;
}

const success: Outcome<void> = { ok: true, value: undefined };
const studioUrlSchema = z.url().max(2048).refine(value => {
 if (!URL.canParse(value)) return false;
 const url = new URL(value);
 if (url.username || url.password) return false;
 if (url.protocol === "https:") return true;
 return url.protocol === "http:" && url.hostname === "127.0.0.1" && Number(url.port) > 0;
});

/** Chat cards load from this one page at localhost on the Studio server's port; none for remote Studio. */
function cardPage(required: { origin: string }): string | undefined {
 const url = new URL(required.origin);
 return url.protocol === "http:" && url.hostname === "127.0.0.1" ? "http://localhost:" + url.port + "/sandbox-proxy" : undefined;
}

/** Development only (desktop:dev): Vite's HMR socket and reconnect ping, on its own loopback port. */
function devOrigins(required: { devServer?: string }): string[] {
 if (!required.devServer) return [];
 const url = new URL(required.devServer);
 return [url.origin, "ws://" + url.host];
}

function windowPolicy(required: { origin: string; devServer?: string }): string {
 const page = cardPage(required);
 const connect = ["'self'", ...devOrigins(required)].join(" ");
 return "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src " + connect + "; object-src 'none'; frame-src " + (page ?? "'none'") + "; base-uri 'none'; form-action 'self'; frame-ancestors 'none'";
}

/** Center a 1360×900 default within the primary work area, including its origin.
 * Jini's restore helper only checks saved overlap; it does not cap or center in a work area.
 * @returns Complete initial bounds, capped to fit smaller displays without saved positions.
 */
export function initialWindowBounds(required: { workArea: Rectangle }): Rectangle {
 return centeredWindowBounds({ workArea: required.workArea, bounds: { width: 1360, height: 900 } });
}

/** Center existing DIP dimensions, capped to the destination work area. No effects.
 * @returns Complete centered bounds in DIP coordinates.
 * @example centeredWindowBounds({ bounds: { width: 800, height: 600 }, workArea });
 * @complexity O(1) time/space.
 */
export function centeredWindowBounds(required: { workArea: Rectangle; bounds: Pick<Rectangle, "width" | "height"> }): Rectangle {
 const width = Math.min(required.bounds.width, required.workArea.width);
 const height = Math.min(required.bounds.height, required.workArea.height);
 return { width, height, x: required.workArea.x + Math.floor((required.workArea.width - width) / 2), y: required.workArea.y + Math.floor((required.workArea.height - height) / 2) };
}

/** Read current geometry after show: constructor-time display placement can be stale.
 * Move only fully off-screen windows to the cursor's display; native failures reach openNow's typed error boundary.
 * @complexity O(d) time/space for the current display list; one native move at most.
 */
function ensureWindowVisible(required: { window: BrowserWindow; screen: ElectronEffects["screen"] }): void {
 const bounds = required.window.getBounds();
 const displays = required.screen.getAllDisplays().map(display => ({ bounds: display.workArea }));
 if (boundsOnScreen({ bounds, displays }, { minOnscreenPx: 1 })) return;
 const workArea = required.screen.getDisplayNearestPoint(required.screen.getCursorScreenPoint()).workArea;
 required.window.setBounds(centeredWindowBounds({ bounds, workArea }));
}

/** Reject malformed URLs, credentials, and lookalike hosts before Electron uses them. */
function sameOrigin(required: { url: string; origin: string }): boolean {
 if (!isSameOrigin({ candidate: required.url, reference: required.origin })) return false;
 const url = new URL(required.url);
 return !url.username && !url.password;
}

/** Session policy precedes any network traffic. Foreign callback ABIs stay in this adapter.
 * Replaces every casing of CSP so the server cannot accidentally weaken the shell policy.
 * @complexity O(h) response header copying; bounded browser response metadata.
 */
function allowedUrl(required: { url: string; origin: string; devServer?: string }): boolean {
 if (sameOrigin(required) || required.url === cardPage(required)) return true;
 return URL.canParse(required.url) && devOrigins(required).includes(new URL(required.url).origin);
}

function secureSession(required: { session: Session; origin: string; devServer?: string }): void {
 required.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
 required.session.setPermissionCheckHandler(() => false);
 required.session.webRequest.onBeforeRequest((details, callback) => {
  callback({ cancel: !allowedUrl({ url: details.url, origin: required.origin, devServer: required.devServer }) });
 });
 required.session.webRequest.onHeadersReceived((details, callback) => {
  const headers = Object.fromEntries(Object.entries(details.responseHeaders ?? {}).filter(([name]) => name.toLowerCase() !== "content-security-policy"));
  callback({ responseHeaders: details.url === cardPage(required) ? details.responseHeaders : { ...headers, "Content-Security-Policy": [windowPolicy(required)] } });
 });
}

/** Lock top-level/frame navigations and redirects, and deny every popup. */
function secureWindow(required: { window: BrowserWindow; origin: string }): void {
 const contents = required.window.webContents;
 contents.setWindowOpenHandler(() => ({ action: "deny" }));
 const guard = (event: { url: string; preventDefault(): void }) => {
  if (!sameOrigin({ url: event.url, origin: required.origin })) event.preventDefault();
 };
 contents.on("will-navigate", guard);
 contents.on("will-redirect", guard);
 contents.on("will-frame-navigate", event => {
  if (!allowedUrl({ url: event.url, origin: required.origin })) event.preventDefault();
 });
}

/** One caller-selected session and window per app instance, with a directory-only preload in local mode.
 * Close destroys an in-flight load. Load failures destroy the window and return safe errors.
 * @complexity O(1) state, excluding Electron I/O and response header copying.
 */
export function createElectronHost(required: ElectronEffects & { partition: string }, optional: { devServer?: string; localFolders?: boolean } = {}): ElectronHostPort {
 let window: BrowserWindow | undefined;
 let opening: Promise<Outcome<void>> | undefined;
 let closed = false;

 async function openNow(input: Parameters<ElectronHostPort["open"]>[0]): Promise<Outcome<void>> {
  const parsed = studioUrlSchema.safeParse(input.studioUrl);
  if (!parsed.success) return { ok: false, error: { code: "invalid_input", message: "Studio must use HTTPS or the local loopback server", retryable: false } };
  try {
   const session = required.createSession({ partition: required.partition });
   const origin = new URL(parsed.data).origin;
   secureSession({ session, origin, devServer: optional.devServer });
   const pickFolder = optional.localFolders ? required.pickFolder : undefined;
   window = required.createWindow({ show: false, webPreferences: {
    ...(pickFolder ? { preload: folderPreload } : {}),
    session, contextIsolation: true, sandbox: true, webSecurity: true,
    nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
    webviewTag: false, allowRunningInsecureContent: false, experimentalFeatures: false,
   } });
   secureWindow({ window, origin });
   if (pickFolder) bindFolderDialog({ window, origin, pickFolder });
   await window.loadURL(parsed.data);
   if (closed) return { ok: false, error: { code: "cancelled", message: "Studio opening was stopped", retryable: false } };
   window.show();
   ensureWindowVisible({ window, screen: required.screen });
   return success;
  } catch {
   const cleaned = destroyWindow();
   if (!cleaned.ok) return cleaned;
   return { ok: false, error: { code: "unavailable", message: "Unable to load studio in the desktop window", retryable: false } };
  }
 }

 /** Destroy rather than ask the renderer to close; map native cleanup errors. */
 function destroyWindow(): Outcome<void> {
  try {
   if (window && !window.isDestroyed()) window.destroy();
   return success;
  } catch {
   return { ok: false, error: { code: "unavailable", message: "Unable to close the desktop window", retryable: false } };
  }
 }

 return {
  open(input) {
   if (closed) return Promise.resolve({ ok: false, error: { code: "cancelled", message: "Desktop window is closed", retryable: false } });
   opening ??= openNow(input);
   return opening;
  },
  async close() {
   closed = true;
   return destroyWindow();
  },
 };
}
