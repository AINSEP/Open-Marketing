import { EventEmitter } from "node:events";
import type { BrowserWindow, BrowserWindowConstructorOptions, Display, IpcMainInvokeEvent, Rectangle, Screen, Session, WebContents } from "electron";
import { expect, it, vi } from "vitest";
import { centeredWindowBounds, createElectronHost, initialWindowBounds, type ElectronEffects } from "../src/electron-host.js";

const success = { ok: true, value: undefined };
const opening = { studioUrl: "http://127.0.0.1:43210/studio" } as const;
// Reuse Electron's published callbacks; the fake boundary supplies only fields these guards read.
type RequestGuard = NonNullable<Parameters<Session["webRequest"]["onBeforeRequest"]>[0]>;
type HeaderGuard = NonNullable<Parameters<Session["webRequest"]["onHeadersReceived"]>[0]>;
type PermissionGuard = NonNullable<Parameters<Session["setPermissionRequestHandler"]>[0]>;

/** Only this fake boundary casts the Electron objects; tests drive registered callbacks. */
function fixture(input: { partition?: string; load?: Promise<void>; bounds?: Rectangle; workAreas?: readonly Rectangle[]; cursorArea?: Rectangle; pickFolder?: ElectronEffects['pickFolder']; localFolders?: boolean } = {}) {
 const calls: string[] = [];
 const internal = { x: 0, y: 25, width: 1440, height: 875 };
 const screen = {
  // The fake screen supplies only the workArea used by the adapter.
  getAllDisplays: vi.fn<Screen["getAllDisplays"]>(() => (input.workAreas ?? [internal]).map(workArea => ({ workArea }) as Display)),
  getCursorScreenPoint: vi.fn<Screen["getCursorScreenPoint"]>(() => ({ x: 100, y: 100 })),
  getDisplayNearestPoint: vi.fn<Screen["getDisplayNearestPoint"]>(() => ({ workArea: input.cursorArea ?? internal }) as Display),
 };
 const session = {
  setPermissionRequestHandler: vi.fn<Session["setPermissionRequestHandler"]>(),
  setPermissionCheckHandler: vi.fn<Session["setPermissionCheckHandler"]>(),
  webRequest: {
   onBeforeRequest: vi.fn<Session["webRequest"]["onBeforeRequest"]>(),
   onHeadersReceived: vi.fn<Session["webRequest"]["onHeadersReceived"]>(),
  },
 };
 const contents = Object.assign(new EventEmitter(), {
  setWindowOpenHandler: vi.fn<WebContents["setWindowOpenHandler"]>(),
  ipc: { handle: vi.fn<WebContents["ipc"]["handle"]>() },
  mainFrame: { url: opening.studioUrl },
 });
 let destroyed = false;
 const window = {
  webContents: contents,
  loadURL: vi.fn<BrowserWindow["loadURL"]>(async () => {
   calls.push("load");
   expect(session.webRequest.onBeforeRequest).toHaveBeenCalled();
   expect(session.webRequest.onHeadersReceived).toHaveBeenCalled();
   expect(contents.listenerCount("will-redirect")).toBeGreaterThan(0);
   await input.load;
  }),
  show: vi.fn(() => { calls.push("show"); }),
  focus: vi.fn(),
  getBounds: vi.fn<BrowserWindow["getBounds"]>(() => { calls.push("bounds"); return input.bounds ?? { x: 40, y: 25, width: 1360, height: 875 }; }),
  setBounds: vi.fn<BrowserWindow["setBounds"]>(),
  isDestroyed: () => destroyed,
  destroy: vi.fn(() => { destroyed = true; calls.push("destroy"); }),
 };
 const createSession = vi.fn(() => session as unknown as Session);
 const createWindow = vi.fn((_options: BrowserWindowConstructorOptions) => window as unknown as BrowserWindow);
 const openExternal = vi.fn<ElectronEffects["openExternal"]>();
 const host = createElectronHost({ partition: input.partition ?? "om-fixture", createSession, createWindow, screen, openExternal, pickFolder: input.pickFolder }, { localFolders: input.localFolders });
 return { host, openExternal, session, contents, window, createSession, createWindow, screen, calls };
}

it("is inert and applies secure preferences and session guards before loading", async () => {
 const adapter = fixture();
 expect(adapter.createSession).not.toHaveBeenCalled();
 const pending = adapter.host.open(opening);
 expect(adapter.host.open(opening)).toBe(pending);
 expect(await pending).toEqual(success);
 expect(adapter.createSession).toHaveBeenCalledExactlyOnceWith({ partition: "om-fixture" });
 expect(adapter.createWindow).toHaveBeenCalledExactlyOnceWith({ show: false, webPreferences: {
  session: adapter.session, contextIsolation: true, sandbox: true, webSecurity: true,
  nodeIntegration: false, nodeIntegrationInWorker: false, nodeIntegrationInSubFrames: false,
  webviewTag: false, allowRunningInsecureContent: false, experimentalFeatures: false,
 } });
 expect(adapter.createWindow.mock.calls[0][0].webPreferences).not.toHaveProperty("preload");
 expect(adapter.calls).toEqual(["load", "show", "bounds"]);
 expect(adapter.window.setBounds).not.toHaveBeenCalled();
 expect(adapter.screen.getDisplayNearestPoint).not.toHaveBeenCalled();
 expect(await adapter.host.close({})).toEqual(success);
 expect(await adapter.host.close({})).toEqual(success);
 expect(adapter.window.destroy).toHaveBeenCalledOnce();
});

it("opens only one replacement window when dock activations overlap", async () => {
 const adapter = fixture();
 const replacement = fixture();
 expect(await adapter.host.open(opening)).toEqual(success);
 adapter.window.destroy();
 const load = Promise.withResolvers<void>();
 replacement.window.loadURL.mockReturnValue(load.promise);
 adapter.createWindow.mockImplementation(() => replacement.createWindow({}));

 const first = adapter.host.reopen();
 const second = adapter.host.reopen();
 await Promise.resolve();
 expect(replacement.window.show).not.toHaveBeenCalled();
 load.resolve();
 expect(await Promise.all([first, second])).toEqual([success, success]);
 expect(replacement.createWindow).toHaveBeenCalledOnce();
 expect(replacement.window.show).toHaveBeenCalledOnce();
});

it("does not create a replacement window when quit overtakes a dock activation", async () => {
 const adapter = fixture();
 expect(await adapter.host.open(opening)).toEqual(success);
 adapter.window.destroy();

 const reopening = adapter.host.reopen();
 expect(await adapter.host.close({})).toEqual(success);
 expect(await reopening).toMatchObject({ ok: false, error: { code: "cancelled" } });
 expect(adapter.createWindow).toHaveBeenCalledOnce();
});

it("exposes the native directory dialog only to the local Studio top frame", async () => {
 const pending = Promise.withResolvers<string | null>();
 const pickFolder = vi.fn(() => pending.promise);
 const local = fixture({ pickFolder, localFolders: true });
 const remote = fixture({ pickFolder });
 await local.host.open(opening);
 await remote.host.open(opening);
 expect(local.createWindow.mock.calls[0][0].webPreferences?.preload).toMatch(/folder-preload\.cjs$/);
 expect(remote.createWindow.mock.calls[0][0].webPreferences).not.toHaveProperty("preload");
 expect(remote.contents.ipc.handle).not.toHaveBeenCalled();
 const [channel, invoke] = local.contents.ipc.handle.mock.calls[0];
 expect(channel).toBe("om:pick-directory");
 const caller = ({ senderFrame }: { senderFrame: object }) => ({ senderFrame } as IpcMainInvokeEvent);
 expect(await invoke(caller({ senderFrame: { url: opening.studioUrl } }))).toBeNull();
 expect(pickFolder).not.toHaveBeenCalled();
 const pick = invoke(caller({ senderFrame: local.contents.mainFrame }));
 expect(await invoke(caller({ senderFrame: local.contents.mainFrame }))).toBeNull();
 pending.resolve("/fixtures/assets");
 expect(await pick).toBe("/fixtures/assets");
 expect(pickFolder).toHaveBeenCalledOnce();
 await local.host.close({});
 await remote.host.close({});
});

it("denies popup and permission requests including permission checks", async () => {
 const adapter = fixture();
 await adapter.host.open(opening);
 expect(adapter.contents.setWindowOpenHandler.mock.calls[0][0]({ url: "about:blank" } as Parameters<Parameters<WebContents["setWindowOpenHandler"]>[0]>[0])).toEqual({ action: "deny" });
 const permission = vi.fn();
 adapter.session.setPermissionRequestHandler.mock.calls[0][0]!({} as Parameters<PermissionGuard>[0], "notifications", permission, {} as Parameters<PermissionGuard>[3]);
 expect(permission).toHaveBeenCalledExactlyOnceWith(false);
 expect(adapter.session.setPermissionCheckHandler.mock.calls[0][0]!(null, "notifications", "", {} as Parameters<NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>>[3])).toBe(false);
});

type CheckGuard = NonNullable<Parameters<Session["setPermissionCheckHandler"]>[0]>;
const studio = "http://127.0.0.1:43210";

/** Ask both guards the way Electron does for one permission use. */
async function guards({ permission, media, url = studio + "/chat", isMainFrame = true }: { permission: string; media: ("audio" | "video" | "unknown")[]; url?: string; isMainFrame?: boolean }) {
 const adapter = fixture();
 await adapter.host.open(opening);
 const callback = vi.fn();
 adapter.session.setPermissionRequestHandler.mock.calls[0][0]!({} as Parameters<PermissionGuard>[0], permission as Parameters<PermissionGuard>[1], callback,
  { mediaTypes: media, requestingUrl: url, isMainFrame } as Parameters<PermissionGuard>[3]);
 const checked = media.map(mediaType => adapter.session.setPermissionCheckHandler.mock.calls[0][0]!(null, permission as Parameters<CheckGuard>[1], url,
  { mediaType, isMainFrame } as Parameters<CheckGuard>[3]));
 return { granted: callback.mock.calls[0][0] as boolean, checked };
}

it("allows audio-only microphone access for the Studio page", async () => {
 expect(await guards({ permission: "media", media: ["audio"] })).toEqual({ granted: true, checked: [true] });
});

it.each([
 { name: "video", media: ["video" as const], checked: [false] },
 { name: "audio with video", media: ["audio" as const, "video" as const], checked: [true, false] },
 { name: "an unnamed media type", media: ["unknown" as const], checked: [false] },
 { name: "no media type", media: [], checked: [] },
])("refuses $name", async ({ media, checked }) => {
 expect(await guards({ permission: "media", media })).toEqual({ granted: false, checked });
});

it.each([
 "http://127.0.0.1:43211/chat", "http://localhost:43210/chat", "http://127.0.0.1.evil.example:43210/", "https://127.0.0.1:43210/",
 "http://owner:secret@127.0.0.1:43210/", "https://evil.example/", "file:///tmp/index.html", "null", "",
])("refuses the microphone to %s", async url => {
 expect(await guards({ permission: "media", media: ["audio"], url })).toEqual({ granted: false, checked: [false] });
});

it("refuses the microphone to a frame, even one on the Studio origin", async () => {
 expect(await guards({ permission: "media", media: ["audio"], url: studio + "/sandbox-proxy", isMainFrame: false })).toEqual({ granted: false, checked: [false] });
});

it.each([
 "geolocation", "notifications", "midi", "midiSysex", "pointerLock", "fullscreen", "openExternal", "clipboard-read",
 "clipboard-sanitized-write", "display-capture", "mediaKeySystem", "speaker-selection", "serial", "hid", "usb", "fileSystem",
])("still refuses %s on the Studio page", async permission => {
 expect(await guards({ permission, media: ["audio"] })).toEqual({ granted: false, checked: [false] });
});

it.each([
 ["http://127.0.0.1:43210/studio/next", false],
 ["http://127.0.0.1:43211/studio", true],
 ["http://127.0.0.1.evil.example:43210", true],
 ["http://owner:secret@127.0.0.1:43210", true],
 ["https://evil.example", true],
 ["file:///tmp/index.html", true],
 ["javascript:alert(1)", true],
 ["invalid-url", true],
])("locks requests, frame navigation and redirects for %s", async (url, denied) => {
 const adapter = fixture();
 await adapter.host.open(opening);
 const callback = vi.fn();
 adapter.session.webRequest.onBeforeRequest.mock.calls[0][0]!({ url } as Parameters<RequestGuard>[0], callback);
 expect(callback).toHaveBeenCalledExactlyOnceWith({ cancel: denied });
 for (const event of ["will-navigate", "will-redirect", "will-frame-navigate"]) {
  const preventDefault = vi.fn();
  adapter.contents.emit(event, { url, preventDefault });
  expect(preventDefault).toHaveBeenCalledTimes(Number(denied));
 }
});

type OpenHandler = Parameters<WebContents["setWindowOpenHandler"]>[0];

it("opens target=_blank and window.open links to other sites in the default browser, never in the app", async () => {
 const adapter = fixture();
 await adapter.host.open(opening);
 const handler = adapter.contents.setWindowOpenHandler.mock.calls[0][0];
 expect(handler({ url: "https://openmarketing.app/docs" } as Parameters<OpenHandler>[0])).toEqual({ action: "deny" });
 expect(adapter.openExternal).toHaveBeenCalledExactlyOnceWith({ url: "https://openmarketing.app/docs" });
 for (const url of ["file:///etc/passwd", "javascript:alert(1)", "http://127.0.0.1:43210/studio/popup", "not a url"]) handler({ url } as Parameters<OpenHandler>[0]);
 expect(adapter.openExternal).toHaveBeenCalledOnce();
});

it("hands a clicked external link to the default browser and keeps same-origin navigation in the app", async () => {
 const adapter = fixture();
 await adapter.host.open(opening);
 const external = { url: "https://example.com/a", preventDefault: vi.fn() };
 adapter.contents.emit("will-navigate", external);
 expect(external.preventDefault).toHaveBeenCalledOnce();
 expect(adapter.openExternal).toHaveBeenCalledExactlyOnceWith({ url: "https://example.com/a" });
 const same = { url: "http://127.0.0.1:43210/studio/next", preventDefault: vi.fn() };
 adapter.contents.emit("will-navigate", same);
 expect(same.preventDefault).not.toHaveBeenCalled();
 const blocked = { url: "file:///tmp/x", preventDefault: vi.fn() };
 adapter.contents.emit("will-redirect", blocked);
 expect(blocked.preventDefault).toHaveBeenCalledOnce();
 expect(adapter.openExternal).toHaveBeenCalledOnce();
});

it("survives a failing external-browser handoff", async () => {
 const adapter = fixture();
 await adapter.host.open(opening);
 adapter.openExternal.mockImplementation(() => { throw new Error("no browser"); });
 expect(adapter.contents.setWindowOpenHandler.mock.calls[0][0]({ url: "https://example.com" } as Parameters<OpenHandler>[0])).toEqual({ action: "deny" });
});

it("reopens a closed window against the same Studio URL, and not after the host is closed", async () => {
 const adapter = fixture();
 await adapter.host.open(opening);
 expect((await adapter.host.reopen()).ok).toBe(true); // live window: just focus
 expect(adapter.createWindow).toHaveBeenCalledOnce();
 adapter.window.destroy();
 expect((await adapter.host.reopen()).ok).toBe(true);
 expect(adapter.createWindow).toHaveBeenCalledTimes(2);
 expect(adapter.window.loadURL).toHaveBeenLastCalledWith(opening.studioUrl);
 await adapter.host.close({});
 expect(await adapter.host.reopen()).toMatchObject({ ok: false, error: { code: "cancelled" } });
});

it("replaces conflicting CSP headers while preserving unrelated headers", async () => {
 const adapter = fixture();
 await adapter.host.open(opening);
 const callback = vi.fn();
 adapter.session.webRequest.onHeadersReceived.mock.calls[0][0]!({ responseHeaders: {
  "content-security-policy": ["script-src *"], "Content-Security-Policy": ["default-src *"], "Content-Type": ["text/html"],
 } } as unknown as Parameters<HeaderGuard>[0], callback);
 const headers = callback.mock.calls[0][0].responseHeaders;
 expect(headers["Content-Type"]).toEqual(["text/html"]);
 expect(headers).not.toHaveProperty("content-security-policy");
 expect(headers["Content-Security-Policy"]).toEqual(["default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; object-src 'none'; frame-src http://127.0.0.1:43210/sandbox-proxy; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"]);
});

it("lets only the card page through, under the server's own policy", async () => {
 const adapter = fixture();
 await adapter.host.open(opening);
 const card = "http://127.0.0.1:43210/sandbox-proxy";
 const allowed = ({ url }: { url: string }) => { const callback = vi.fn(); adapter.session.webRequest.onBeforeRequest.mock.calls[0][0]!({ url } as Parameters<RequestGuard>[0], callback); return callback.mock.calls[0][0].cancel === false; };
 expect(allowed({ url: card })).toBe(true);
 for (const url of ["http://localhost:43210/sandbox-proxy", "http://127.0.0.1:1/sandbox-proxy", "data:text/html,x"]) expect(allowed({ url })).toBe(false);
 const responseHeaders = { "Content-Security-Policy": ["sandbox allow-scripts; default-src 'none'"] };
 const callback = vi.fn();
 adapter.session.webRequest.onHeadersReceived.mock.calls[0][0]!({ url: card, responseHeaders } as unknown as Parameters<HeaderGuard>[0], callback);
 expect(callback.mock.calls[0][0].responseHeaders).toEqual(responseHeaders);
});

it.each(["http://om.example", "http://127.0.0.1.evil.example:1234", "https://owner:secret@om.example", "file:///tmp/index.html", "bad-url"])("rejects %s without constructing a session/window", async studioUrl => {
 const adapter = fixture();
 expect(await adapter.host.open({ ...opening, studioUrl })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
 expect(adapter.createSession).not.toHaveBeenCalled();
 expect(adapter.createWindow).not.toHaveBeenCalled();
});

it("destroys a failed load and returns a safe native boundary error", async () => {
 const adapter = fixture();
 adapter.window.loadURL.mockRejectedValueOnce(new Error("credential-looking-fixture"));
 const result = await adapter.host.open(opening);
 expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
 expect(JSON.stringify(result)).not.toContain("credential-looking-fixture");
 expect(adapter.window.destroy).toHaveBeenCalledOnce();
 expect(adapter.window.show).not.toHaveBeenCalled();
});

it("cleanup errors after a failed load remain typed outcomes", async () => {
 const adapter = fixture();
 adapter.window.loadURL.mockRejectedValueOnce(new Error("load failed"));
 adapter.window.destroy.mockImplementation(() => { throw new Error("native failure"); });
 expect(await adapter.host.open(opening)).toMatchObject({ ok: false, error: { message: "Unable to close the desktop window" } });
 expect(await adapter.host.close({})).toMatchObject({ ok: false, error: { code: "unavailable" } });
});

it("close during load destroys the window and prevents a later show", async () => {
 const { promise: load, resolve: finish } = Promise.withResolvers<void>();
 const adapter = fixture({ load });
 const pending = adapter.host.open(opening);
 expect(await adapter.host.close({})).toEqual(success);
 finish();
 expect(await pending).toMatchObject({ ok: false, error: { code: "cancelled" } });
 expect(adapter.window.show).not.toHaveBeenCalled();
 expect(await adapter.host.open(opening)).toMatchObject({ ok: false, error: { code: "cancelled" } });
});

it("uses distinct injected nonpersistent partitions and windows for two instances", async () => {
 const first = fixture({ partition: "om-fixture-a" });
 const second = fixture({ partition: "om-fixture-b" });
 expect(await first.host.open(opening)).toEqual(success);
 expect(await second.host.open({ ...opening, studioUrl: "https://om.example/studio" })).toEqual(success);
 expect(first.createSession).toHaveBeenCalledWith({ partition: "om-fixture-a" });
 expect(second.createSession).toHaveBeenCalledWith({ partition: "om-fixture-b" });
 await first.host.close({});
 expect(second.window.destroy).not.toHaveBeenCalled();
 await second.host.close({});
});

it.each([
 [{ x: 0, y: 0, width: 1920, height: 1080 }, { x: 280, y: 90, width: 1360, height: 900 }],
 [{ x: 0, y: 24, width: 1280, height: 776 }, { x: 0, y: 24, width: 1280, height: 776 }],
 [{ x: 1920, y: 40, width: 1600, height: 1000 }, { x: 2040, y: 90, width: 1360, height: 900 }],
 [{ x: -1600, y: -100, width: 1600, height: 1000 }, { x: -1480, y: -50, width: 1360, height: 900 }],
])("centers and caps initial geometry inside the primary work area %j", (workArea, expected) => {
 const bounds = initialWindowBounds({ workArea });
 expect(bounds).toEqual(expected);
 expect(bounds.x).toBeGreaterThanOrEqual(workArea.x);
 expect(bounds.y).toBeGreaterThanOrEqual(workArea.y);
 expect(bounds.x + bounds.width).toBeLessThanOrEqual(workArea.x + workArea.width);
 expect(bounds.y + bounds.height).toBeLessThanOrEqual(workArea.y + workArea.height);
});

it("uses an injected persistent partition without changing session guards", async () => {
 const adapter = fixture({ partition: "persist:om-desktop" });
 expect(await adapter.host.open(opening)).toEqual(success);
 expect(adapter.createSession).toHaveBeenCalledExactlyOnceWith({ partition: "persist:om-desktop" });
 expect(adapter.session.setPermissionRequestHandler).toHaveBeenCalledOnce();
 expect(adapter.session.webRequest.onBeforeRequest).toHaveBeenCalledOnce();
 await adapter.host.close({});
});

const retinaWorkArea = { x: 0, y: 25, width: 1440, height: 875 };
const leftWorkArea = { x: -1920, y: 25, width: 1920, height: 1055 };
const rightWorkArea = { x: 1440, y: 25, width: 1920, height: 1055 };

it.each([
 { workAreas: [retinaWorkArea, leftWorkArea], bounds: { x: -1655, y: 94, width: 1360, height: 900 }, visible: true },
 { workAreas: [retinaWorkArea, rightWorkArea], bounds: { x: -1655, y: 94, width: 1360, height: 900 }, visible: false },
 { workAreas: [rightWorkArea, retinaWorkArea], bounds: { x: 1720, y: 94, width: 1360, height: 900 }, visible: true },
 { workAreas: [retinaWorkArea, leftWorkArea], bounds: { x: 1439, y: 100, width: 800, height: 600 }, visible: true },
 { workAreas: [retinaWorkArea, leftWorkArea], bounds: { x: 1440, y: 100, width: 800, height: 600 }, visible: false },
 { workAreas: [retinaWorkArea, leftWorkArea], bounds: { x: 0, y: 900, width: 800, height: 600 }, visible: false },
 { workAreas: [{ x: 0, y: 25, width: 1440, height: 0 }], bounds: { x: 0, y: 0, width: 800, height: 600 }, visible: false },
])("checks one-DIP overlap against every work area: %j", async ({ bounds, workAreas, visible }) => {
 const adapter = fixture({ bounds, workAreas });
 expect(await adapter.host.open(opening)).toEqual(success);
 expect(adapter.window.setBounds).toHaveBeenCalledTimes(visible ? 0 : 1);
});

it.each([
 [leftWorkArea, { x: -1640, y: 102, width: 1360, height: 900 }],
 [rightWorkArea, { x: 1720, y: 102, width: 1360, height: 900 }],
 [retinaWorkArea, { x: 40, y: 25, width: 1360, height: 875 }],
])("recovers an off-screen restored window on the cursor display %j after showing", async (cursorArea, expected) => {
 const adapter = fixture({ bounds: { x: -4000, y: 94, width: 1360, height: 900 }, workAreas: [retinaWorkArea, cursorArea], cursorArea });
 expect(await adapter.host.open(opening)).toEqual(success);
 expect(adapter.calls).toEqual(["load", "show", "bounds"]);
 expect(adapter.screen.getAllDisplays).toHaveBeenCalledOnce();
 expect(adapter.screen.getDisplayNearestPoint).toHaveBeenCalledExactlyOnceWith({ x: 100, y: 100 });
 expect(adapter.window.setBounds).toHaveBeenCalledExactlyOnceWith(expected);
});

it("preserves a visible window on the negative-x external display", async () => {
 const adapter = fixture({ bounds: { x: -1655, y: 94, width: 1360, height: 900 }, workAreas: [retinaWorkArea, leftWorkArea] });
 expect(await adapter.host.open(opening)).toEqual(success);
 expect(adapter.window.setBounds).not.toHaveBeenCalled();
});

it("uses the display layout at show time after a display changes during load", async () => {
 const { promise: load, resolve: finish } = Promise.withResolvers<void>();
 const adapter = fixture({ load, bounds: { x: -1655, y: 94, width: 1360, height: 900 }, workAreas: [retinaWorkArea, leftWorkArea], cursorArea: rightWorkArea });
 const pending = adapter.host.open(opening);
 expect(adapter.screen.getAllDisplays).not.toHaveBeenCalled();
 adapter.screen.getAllDisplays.mockReturnValue([{ workArea: retinaWorkArea }, { workArea: rightWorkArea }] as Display[]);
 finish();
 expect(await pending).toEqual(success);
 expect(adapter.window.setBounds).toHaveBeenCalledExactlyOnceWith({ x: 1720, y: 102, width: 1360, height: 900 });
});

it("centers restored dimensions without growing them", () => {
 expect(centeredWindowBounds({ bounds: { width: 800, height: 600 }, workArea: rightWorkArea })).toEqual({ x: 2000, y: 252, width: 800, height: 600 });
});

it("maps a native recovery failure to the existing safe open error and destroys the window", async () => {
 const adapter = fixture({ bounds: { x: -4000, y: 94, width: 1360, height: 900 } });
 adapter.window.setBounds.mockImplementation(() => { throw new Error("native move failed"); });
 expect(await adapter.host.open(opening)).toMatchObject({ ok: false, error: { code: "unavailable" } });
 expect(adapter.window.destroy).toHaveBeenCalledOnce();
});
