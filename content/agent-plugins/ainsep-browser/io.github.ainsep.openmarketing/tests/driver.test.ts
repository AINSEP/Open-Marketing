import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { BrowserDriver, Outcome } from "@open-marketing/contracts";
import { browserDriverSuite, driverSuitePage } from "@open-marketing/browser/testing";
import { createBrowserBackend, probeCompanionInstallation } from "../src/index.js";
import { createCompanionDouble } from "./companion-double.js";

const url = "https://fixture.test/";
const frameUrl = "https://frame.example/";
const companionPath = "/opt/ainsep/apps/chrome-native-host/ainsep.mjs";
function setup(input: { browser?: "chrome" | "firefox"; legacyUpload?: boolean; settings?: unknown; readDiscovery?: () => Promise<unknown> } = {}) {
  const companion = createCompanionDouble({ pages: { [url]: driverSuitePage({ url, frameUrl }) }, shared: [url] }, { browser: input.browser, legacyUpload: input.legacyUpload });
  const driver = createBrowserBackend({ openChannel: companion.openChannel,
    settings: input.settings ?? { companionPath, browser: input.browser ?? "chrome" } }, { readDiscovery: input.readDiscovery });
  return { companion, driver };
}
function value<T>(outcome: Outcome<T>): T { if (!outcome.ok) throw new Error(outcome.error.message); return outcome.value; }
function failure(outcome: Outcome<unknown>): string { return outcome.ok ? "ok" : outcome.error.message; }
async function firstTab(input: { driver: BrowserDriver }): Promise<string> { return value(await input.driver.tabs({ op: "list" })).tabs[0]!.tabId; }
async function ref(input: { driver: BrowserDriver; tabId: string; name: string }): Promise<string> {
  const found = value(await input.driver.look({ op: "find", tabId: input.tabId, query: input.name }));
  if (found.op !== "find" || !found.matches[0]) throw new Error("missing " + input.name);
  return found.matches[0].ref;
}

browserDriverSuite({ expectedMissing: ["popups"], name: "AINSEP driver (Chrome)", snapshotFieldNames: false, create: async () => ({ driver: setup().driver, url, frameUrl }) });
browserDriverSuite({ expectedMissing: ["popups", "screenshot", "dialogs", "hover"], name: "AINSEP driver (Firefox, partial)", snapshotFieldNames: false, create: async () => ({ driver: setup({ browser: "firefox" }).driver, url, frameUrl }) });

describe("AINSEP backend specifics", () => {
  it("owns a private companion session from its settings and declares no federated MCP server", async () => {
    const { companion, driver } = setup();
    await firstTab({ driver });
    expect(companion.launches).toEqual([{ command: "node", args: [companionPath, "mcp", "--browser", "chrome"] }]);
    expect(existsSync(new URL("../../mcp.json", import.meta.url))).toBe(false);
    const extension = JSON.parse(readFileSync(new URL("../../plugin.json", import.meta.url), "utf8")).extensions["io.github.ainsep.openmarketing"];
    expect(extension.servers).toBeUndefined();
    expect(extension.browserDrivers[0].export).toBe("createBrowserBackend");
  });
  it("declares Firefox as partial", () => {
    expect(setup({ browser: "firefox" }).driver.capabilities({})).toMatchObject({ missing: ["popups", "screenshot", "dialogs", "hover"], upload: "host_files",
      download: "browser_downloads", approvesActionsItself: true, optional: { coordinates: false, dragDrop: false, script: false } });
  });
  it("declares that uploads are read before replying", () => {
    expect(setup().driver.capabilities({}).uploadsReadBeforeReply).toBe(true);
    expect(setup({ browser: "firefox" }).driver.capabilities({}).uploadsReadBeforeReply).toBe(true);
  });
  it("asks the user to share the tab again after the companion reconnects", async () => {
    const { companion, driver } = setup();
    const tabId = await firstTab({ driver });
    companion.drop();
    expect(failure(await driver.look({ op: "snapshot", tabId, includeText: false }))).toMatch(/^browser\.needs_user: share the tab again/);
    expect(companion.launches).toHaveLength(2);
  });
  it("keeps staged uploads working with an older companion", async () => {
    const { companion, driver } = setup({ legacyUpload: true });
    const tabId = await firstTab({ driver });
    const media = await driver.act({ tabId, localFiles: [resolve("clip.mp4")], action: { kind: "upload", ref: await ref({ driver, tabId, name: "Message" }), files: [{ mediaId: "media-1" }] } });
    expect(failure(media)).toMatch(/^browser\.needs_user: attach the file in the AINSEP sidebar/);
    expect(companion.calls.some(call => call.name === "browser_upload")).toBe(false);
    const fileId = "22222222-2222-4222-8222-222222222222";
    companion.stage({ tabId: Number(tabId), fileId });
    const staged = await driver.act({ tabId, action: { kind: "upload", ref: await ref({ driver, tabId, name: "Message" }), files: [{ stagedId: fileId }] } });
    expect(value(staged).status).toBe("sent");
  });
  it("sends Media uploads as paths and refuses mixed sources before calling the companion", async () => {
    const { companion, driver } = setup();
    const tabId = await firstTab({ driver });
    const uploadRef = await ref({ driver, tabId, name: "Message" });
    const paths = [resolve("clip.mp4")];
    const media = { mediaId: "media-1" };
    const mixed = await driver.act({ tabId, localFiles: paths, action: { kind: "upload", ref: uploadRef, files: [media, { stagedId: "staged" }] } });
    expect(failure(mixed)).toContain("Upload Media files and sidebar files in separate calls.");
    expect(value(await driver.act({ tabId, localFiles: paths, action: { kind: "upload", ref: uploadRef, files: [media] } })).status).toBe("sent");
    expect(companion.calls.filter(call => call.name === "browser_upload")).toEqual([
      { name: "browser_upload", args: { tabId: Number(tabId), ref: uploadRef, paths } },
    ]);
  });
  it("returns a download receipt with the saved name and size", async () => {
    const { driver } = setup();
    const tabId = await firstTab({ driver });
    const receipt = value(await driver.act({ tabId, action: { kind: "download", url: url + "report.csv", pdf: false } }));
    expect(receipt).toEqual({ status: "sent", observed: { navigated: false, download: { name: "report.csv", bytes: 42 } } });
  });
  it("opens and shares a page on a site that is not shared yet in Chrome", async () => {
    const { companion, driver } = setup();
    const opened = value(await driver.tabs({ op: "open", url: "https://other.test/" }));
    expect(companion.calls.map(call => call.name)).toContain("browser_open");
    expect(opened.tabs.find(tab => tab.active)?.url).toBe("https://other.test/");
  });
  it("asks the user to share a site that is not shared yet in Firefox", async () => {
    const { companion, driver } = setup({ browser: "firefox" });
    expect(failure(await driver.tabs({ op: "open", url: "https://other.test/" }))).toMatch(/^browser\.needs_user: share a tab on https:\/\/other\.test/);
    expect(companion.calls.at(-1)?.name).toBe("browser_request_tab");
    const tabId = await firstTab({ driver });
    expect(failure(await driver.tabs({ op: "navigate", tabId, url: "https://other.test/" }))).toMatch(/^browser\.needs_user: share that site/);
  });
  it("resumes a handoff only after the user chooses Resume in the sidebar", async () => {
    const { companion, driver } = setup();
    const tabId = await firstTab({ driver });
    expect(value(await driver.handoff({ op: "request", tabId, reason: "code" })).state).toBe("waiting_for_user");
    expect(companion.calls.at(-1)?.args).toMatchObject({ action: "request", reason: "verification" });
    expect(failure(await driver.handoff({ op: "resume", tabId }))).toMatch(/^browser\.needs_user/);
    expect(value(await driver.tabs({ op: "list" })).tabs[0]!.controller).toBe("user");
    companion.resume({ tabId: Number(tabId) });
    expect(value(await driver.handoff({ op: "status", tabId })).state).toBe("resumed");
  });
  it("never starts the companion without a valid companion path", async () => {
    const { companion, driver } = setup({ settings: { companionPath: "relative/ainsep.mjs" } });
    expect(failure(await driver.tabs({ op: "list" }))).toMatch(/^browser\.needs_user: Install or update AINSEP/);
    expect(companion.launches).toHaveLength(0);
  });
});

const installed = {
  schema: 1, node: "/opt/Node Runtime/bin/node", entry: "/opt/AINSEP companion/ainsep.mjs",
  version: "0.7.0", bridgeVersion: 14, browsers: ["chrome"],
};

it("launches the registered Node and entry lazily as separate arguments", async () => {
  const readDiscovery = vi.fn(async () => installed);
  const { companion, driver } = setup({ settings: {}, readDiscovery });
  try {
    expect(readDiscovery).not.toHaveBeenCalled();
    const tabs = value(await driver.tabs({ op: "list" }));
    expect(tabs.tabs).toMatchObject([{ url }]);
    expect(companion.calls.map(({ name }) => name)).toContain("browser_list_tabs");
    expect(readDiscovery).toHaveBeenCalledOnce();
    expect(companion.launches).toEqual([{ command: installed.node, args: [installed.entry, "mcp", "--browser", "chrome"] }]);
  } finally { await driver.dispose({}); }
});

it("honors a saved override without reading the registration", async () => {
  const readDiscovery = vi.fn(async () => installed);
  const nodePath = "/opt/custom/node";
  const { companion, driver } = setup({ settings: { companionPath, nodePath }, readDiscovery });
  try {
    await firstTab({ driver });
    expect(readDiscovery).not.toHaveBeenCalled();
    expect(companion.launches).toEqual([{ command: nodePath, args: [companionPath, "mcp", "--browser", "chrome"] }]);
  } finally { await driver.dispose({}); }
});

it("reports installation status from the same read-only registration used by the driver", async () => {
  const absent = async () => { throw Object.assign(new Error("No registration"), { code: "ENOENT" }); };
  const denied = async () => { throw Object.assign(new Error("Cannot read registration"), { code: "EACCES" }); };
  expect(await probeCompanionInstallation({ readDiscovery: async () => installed })).toBe("installed");
  expect(await probeCompanionInstallation({ readDiscovery: absent })).toBe("missing");
  expect(await probeCompanionInstallation({ readDiscovery: denied })).toBe("unavailable");
  expect(await probeCompanionInstallation({ readDiscovery: async () => ({ ...installed, bridgeVersion: 13 }) })).toBe("missing");
});

it.each([
  { problem: "missing registration", record: undefined },
  { problem: "unknown schema", record: { ...installed, schema: 2 } },
  { problem: "old bridge", record: { ...installed, bridgeVersion: 13 } },
  { problem: "noninteger bridge", record: { ...installed, bridgeVersion: 14.5 } },
  { problem: "relative Node", record: { ...installed, node: "bin/node" } },
  { problem: "relative entry", record: { ...installed, entry: "ainsep.mjs" } },
])("asks for setup and spawns nothing with $problem", async ({ record }) => {
  const { companion, driver } = setup({ settings: {}, async readDiscovery() {
    if (record === undefined) throw new Error("No registration file");
    return record;
  } });
  try {
    expect(failure(await driver.tabs({ op: "list" }))).toMatch(/^browser\.needs_user: Install or update AINSEP/);
    expect(companion.launches).toHaveLength(0);
  } finally { await driver.dispose({}); }
});
