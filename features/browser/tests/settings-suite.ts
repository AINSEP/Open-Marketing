import { describe, expect, it } from "vitest";
import type { BrowserSettingsPort } from "../index.js";
import { context, value } from "./fixtures.js";

/** One contract for the memory settings double and the server's om_owner_settings adapter. */
export function browserSettingsSuite(required: { name: string; create: () => Promise<BrowserSettingsPort> }): void {
  describe(required.name, () => {
    it("starts with Playwright selected, no site rules and not stopped", async () => {
      const port = await required.create();
      expect(value(await port.get({ context }))).toEqual({ backendPluginId: "browser-playwright", sites: {}, stopped: false });
    });
    it("round-trips a full value", async () => {
      const port = await required.create();
      const next = { backendPluginId: "browser-playwright", sites: { "https://a.example": "read" as const, "https://b.example": "block" as const }, stopped: true };
      value(await port.set({ context, value: next }));
      expect(value(await port.get({ context }))).toEqual(next);
    });
    it("stores settings independently for each owner and workspace", async () => {
      const port = await required.create();
      const otherOwner = { ...context, scope: { ...context.scope, ownerId: "other-owner" }, principal: { kind: "owner" as const, ownerId: "other-owner" } };
      const otherWorkspace = { ...context, scope: { ...context.scope, workspaceId: "other-workspace" } };
      const defaults = { backendPluginId: "browser-playwright", sites: {}, stopped: false };
      const next = { backendPluginId: "browser-playwright", sites: { "https://a.example": "read" as const }, stopped: true };
      value(await port.set({ context, value: next }));
      expect(value(await port.get({ context: otherOwner }))).toEqual(defaults);
      expect(value(await port.get({ context: otherWorkspace }))).toEqual(defaults);

      const workspaceSettings = { ...defaults, sites: { "https://b.example": "block" as const } };
      value(await port.set({ context: otherWorkspace, value: workspaceSettings }));
      expect(value(await port.get({ context: otherWorkspace }))).toEqual(workspaceSettings);
      expect(value(await port.get({ context }))).toEqual(next);
      expect(value(await port.get({ context: otherOwner }))).toEqual(defaults);
    });
    it("rejects more than 500 site rules and keeps the old value", async () => {
      const port = await required.create();
      const sites = Object.fromEntries(Array.from({ length: 501 }, (_, i) => ["https://s" + i + ".example", "block" as const]));
      const result = await port.set({ context, value: { backendPluginId: null, sites, stopped: false } });
      expect(result.ok).toBe(false);
      expect(value(await port.get({ context })).sites).toEqual({});
    });
  });
}
