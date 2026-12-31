import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { expect, it, vi } from "vitest";

const bounds = { x: 0, y: 0, width: 1440, height: 900 };
const child = Object.assign(new EventEmitter(), {
 pid: undefined, exitCode: null, signalCode: null, stdout: new PassThrough(), stderr: new PassThrough(),
});

vi.mock("node:child_process", () => ({
 spawn: vi.fn(() => {
  queueMicrotask(() => child.stdout.write('OM_READY {"studioUrl":"http://127.0.0.1:43120/"}\n'));
  return child;
 }),
 spawnSync: vi.fn(),
}));
vi.mock("../src/desktop-log.js", () => ({ createDesktopLog: () => ({ info: vi.fn(), error: vi.fn() }) }));
vi.mock("../src/run-marker.js", () => ({ markRun: () => () => {} }));
vi.mock("@jini-ai/desktop-host/shutdown", async importOriginal => ({
 ...await importOriginal<typeof import("@jini-ai/desktop-host/shutdown")>(), routeQuitSignals: vi.fn(),
}));
vi.mock("../src/lifecycle.js", async importOriginal => {
 const real = await importOriginal<typeof import("../src/lifecycle.js")>();
 return { ...real, quitsWhenLastWindowCloses: () => real.quitsWhenLastWindowCloses({ platform: "linux" }) };
});

const quit = vi.fn();
const app = Object.assign(new EventEmitter(), {
 isPackaged: false, name: "Open Marketing", getPath: () => process.cwd(), getVersion: () => "0.0.0", getLocale: () => "en",
 whenReady: async () => {}, requestSingleInstanceLock: () => true, quit,
});
const windows: TestWindow[] = [];

class TestWindow extends EventEmitter {
 webContents = Object.assign(new EventEmitter(), { setWindowOpenHandler: vi.fn(), ipc: { handle: vi.fn() } });
 loadURL = vi.fn(async (_url: string) => {});
 show = vi.fn();
 destroyed = false;
 constructor() { super(); windows.push(this); }
 getBounds() { return bounds; }
 isDestroyed() { return this.destroyed; }
 destroy() {
  this.destroyed = true;
  this.emit("closed");
  if (windows.every(window => window.destroyed)) app.emit("window-all-closed");
 }
}

vi.mock("electron", () => ({
 app, BrowserWindow: TestWindow, dialog: {}, shell: {},
 Menu: { buildFromTemplate: vi.fn(), setApplicationMenu: vi.fn() },
 screen: { getPrimaryDisplay: () => ({ workArea: bounds }), getAllDisplays: () => [{ bounds, workArea: bounds }] },
 session: { fromPartition: () => ({
  setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn(),
  webRequest: { onBeforeRequest: vi.fn(), onHeadersReceived: vi.fn() },
 }) },
}));

it("keeps the failure window available after the local server crashes on Linux", async () => {
 vi.stubEnv("OM_TRACE_PATH", undefined);
 vi.stubEnv("OM_MODE", "local-sandbox");
 vi.stubEnv("OM_STUDIO_DEV_URL", undefined);
 vi.stubEnv("OM_NODE_EXECUTABLE", process.execPath);
 vi.stubEnv("OM_SERVER_ENTRY", process.execPath);
 vi.stubEnv("OM_STATE_ROOT", process.cwd());
 try {
  await import("../src/main.js");
  await vi.waitFor(() => expect(windows[0]?.show).toHaveBeenCalledOnce());

  const serverEnv = vi.mocked(spawn).mock.calls[0]?.[2]?.env;
  expect(serverEnv?.OM_DESKTOP_LOGS).toBe(process.cwd());
  expect(serverEnv).not.toHaveProperty("OM_TRACE_PATH");
  const timing = JSON.parse(serverEnv?.OM_DESKTOP_STARTUP ?? "{}");
  expect(timing).toEqual({ startedAt: expect.any(Number), endedAt: expect.any(Number) });
  expect(timing.startedAt).toBeLessThanOrEqual(timing.endedAt);
  child.stderr.end();
  child.emit("exit", 1, null);
  await vi.waitFor(() => expect(windows[0].isDestroyed()).toBe(true));
  await new Promise<void>(resolve => setImmediate(resolve));
  expect(quit).not.toHaveBeenCalled();
  expect(windows[1].show).toHaveBeenCalledOnce();
  expect(decodeURIComponent(windows[1].loadURL.mock.calls[0][0])).toContain("Local OM server exited");

  windows[1].destroy();
  await vi.waitFor(() => expect(quit).toHaveBeenCalledOnce());
 } finally {
  vi.unstubAllEnvs();
 }
});
