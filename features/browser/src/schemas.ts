import { z } from "zod";

/** Owner-set per-origin mode. Origins not listed are allowed (defaults ON). */
export const browserSiteModeSchema = z.enum(["read", "block"]);
export type BrowserSiteMode = z.infer<typeof browserSiteModeSchema>;

const originKey = z.string().min(1).max(512);

/** The single persisted `browser` owner setting. Tabs are never persisted. */
export const browserSettingsSchema = z.strictObject({
  backendPluginId: z.string().min(1).max(256).nullable(),
  sites: z.record(originKey, browserSiteModeSchema).refine(sites => Object.keys(sites).length <= 500, "At most 500 site rules"),
  stopped: z.boolean(),
});
export type BrowserSettings = z.infer<typeof browserSettingsSchema>;

export const defaultBrowserSettings: BrowserSettings = { backendPluginId: "browser-playwright", sites: {}, stopped: false };
