import type { MenuItemConstructorOptions } from "electron";
import { expect, it, vi } from "vitest";
import { buildMenuTemplate, checkForUpdatesLabel, websiteUrl, type MenuActions } from "../src/app-menu.js";

type Item = MenuItemConstructorOptions;
const actions = () => ({ openSettings: vi.fn(), checkForUpdates: vi.fn(), openExternal: vi.fn(), openLogsFolder: vi.fn() }) satisfies MenuActions;
const build = (input: { platform: NodeJS.Platform; packaged?: boolean; actions?: MenuActions }) =>
 buildMenuTemplate({ platform: input.platform, appName: "Open Marketing", packaged: input.packaged ?? true }, { actions: input.actions ?? actions() });
const submenu = ({ template, match }: { template: Item[]; match: (item: Item) => boolean }): Item[] => (template.find(match)?.submenu ?? []) as Item[];
const byLabel = ({ label }: { label: string }) => (item: Item) => item.label === label;
const roles = ({ items }: { items: Item[] }) => items.flatMap(item => item.role ? [item.role] : []);

it("has an app menu on macOS with About, Settings, Check for Updates and Quit, wired to the actions", () => {
 const a = actions();
 const app = submenu({ template: build({ platform: "darwin", actions: a }), match: byLabel({ label: "Open Marketing" }) });
 expect(roles({ items: app })).toEqual(expect.arrayContaining(["about", "quit"]));
 app.find(byLabel({ label: "Settings…" }))?.click?.({} as never, undefined, {} as never);
 app.find(byLabel({ label: checkForUpdatesLabel }))?.click?.({} as never, undefined, {} as never);
 expect(a.openSettings).toHaveBeenCalledOnce();
 expect(a.checkForUpdates).toHaveBeenCalledOnce();
 expect(app.find(byLabel({ label: "Settings…" }))?.accelerator).toBe("CommandOrControl+,");
});

it("has no app menu off macOS: Settings and Quit under File, updates and About under Help", () => {
 const template = build({ platform: "win32" });
 expect(template.some(byLabel({ label: "Open Marketing" }))).toBe(false);
 const file = submenu({ template, match: byLabel({ label: "File" }) });
 expect(file.map(item => item.label ?? item.role).filter(Boolean)).toEqual(["Settings…", "quit"]);
 const help = submenu({ template, match: item => item.role === "help" });
 expect(help.map(item => item.label ?? item.role)).toEqual(expect.arrayContaining([checkForUpdatesLabel, "about"]));
});

it("Edit carries undo, redo, cut, copy, paste and select all so Cmd+C and Cmd+V work", () => {
 for (const platform of ["darwin", "win32", "linux"] as const) {
  expect(roles({ items: submenu({ template: build({ platform }), match: byLabel({ label: "Edit" }) }) })).toEqual(["undo", "redo", "cut", "copy", "paste", "selectAll"]);
 }
});

it("View has zoom and reload, and developer tools only when unpackaged", () => {
 const packaged = roles({ items: submenu({ template: build({ platform: "darwin", packaged: true }), match: byLabel({ label: "View" }) }) });
 expect(packaged).toEqual(expect.arrayContaining(["reload", "zoomIn", "zoomOut", "resetZoom"]));
 expect(packaged).not.toContain("toggleDevTools");
 expect(roles({ items: submenu({ template: build({ platform: "darwin", packaged: false }), match: byLabel({ label: "View" }) }) })).toContain("toggleDevTools");
});

it("has a Window menu and a Help menu linking to the website and the logs folder", () => {
 const a = actions();
 const template = build({ platform: "darwin", actions: a });
 expect(template.some(item => item.role === "windowMenu")).toBe(true);
 const help = submenu({ template, match: item => item.role === "help" });
 help.find(byLabel({ label: "Open Marketing Website" }))?.click?.({} as never, undefined, {} as never);
 help.find(byLabel({ label: "Open Logs Folder" }))?.click?.({} as never, undefined, {} as never);
 expect(a.openExternal).toHaveBeenCalledWith({ url: websiteUrl });
 expect(websiteUrl).toBe("https://openmarketing.app");
 expect(a.openLogsFolder).toHaveBeenCalledOnce();
});

it("omits Check for Updates when no checker is supplied", () => {
 const { checkForUpdates: _omit, ...rest } = actions();
 const app = submenu({ template: build({ platform: "darwin", actions: rest }), match: byLabel({ label: "Open Marketing" }) });
 expect(app.some(byLabel({ label: checkForUpdatesLabel }))).toBe(false);
});

it("offers a browser sign-in under Help only when the app owns a local server", () => {
 const openInBrowser = vi.fn();
 const help = (given: MenuActions) => submenu({ template: build({ platform: "darwin", actions: given }), match: item => item.role === "help" });
 help({ ...actions(), openInBrowser }).find(byLabel({ label: "Open in Your Browser" }))?.click?.({} as never, undefined, {} as never);
 expect(openInBrowser).toHaveBeenCalledOnce();
 expect(help(actions()).some(byLabel({ label: "Open in Your Browser" }))).toBe(false);
});
