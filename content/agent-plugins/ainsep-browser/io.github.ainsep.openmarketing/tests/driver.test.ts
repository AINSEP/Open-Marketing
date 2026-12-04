import { existsSync, readFileSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import type { BrowserDriver, Outcome } from "@open-marketing/contracts";
import { browserDriverSuite, driverSuitePage } from "@open-marketing/browser/testing";
import { createBrowserBackend } from "../src/index.js";
import { createCompanionDouble } from "./companion-double.js";

const url = "https://fixture.test/";
const frameUrl = "https://frame.example/";
const companionPath = "/opt/ainsep/apps/chrome-native-host/ainsep.mjs";
function setup(input: { browser?: "chrome" | "firefox"; settings?: unknown; stateRoot?: string } = {}) {
  const companion = createCompanionDouble({ pages: { [url]: driverSuitePage({ url, frameUrl }) }, shared: [url] }, { browser: input.browser });
  const driver = createBrowserBackend({ openChannel: companion.openChannel, stateRoot: input.stateRoot,
    settings: input.settings ?? { companionPath, browser: input.browser ?? "chrome" } });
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

browserDriverSuite({ name: "AINSEP driver (Chrome)", snapshotFieldNames: false, create: async () => ({ driver: setup().driver, url, frameUrl }) });
browserDriverSuite({ name: "AINSEP driver (Firefox, partial)", snapshotFieldNames: false, create: async () => ({ driver: setup({ browser: "firefox" }).driver, url, frameUrl }) });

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
    expect(setup({ browser: "firefox" }).driver.capabilities({})).toMatchObject({ missing: ["popups", "screenshot", "dialogs", "hover"], upload: "user_staged",
      download: "browser_downloads", approvesActionsItself: true, optional: { coordinates: false, dragDrop: false, script: false } });
  });
  it("asks the user to share the tab again after the companion reconnects", async () => {
    const { companion, driver } = setup();
    const tabId = await firstTab({ driver });
    companion.drop();
    expect(failure(await driver.look({ op: "snapshot", tabId, includeText: false }))).toMatch(/^browser\.needs_user: share the tab again/);
    expect(companion.launches).toHaveLength(2);
  });
  it("hands uploads of OM media to the user and uploads files the user staged", async () => {
    const { companion, driver } = setup();
    const tabId = await firstTab({ driver });
    const media = await driver.act({ tabId, action: { kind: "upload", ref: await ref({ driver, tabId, name: "Message" }), files: [{ mediaId: "media-1" }] } });
    expect(failure(media)).toMatch(/^browser\.needs_user: attach the file in the AINSEP sidebar/);
    expect(companion.calls.some(call => call.name === "browser_upload")).toBe(false);
    const fileId = "22222222-2222-4222-8222-222222222222";
    companion.stage({ tabId: Number(tabId), fileId });
    const staged = await driver.act({ tabId, action: { kind: "upload", ref: await ref({ driver, tabId, name: "Message" }), files: [{ stagedId: fileId }] } });
    expect(value(staged).status).toBe("sent");
  });
  it("returns a download receipt with the saved name and size", async () => {
    const { driver } = setup();
    const tabId = await firstTab({ driver });
    const receipt = value(await driver.act({ tabId, action: { kind: "download", url: url + "report.csv", pdf: false } }));
    expect(receipt).toEqual({ status: "sent", observed: { navigated: false, download: { name: "report.csv", bytes: 42 } } });
  });
  it("asks the user to share a site that is not shared yet", async () => {
    const { companion, driver } = setup();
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
    expect(failure(await driver.tabs({ op: "list" }))).toMatch(/^browser\.needs_user: The AINSEP companion is unavailable/);
    expect(companion.launches).toHaveLength(0);
  });
});

it("auto-detects a versioned companion on first use and honors a saved override", async () => {
  const stateRoot = await mkdtemp(join(tmpdir(), "om-ainsep-"));
  const automatic = setup({ stateRoot, settings: {} });
  const configured = setup({ stateRoot });
  try {
    for (const version of ["9", "10"]) {
      const path = join(stateRoot, "vendor", "ainsep-in-browsers-" + version, "apps", "chrome-native-host", "ainsep.mjs");
      await mkdir(dirname(path), { recursive: true });
      await writeFile(path, "");
    }
    expect(automatic.companion.launches).toEqual([]);
    await firstTab({ driver: automatic.driver });
    await firstTab({ driver: configured.driver });
    const detected = join(stateRoot, "vendor", "ainsep-in-browsers-10", "apps", "chrome-native-host", "ainsep.mjs");
    expect(automatic.companion.launches).toEqual([{ command: "node", args: [detected, "mcp", "--browser", "chrome"] }]);
    expect(configured.companion.launches[0]?.args[0]).toBe(companionPath);
  } finally {
    await automatic.driver.dispose({});
    await configured.driver.dispose({});
    await rm(stateRoot, { recursive: true, force: true });
  }
});
