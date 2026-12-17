import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import type { NativeMessageBoxOptions } from "@jini-ai/desktop-host/electron/updates";
import { createAutoUpdateController } from "@jini-ai/desktop-host/shell/auto-update-controller";
import { buildMenuTemplate, checkForUpdatesLabel } from "../src/app-menu.js";
import { createDesktopUpdates, disableUpdaterEnv, updateCheckNotice, updaterSkipReason, type NativeUpdater, type UpdateHostPorts } from "../src/updates.js";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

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
  controllerDeps: () => ({ platform: optional.platform ?? "darwin", pid: process.pid, presenceDir: presence, now: () => Date.now(), quit: () => {}, log: ({ message }) => logs.push(message) }),
  // No windows are open, so Jini shows app-modal boxes through the one-argument form.
  dialog: { showMessageBox: async (options: NativeMessageBoxOptions) => { boxes.push(options); return { response: answer }; } } as never,
  windows: { getFocusedWindow: () => null, getAllWindows: () => [] },
  log: ({ message }) => logs.push(message),
 };
 // The real controller with inert timers: nothing is scheduled, so no check ever reaches the network.
 const timers = { setTimeout: () => ({}), setInterval: () => ({}), clear: () => {} };
 const updates = createDesktopUpdates({ ports }, { createController: deps => createAutoUpdateController({ ...deps, timers } as typeof deps) });
 return { updates, native, boxes, logs, loads, answer: ({ value }: { value: number }) => { answer = value; } };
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

it("puts Check for Updates… in the app menu on macOS and the Help menu elsewhere", () => {
 let clicks = 0;
 const click = () => { clicks += 1; };
 const labelsOf = ({ items }: { items: { label?: string }[] }): string[] => items.flatMap(item => item.label ? [item.label] : []);
 const mac = buildMenuTemplate({ platform: "darwin", appName: "Open Marketing" }, { checkForUpdates: click });
 const appMenu = mac[0] as { label: string; submenu: { label?: string; click?: () => void }[] };
 expect(appMenu.label).toBe("Open Marketing");
 expect(labelsOf({ items: appMenu.submenu })).toContain(checkForUpdatesLabel);
 appMenu.submenu.find(item => item.label === checkForUpdatesLabel)?.click?.();
 expect(clicks).toBe(1);
 const win = buildMenuTemplate({ platform: "win32", appName: "Open Marketing" }, { checkForUpdates: click });
 const help = win.find(item => item.role === "help") as { submenu: { label?: string }[] };
 expect(labelsOf({ items: help.submenu })).toEqual([checkForUpdatesLabel]);
 expect(win.some(item => item.label === "Open Marketing")).toBe(false);
});
