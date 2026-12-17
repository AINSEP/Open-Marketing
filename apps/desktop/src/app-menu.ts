/** The application menu template: Electron's standard roles plus Check for Updates….
 * Pure data; main.ts builds it into a Menu after the app is ready.
 */
import type { MenuItemConstructorOptions } from "electron";

export const checkForUpdatesLabel = "Check for Updates…";

/** Standard menus with the update check in the app menu on macOS and the Help menu elsewhere.
 * @example buildMenuTemplate({ platform: "darwin", appName: "Open Marketing" }, { checkForUpdates: () => {} });
 * @complexity O(1): a fixed template.
 */
export function buildMenuTemplate(required: { platform: NodeJS.Platform; appName: string }, optional: { checkForUpdates?: () => void } = {}): MenuItemConstructorOptions[] {
 const mac = required.platform === "darwin";
 const check: MenuItemConstructorOptions[] = optional.checkForUpdates ? [{ label: checkForUpdatesLabel, click: () => optional.checkForUpdates?.() }] : [];
 const appMenu: MenuItemConstructorOptions[] = mac ? [{
  label: required.appName,
  submenu: [{ role: "about" }, ...check, { type: "separator" }, { role: "services" }, { type: "separator" },
   { role: "hide" }, { role: "hideOthers" }, { role: "unhide" }, { type: "separator" }, { role: "quit" }],
 }] : [];
 return [
  ...appMenu,
  { role: "fileMenu" },
  { role: "editMenu" },
  { role: "viewMenu" },
  { role: "windowMenu" },
  { role: "help", submenu: mac ? [] : [...check, ...(check.length ? [{ type: "separator" } as const] : []), { role: "about" }] },
 ];
}
