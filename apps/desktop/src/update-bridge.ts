import type { BrowserWindow, IpcMain } from "electron";
import { registerAppVersionBridge, type AppVersionBridgeRequired } from "@jini-ai/desktop-host/electron";
import { registerUpdateCheckIpc } from "@jini-ai/desktop-host/electron/updates";
import { isTrustedSender } from "@jini-ai/desktop-host/electron/preload";
import { isSameOrigin } from "@jini-ai/desktop-host/electron/navigation-policy";
import type { DesktopUpdates } from "./updates.js";

interface LocalStudio {
 window: BrowserWindow;
 origin: string;
}

/** Only local Studio's current main frame can invoke these zero-payload operations. */
export function bindUpdateBridge(required: LocalStudio & {
 updates: DesktopUpdates;
 app: AppVersionBridgeRequired["app"];
}): void {
 const { window, origin, updates, app } = required;
 const isAllowedUrl = ({ url }: { url: string }) => isSameOrigin({ candidate: url, reference: origin });
 // Adapt Jini's positional IPC registration and Electron's variadic invoke callback.
 const ipcMain: Pick<IpcMain, "handle"> = {
  handle: (channel, listener) => {
   window.webContents.ipc.handle(channel, (event, ...args: unknown[]) => {
    if (args.length || !isTrustedSender({ event, window, isAllowedUrl })) throw new Error("Invalid desktop update request");
    return listener(event);
   });
  },
 };
 // Dev copies use Jini's package fallback. No git process or checkout is required.
 registerAppVersionBridge({ ipcMain, app, channel: "om:app-version",
  repoRoot: "", describeTag: async () => "", versionFromTag: () => null, devSuffix: "-dev",
 });
 registerUpdateCheckIpc({ ipcMain, channel: "om:check-updates", checkNow: updates.checkNow });
 ipcMain.handle("om:update-state", updates.getUpdateState);
 ipcMain.handle("om:install-update", updates.installAndRestart);
}
