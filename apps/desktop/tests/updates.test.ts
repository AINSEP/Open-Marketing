import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import type { NativeMessageBoxOptions } from "@jini-ai/desktop-host/electron/updates";
import { createAppVersionLoader, createUpdateCheck } from "@jini-ai/desktop-host/app-version";
import { bindUpdateBridge } from "../src/update-bridge.js";
import { createDesktopUpdates, disableUpdaterEnv, updateCheckNotice, updaterSkipReason, type NativeUpdater, type UpdateHostPorts } from "../src/updates.js";

const dirs: string[] = [];
const afterEachCleanup: Array<() => void> = [];
afterEach(() => {
 for (const stop of afterEachCleanup.splice(0)) stop();
 vi.useRealTimers();
 for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** A stand-in for electron-updater's autoUpdater: a real EventEmitter (so `on` keeps the native two-argument ABI),
 * recording calls and never touching the network. */
class FakeUpdater extends EventEmitter {
 autoDownload = false;
 autoInstallOnAppQuit = true;
 autoRunAppAfterInstall = true;
 calls: string[] = [];
 available: string | undefined = undefined;
 async checkForUpdates() {
  this.calls.push("check");
  return this.available ? { isUpdateAvailable: true, updateInfo: { version: this.available } } : { isUpdateAvailable: false, updateInfo: { version: "0.1.0" } };
 }
 quitAndInstall() { this.calls.push("quitAndInstall"); }
}

function fixture(optional: { isPackaged?: boolean; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv; available?: string } = {}) {
 const native = new FakeUpdater();
 native.available = optional.available;
 const boxes: NativeMessageBoxOptions[] = [];
 const logs: string[] = [];
 const loads: string[] = [];
 const quit = vi.fn();
 let answer = 0;
 const presence = mkdtempSync(join(tmpdir(), "om-update-"));
 dirs.push(presence);
 const ports: UpdateHostPorts<object> = {
  isPackaged: optional.isPackaged ?? true,
  platform: optional.platform ?? "darwin",
  env: optional.env ?? {},
  currentVersion: () => "0.1.0",
  loadNativeUpdater: async () => { loads.push("load"); return native as unknown as NativeUpdater; },
  quitIdle: () => true,
  controllerDeps: () => ({ platform: optional.platform ?? "darwin", pid: process.pid, presenceDir: presence, now: () => Date.now(), quit, log: ({ message }) => logs.push(message) }),
  // No windows are open, so Jini shows app-modal boxes through the one-argument form.
  dialog: { showMessageBox: async (options: NativeMessageBoxOptions) => { boxes.push(options); return { response: answer }; } } as never,
  windows: { getFocusedWindow: () => null, getAllWindows: () => [] },
  log: ({ message }) => logs.push(message),
 };
 const updates = createDesktopUpdates({ ports });
 afterEachCleanup.push(updates.updater.willQuit);
 return { updates, native, boxes, logs, loads, quit, ports, answer: ({ value }: { value: number }) => { answer = value; } };
}

it("skips the updater for dev, unsupported platforms, the Store and the disable variable", () => {
 expect(updaterSkipReason({ isPackaged: false, platform: "darwin", env: {} })).toBe("not packaged (dev launch)");
 expect(updaterSkipReason({ isPackaged: true, platform: "linux", env: {} })).toBe("no published build for linux");
 expect(updaterSkipReason({ isPackaged: true, platform: "win32", env: {} }, { windowsStore: true })).toContain("Microsoft Store");
 expect(updaterSkipReason({ isPackaged: true, platform: "win32", env: { [disableUpdaterEnv]: "1" } })).toBe(`${disableUpdaterEnv}=1`);
 expect(updaterSkipReason({ isPackaged: true, platform: "darwin", env: {} })).toBeNull();
 expect(updaterSkipReason({ isPackaged: true, platform: "win32", env: {} })).toBeNull();
});

it("a dev launch never loads electron-updater and logs why", async () => {
 const { updates, loads, logs, native } = fixture({ isPackaged: false });
 await updates.updater.start();
 expect(loads).toEqual([]);
 expect(logs).toContain("auto-update off: not packaged (dev launch)");
 expect(native.calls).toEqual([]);
});

it("the disable variable keeps a packaged launch off", async () => {
 const { updates, loads, logs } = fixture({ env: { [disableUpdaterEnv]: "1" } });
 await updates.updater.start();
 expect(loads).toEqual([]);
 expect(logs).toContain(`auto-update off: ${disableUpdaterEnv}=1`);
});

it("a packaged launch downloads in the background and installs on quit (macOS)", async () => {
 const { updates, loads, native } = fixture();
 await updates.updater.start();
 expect(loads).toEqual(["load"]);
 expect(native.autoDownload).toBe(true);
 expect(native.listenerCount("update-downloaded")).toBe(1);
 expect(native.calls).toEqual([]); // the first check waits on its timer; nothing ran at construction
 expect(updates.updater.finalQuitHeldForUpdate()).toBe(false); // nothing downloaded: quit proceeds
});

it("a downloaded update asks to restart, and Restart installs through the normal quit", async () => {
 const { updates, native, boxes, answer } = fixture({ platform: "win32" });
 await updates.updater.start();
 expect(native.autoInstallOnAppQuit).toBe(true); // Windows installs on quit
 answer({ value: 0 }); // Restart is button 0
 native.emit("update-downloaded", { version: "0.2.0" });
 await new Promise(resolve => setTimeout(resolve, 0));
 expect(boxes).toHaveLength(1);
 expect(boxes[0]?.message).toBe("An update to Open Marketing is ready");
 expect(boxes[0]?.detail).toContain("0.2.0");
 expect(boxes[0]?.buttons?.[0]).toBe("Restart");
 expect(updates.updater.readyVersion()).toBe("0.2.0");
});

it("Check for Updates… on a dev copy explains instead of checking", async () => {
 const { updates, boxes, native } = fixture({ isPackaged: false });
 expect(await updates.checkNow()).toEqual({ kind: "unavailable", reason: "not packaged (dev launch)" });
 expect(boxes[0]?.message).toBe("Updates only work in the installed app");
 expect(native.calls).toEqual([]);
});

it("Check for Updates… on a packaged copy says when it is up to date", async () => {
 const { updates, boxes, native } = fixture();
 expect(await updates.checkNow()).toMatchObject({ kind: "up-to-date" });
 expect(native.calls).toEqual(["check"]);
 expect(boxes[0]?.message).toContain("You’re up to date");
});

it("Check for Updates… reports a download it started", async () => {
 const { updates, boxes } = fixture({ available: "0.3.0" });
 expect(await updates.checkNow()).toMatchObject({ kind: "downloading", version: "0.3.0" });
 expect(boxes[0]?.message).toBe("Downloading Open Marketing 0.3.0…");
});

it("explains a network failure in plain words", () => {
 const notice = updateCheckNotice({ outcome: { kind: "error" }, currentVersion: "0.1.0", isPackaged: true, automaticUpdates: true, errorMessage: "net::ERR_INTERNET_DISCONNECTED" });
 expect(notice?.detail).toContain("couldn’t reach the update server");
});

it("Jini checks after boot, repeats for the owner, and stops on quit", async () => {
 vi.useFakeTimers();
 const { updates, native } = fixture();
 await updates.updater.start();
 await vi.advanceTimersByTimeAsync(30_000);
 expect(native.calls).toEqual(["check"]);
 await vi.advanceTimersByTimeAsync(4 * 60 * 60_000 + 15 * 60_000);
 expect(native.calls).toEqual(["check", "check"]);
 updates.updater.willQuit();
 await vi.advanceTimersByTimeAsync(5 * 60 * 60_000);
 expect(native.calls).toHaveLength(2);
});

function settings(optional: Parameters<typeof fixture>[0] = {}) {
 const host = fixture(optional);
 const origin = "http://127.0.0.1:43120";
 const mainFrame = { url: origin };
 const handle = vi.fn();
 const sender = { mainFrame, ipc: { handle } };
 const window = { webContents: sender } as unknown as Parameters<typeof bindUpdateBridge>[0]["window"];
 bindUpdateBridge({ window, origin, updates: host.updates, app: { isPackaged: host.ports.isPackaged, getVersion: host.ports.currentVersion } });
 const event = { sender, senderFrame: mainFrame };
 const channels = new Map(handle.mock.calls.map(([name, listener]) => [name, listener]));
 const bridge = {
  getAppVersion: async () => channels.get("om:app-version")(event),
  checkForUpdates: async () => channels.get("om:check-updates")(event),
  getUpdateState: async () => channels.get("om:update-state")(event),
  installAndRestart: async () => channels.get("om:install-update")(event),
 };
 return { ...host, bridge, event, channels };
}

it("accepts the Jini renderer controllers and requests restart only for a staged update", async () => {
 const { bridge, native, quit, answer, updates } = settings({ available: "0.3.0" });
 const loader = createAppVersionLoader({ bridge });
 const stop = loader.start();
 await vi.waitFor(() => expect(loader.getSnapshot().version).toBe("0.1.0"));
 stop();
 expect(await bridge.getUpdateState()).toEqual({ kind: "idle" });
 expect(await bridge.installAndRestart()).toBe(false);
 const check = createUpdateCheck({ bridge, onDone: vi.fn(), report: vi.fn() });
 await check.checkForUpdates();
 expect(native.calls).toEqual(["check"]);
 expect(await bridge.getUpdateState()).toEqual({ kind: "downloading", version: "0.3.0" });
 answer({ value: 1 });
 native.emit("update-downloaded", { version: "0.3.0" });
 await vi.waitFor(async () => expect(await bridge.getUpdateState()).toEqual({ kind: "ready", version: "0.3.0" }));
 expect(quit).not.toHaveBeenCalled();
 expect(await bridge.installAndRestart()).toBe(true);
 expect(quit).toHaveBeenCalledOnce();
 expect(native.calls).toEqual(["check"]);
 expect(updates.updater.finalQuitHeldForUpdate()).toBe(true);
 expect(native.calls).toEqual(["check", "quitAndInstall"]);
 expect(native.autoRunAppAfterInstall).toBe(true);
});

it("refuses extra arguments, other windows, subframes and navigated frames on every channel", () => {
 const { channels, event, loads } = settings();
 expect(channels.size).toBe(4);
 for (const invoke of channels.values()) {
  expect(() => invoke(event, {})).toThrow();
  expect(() => invoke({ ...event, sender: {} })).toThrow();
  expect(() => invoke({ ...event, senderFrame: { ...event.senderFrame } })).toThrow();
 }
 event.senderFrame.url = "https://other.example/";
 for (const invoke of channels.values()) expect(() => invoke(event)).toThrow();
 expect(loads).toEqual([]);
});

it("reports disabled launches without loading the updater", async () => {
 const { bridge, loads } = settings({ isPackaged: false });
 expect(await bridge.getAppVersion()).toBe("0.1.0-dev");
 expect(await bridge.getUpdateState()).toMatchObject({ kind: "unavailable" });
 await bridge.checkForUpdates();
 expect(await bridge.installAndRestart()).toBe(false);
 expect(loads).toEqual([]);
});

it("projects background events without exposing native errors or invalid versions", async () => {
 const { bridge, updates, native } = settings();
 await updates.updater.start();
 native.emit("checking-for-update");
 expect(await bridge.getUpdateState()).toEqual({ kind: "checking" });
 native.emit("update-not-available");
 expect(await bridge.getUpdateState()).toEqual({ kind: "up-to-date", version: "0.1.0" });
 native.emit("update-available", { version: "1.2.3", extra: "ignored" });
 expect(await bridge.getUpdateState()).toEqual({ kind: "downloading", version: "1.2.3" });
 native.emit("error", new Error("private details"));
 expect(await bridge.getUpdateState()).toEqual({ kind: "error" });
 native.emit("update-downloaded", { version: "invalid\nversion" });
 await Promise.resolve();
 expect(await bridge.getUpdateState()).toEqual({ kind: "error" });
 expect(await bridge.installAndRestart()).toBe(false);
});
