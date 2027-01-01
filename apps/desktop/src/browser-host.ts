/** In-app browser host: separate guest windows driven by the local server over the child's Node IPC channel.
 * Each tab's in-process debugger (webContents.debugger) carries raw CDP; nothing listens on a port.
 * Windows open only when the server asks. Ported from the S0 spike (ADS-memory/.local-artifacts/browser-driver-design-2026-12-02).
 */
import { randomUUID } from "node:crypto";
import type { BrowserWindow, BrowserWindowConstructorOptions, DownloadItem, Event, Session, WebContents } from "electron";
import type { DesktopCommand as Command, DesktopMessage, DesktopHello } from "@open-marketing/contracts";
import { z } from "zod";
import type { ServerChannel } from "./ports.js";


/** Electron and filesystem effects injected by main.ts. */
export interface BrowserHostEffects {
 createSession(required: { partition: string }): Session;
 createWindow(required: BrowserWindowConstructorOptions): BrowserWindow;
 fromWebContents(required: { contents: WebContents }): BrowserWindow | null;
 makeDirectory(required: { path: string }): void;
 chromeVersion: string;
}

const tag = "browser";
export const browserPartition = "persist:om-browser-default";
const allowedPermissions = new Set(["clipboard-sanitized-write", "fullscreen"]);
const requestProtocols = new Set(["http:", "https:", "ws:", "wss:", "data:", "blob:", "about:"]);
/** The packaged shell ships no workspace packages, so it checks commands itself. Only types come from the
 * shared contract, and this annotation and the command handling below are checked against them. */
const commandSchema: z.ZodType<Command> = z.discriminatedUnion("t", [
 z.strictObject({ om: z.literal(tag), t: z.literal("connect"), id: z.number().int() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("cmd"), id: z.number().int(), tabId: z.number().int(), method: z.string().min(1).max(128),
  params: z.record(z.string(), z.unknown()).optional(), sessionId: z.string().max(128).optional() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("open"), id: z.number().int(), url: z.string().max(2048).optional() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("close"), id: z.number().int(), tabId: z.number().int() }),
 z.strictObject({ om: z.literal(tag), t: z.literal("focus"), id: z.number().int(), tabId: z.number().int() }),
]);

/** Top-level pages: http(s) and about:blank only. */
export function pageUrlAllowed(required: { url: string }): boolean {
 if (required.url === "about:blank") return true;
 return URL.canParse(required.url) && ["http:", "https:"].includes(new URL(required.url).protocol);
}

/** Chrome's UA without the Electron and app tokens (Google sign-in rejects embedded browsers that announce themselves). */
export function strippedUserAgent(required: { userAgent: string }): string {
 return required.userAgent.replace(/ Electron\/\S+/, "").replace(/\(KHTML, like Gecko\) .*?Chrome\//, "(KHTML, like Gecko) Chrome/");
}

/** A download name that cannot leave the OM folder. */
function safeName(required: { name: string }): string {
 return required.name.replace(/[^A-Za-z0-9._ -]/g, "_").replace(/^\.+/, "").slice(0, 120) || "download";
}

/** Guest pages never get Node, a preload or OM's own session. */
const guestPreferences = (required: { session: Session }) => ({ session: required.session, sandbox: true, contextIsolation: true,
 nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false, webviewTag: false, preload: undefined });

/** Opens, relays and closes in-app browser windows for the server. Construction only subscribes to the channel.
 * @example const host = createBrowserHost({ ...effects, channel, downloadsDir }); host.close();
 * @complexity O(tabs) state; one CDP command per server message. */
export function createBrowserHost(required: BrowserHostEffects & { channel: ServerChannel; downloadsDir: string }): { close(): void } {
 const tabs = new Map<number, { contents: WebContents; opener?: number }>();
 const ownedContents = new Set<WebContents>();
 let session: Session | undefined;
 let connected = false;
 let connection = 0;
 let seq = 0;
 let closed = false;
 type Body<T> = T extends unknown ? Omit<T, "om" | "seq"> : never;
 const send = (message: Body<DesktopMessage>, { owner = connection }: { owner?: number } = {}) => { if (connected && !closed && owner === connection) required.channel.send({ message: { om: tag, seq: ++seq, ...message } }); };

 function onDownload(item: DownloadItem, contents: WebContents | undefined): void {
  const name = safeName({ name: item.getFilename() });
  const path = required.downloadsDir + "/" + randomUUID() + "-" + name;
  item.setSavePath(path);
  item.once("done", (_event, state) => send({ t: "download", tabId: contents?.id, name, path, bytes: item.getReceivedBytes(), state }));
 }

 /** One hardened partition, set up once before any page loads. */
 function guestSession(): Session {
  if (session) return session;
  const created = required.createSession({ partition: browserPartition });
  created.setUserAgent(strippedUserAgent({ userAgent: created.getUserAgent() }));
  created.setPermissionRequestHandler((_contents, permission, callback) => callback(allowedPermissions.has(permission)));
  created.setPermissionCheckHandler((_contents, permission) => allowedPermissions.has(permission));
  created.webRequest.onBeforeRequest((details, callback) => callback({ cancel: !URL.canParse(details.url) || !requestProtocols.has(new URL(details.url).protocol) }));
  created.on("will-download", (event, item, contents) => {
   // Electron only accepts a save path during this event.
   try {
    required.makeDirectory({ path: required.downloadsDir });
    onDownload(item, contents);
   } catch { /* Cancel the download if its destination cannot be prepared. */
    item.cancel();
   }
  });
  session = created;
  return created;
 }

 function attach({ contents, opener }: { contents: WebContents; opener?: number }): void {
  if (contents.debugger.isAttached()) return;
  try { contents.debugger.attach("1.3"); } catch { return; } // DevTools still open: the page stays with the user
  tabs.set(contents.id, { contents, opener });
  send({ t: "tab", tabId: contents.id, opener });
 }

 /** Lifetime wiring for one guest page (top window or adopted popup). */
 function register({ contents, opener }: { contents: WebContents; opener?: number }): number {
  const tabId = contents.id;
  ownedContents.add(contents);
  contents.debugger.on("message", (_event, method, params, sessionId) => send({ t: "cdp", tabId, method, params, sessionId: sessionId || undefined }));
  contents.debugger.on("detach", (_event, reason) => { tabs.delete(tabId); send({ t: "gone", tabId, reason }); });
  contents.once("destroyed", () => {
   ownedContents.delete(contents);
   if (tabs.delete(tabId)) send({ t: "gone", tabId, reason: "destroyed" });
  });
  // DevTools and the debugger cannot share a page: the agent lets go while DevTools is open and takes the page back after.
  contents.on("devtools-opened", () => { if (contents.debugger.isAttached()) contents.debugger.detach(); });
  contents.on("devtools-closed", () => { if (!contents.isDestroyed()) attach({ contents, opener }); });
  // Electron decides beforeunload itself; agent-driven tabs always leave the page (otherwise navigation and quit hang).
  contents.on("will-prevent-unload", (event: Event) => event.preventDefault());
  contents.on("will-navigate", event => { if (!pageUrlAllowed({ url: event.url })) event.preventDefault(); });
  contents.setWindowOpenHandler(details => pageUrlAllowed({ url: details.url })
   ? { action: "allow", overrideBrowserWindowOptions: { show: false, width: 1100, height: 800, webPreferences: guestPreferences({ session: contents.session }) } }
   : { action: "deny" });
  contents.on("did-create-window", window => { window.showInactive(); register({ contents: window.webContents, opener: tabId }); });
  attach({ contents, opener });
  return tabId;
 }

 function open(input: { url?: string }): number {
  const url = input.url ?? "about:blank";
  if (!pageUrlAllowed({ url })) throw new Error("Only http(s) pages open in the in-app browser");
  const window = required.createWindow({ show: false, width: 1200, height: 860, title: "Open Marketing browser", webPreferences: guestPreferences({ session: guestSession() }) });
  window.showInactive();
  const tabId = register({ contents: window.webContents });
  window.loadURL(url).catch(() => { /* This command returns a tab ID immediately. Page-load failures arrive through the attached CDP events. */ return undefined; });
  return tabId;
 }

 function tab(input: { tabId: number }): WebContents {
  const contents = tabs.get(input.tabId)?.contents;
  if (!contents || contents.isDestroyed()) throw new Error("tab " + input.tabId + " gone");
  return contents;
 }

 /** connect answers first, then replays every open tab, so a new server-side driver sees the windows already open. */
 function connect(command: { id: number }): void {
  connected = true;
  connection++;
  seq = 0; // each connect starts a new sequence: the server checks seq from 1 on every relay
  const profile = guestSession();
  send({ t: "res", id: command.id, result: { chrome: required.chromeVersion, userAgent: profile.getUserAgent(), storagePath: profile.storagePath ?? undefined } satisfies DesktopHello });
  for (const [tabId, entry] of tabs) send({ t: "tab", tabId, opener: entry.opener });
 }

 async function run(command: Exclude<Command, { t: "connect" }>): Promise<unknown> {
  switch (command.t) {
   case "cmd": return tab(command).debugger.sendCommand(command.method, command.params ?? {}, command.sessionId);
   case "open": return { tabId: open(command) };
   case "close": required.fromWebContents({ contents: tab(command) })?.close(); return {};
   case "focus": { const window = required.fromWebContents({ contents: tab(command) }); window?.show(); window?.focus(); return {}; }
  }
 }

 const unsubscribe = required.channel.onMessage({ listener: input => {
  const parsed = commandSchema.safeParse(input.message);
  if (!parsed.success || closed) return;
  const command = parsed.data;
  if (command.t === "connect") return connect(command);
  const owner = connection;
  run(command).then(result => send({ t: "res", id: command.id, result }, { owner }), (error: unknown) => send({ t: "res", id: command.id, error: error instanceof Error ? error.message : "Browser command failed" }, { owner }));
 } });

 return {
  close() {
   if (closed) return;
   closed = true;
   unsubscribe();
   for (const contents of ownedContents) { if (!contents.isDestroyed()) required.fromWebContents({ contents })?.destroy(); }
   ownedContents.clear();
   tabs.clear();
  },
 };
}
