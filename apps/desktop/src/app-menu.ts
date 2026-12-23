/** The application menu template. Pure data; main.ts builds it into a Menu after the app is ready.
 * Zoom and reload use Electron's own roles: Studio has no host preload, so Jini's channel-based
 * zoom/find items (which message a renderer hook) would do nothing here.
 */
import type { MenuItemConstructorOptions } from "electron";

export const checkForUpdatesLabel = "Check for Updates…";
export const websiteUrl = "https://openmarketing.app";

export interface MenuActions {
 openSettings(): void;
 checkForUpdates?(): void;
 openExternal(required: { url: string }): void;
 openLogsFolder(): void;
 openInBrowser?(): void;
}

type Item = MenuItemConstructorOptions;
const separator: Item = { type: "separator" };

function settingsItem(required: { actions: MenuActions }): Item {
 return { label: "Settings…", accelerator: "CommandOrControl+,", click: () => required.actions.openSettings() };
}

function checkItems(required: { actions: MenuActions }): Item[] {
 const { checkForUpdates } = required.actions;
 return checkForUpdates ? [{ label: checkForUpdatesLabel, click: () => checkForUpdates() }] : [];
}

function appMenu(required: { appName: string; actions: MenuActions }): Item {
 return { label: required.appName, submenu: [
  { role: "about" }, ...checkItems(required), separator, settingsItem(required), separator,
  { role: "services" }, separator, { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, separator, { role: "quit" },
 ] };
}

const editMenu: Item = { label: "Edit", submenu: [
 { role: "undo" }, { role: "redo" }, separator, { role: "cut" }, { role: "copy" }, { role: "paste" }, { role: "selectAll" },
] };

function viewMenu(required: { packaged: boolean }): Item {
 return { label: "View", submenu: [
  { role: "reload" }, { role: "forceReload" },
  // Developer tools only for source runs; a packaged app never offers them.
  ...(required.packaged ? [] : [{ role: "toggleDevTools" } as Item]),
  separator, { role: "resetZoom" }, { role: "zoomIn" }, { role: "zoomOut" }, separator, { role: "togglefullscreen" },
 ] };
}

function browserItems(required: { actions: MenuActions }): Item[] {
 const { openInBrowser } = required.actions;
 return openInBrowser ? [{ label: "Open in Your Browser", click: () => openInBrowser() }] : [];
}

function helpMenu(required: { mac: boolean; actions: MenuActions }): Item {
 const own: Item[] = required.mac ? [] : [...checkItems(required), { role: "about" }, separator];
 return { role: "help", submenu: [
  ...own,
  ...browserItems(required),
  { label: "Open Marketing Website", click: () => required.actions.openExternal({ url: websiteUrl }) },
  { label: "Open Logs Folder", click: () => required.actions.openLogsFolder() },
 ] };
}

/** The full template for one platform.
 * @example buildMenuTemplate({ platform: "darwin", appName: "Open Marketing", packaged: true }, { actions });
 * @complexity O(1): a fixed template.
 */
export function buildMenuTemplate(required: { platform: NodeJS.Platform; appName: string; packaged: boolean }, optional: { actions: MenuActions }): Item[] {
 const mac = required.platform === "darwin";
 const { actions } = optional;
 const file: Item = mac ? { role: "fileMenu" } : { label: "File", submenu: [settingsItem({ actions }), separator, { role: "quit" }] };
 return [
  ...(mac ? [appMenu({ appName: required.appName, actions })] : []),
  file, editMenu, viewMenu({ packaged: required.packaged }), { role: "windowMenu" }, helpMenu({ mac, actions }),
 ];
}
