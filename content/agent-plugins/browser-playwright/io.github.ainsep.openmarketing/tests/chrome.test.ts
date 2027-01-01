import { EventEmitter } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, vi } from "vitest";
import type { BrowserContext } from "playwright-core";
import type { OpenCdpRelay } from "../src/index.js";
import { createBrowserBackend } from "../src/index.js";

const profileIo = { clock: { now: () => 0 }, async writeProfileJson() {} };

function unavailableRelay(): ReturnType<typeof vi.fn<OpenCdpRelay>> {
  return vi.fn<OpenCdpRelay>(async () => ({ ok: false, error: { code: "unavailable", message: "No desktop relay", retryable: false } }));
}

it("opens the persistent OM Chrome profile on first use and reuses it until disposal", async () => {
  const close = vi.fn(async () => undefined);
  const context = { isClosed: () => false, close, pages: () => [], on: vi.fn() } as unknown as BrowserContext;
  const launch = vi.fn(async () => context);
  const openCdpRelay = unavailableRelay();
  const driver = createBrowserBackend({ ...profileIo, profileRoot: "/om/profiles/workspace", openCdpRelay }, { launch });
  try {
    expect(driver.capabilities({}).label).toBe("Open Marketing Chrome");
    expect(launch).not.toHaveBeenCalled();
    expect(await driver.tabs({ op: "list" })).toEqual({ ok: true, value: { tabs: [] } });
    expect(await driver.tabs({ op: "list" })).toMatchObject({ ok: true });
    expect(launch).toHaveBeenCalledExactlyOnceWith({ profileRoot: "/om/profiles/workspace" });
    expect(openCdpRelay).not.toHaveBeenCalled();
  } finally { await driver.dispose({}); }
  expect(close).toHaveBeenCalledOnce();
});

it("retries readiness if Chrome closed before the launch promise delivered its context", async () => {
  const events = new EventEmitter();
  let closed = false;
  const first = Object.assign(events, { pages: () => [], isClosed: () => closed });
  const ready = { pages: () => [], isClosed: () => false, on: vi.fn(), close: async () => undefined };
  const launch = vi.fn(async () => ready as unknown as BrowserContext).mockImplementationOnce(async () => {
    closed = true;
    events.emit("close");
    return first as unknown as BrowserContext;
  });
  const driver = createBrowserBackend({ ...profileIo, profileRoot: "/om/profiles/workspace", openCdpRelay: unavailableRelay() }, { launch });
  try {
    expect(await driver.tabs({ op: "list" })).toMatchObject({ ok: false, error: { code: "unavailable", retryable: true } });
    expect(await driver.tabs({ op: "list" })).toMatchObject({ ok: true });
    expect(launch).toHaveBeenCalledTimes(2);
  } finally { await driver.dispose({}); }
});

it.each([
  { message: "browserType.launchPersistentContext: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome", fallback: true },
  { message: "browserType.launchPersistentContext: Target page, context or browser has been closed", fallback: false },
])("uses the desktop relay only when Chrome is missing ($fallback)", async ({ message, fallback }) => {
  const openCdpRelay = unavailableRelay();
  const driver = createBrowserBackend({ ...profileIo, profileRoot: "/om/profiles/workspace", openCdpRelay }, {
    async launch() { throw new Error(message); },
  });
  try {
    expect(await driver.tabs({ op: "list" })).toMatchObject({ ok: false, error: { code: "unavailable",
      message: fallback ? "No desktop relay" : expect.stringContaining("Open Marketing Chrome") } });
    expect(openCdpRelay).toHaveBeenCalledTimes(fallback ? 1 : 0);
  } finally { await driver.dispose({}); }
});

it.each([
  { vendorError: "Download is starting", message: "This link starts a file download. Open the browser Downloads folder and attach the file to this chat." },
  { vendorError: "net::ERR_NAME_NOT_RESOLVED", message: "net::ERR_NAME_NOT_RESOLVED" },
])("reports the actual outcome of a failed tab navigation ($vendorError)", async ({ vendorError, message }) => {
  const url = "https://example.com/export";
  const page = { on: vi.fn(), goto: vi.fn().mockRejectedValue(new Error(`page.goto: ${vendorError} at ${url}`)),
    url: () => "about:blank", isClosed: () => false, opener: async () => null, title: async () => "" };
  const context = { isClosed: () => false, close: async () => undefined, pages: () => [page], newPage: async () => page, on: vi.fn() } as unknown as BrowserContext;
  const driver = createBrowserBackend({ ...profileIo, profileRoot: "/om/profiles/workspace", openCdpRelay: unavailableRelay() }, {
    launch: async () => context,
  });
  try {
    for (const request of [{ op: "open", url }, { op: "navigate", tabId: "t1", url }] as const) {
      const result = await driver.tabs(request);
      expect(result).toMatchObject({ ok: false, error: {
        message: expect.stringContaining(message),
      } });
      if (!result.ok) expect(result.error.message).toContain(vendorError);
    }
  } finally { await driver.dispose({}); }
});

// Root: the launch error was caught and thrown away, so an intermittent failure left no evidence (bug 217).
it("logs why Chrome did not start and keeps that out of the model's message", async () => {
  const written: string[] = [];
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(chunk => { written.push(String(chunk)); return true; });
  const driver = createBrowserBackend({ ...profileIo, profileRoot: "/om/profiles/workspace", openCdpRelay: unavailableRelay() },
    { launch: async () => { throw new Error("browserType.launchPersistentContext: exit code 21 at ws://127.0.0.1:9/relay-s3cret for https://site.test/cb?code=abc, tried /Users/pat-doe/Library/chrome"); } });
  try {
    const result = await driver.tabs({ op: "list" });
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
    if (!result.ok) expect(result.error.message).not.toContain("exit code 21");
    expect(written.join("")).toContain("browser.launch failed: Error: browserType.launchPersistentContext: exit code 21 at ws://[removed] for https://[removed] tried /Users/[removed]/Library/chrome");
    expect(written.join("")).not.toMatch(/relay-s3cret|code=abc|pat-doe/);
  } finally { stderr.mockRestore(); await driver.dispose({}); }
});

// Root: only launch and readiness causes were logged, so an `open` that failed after Chrome had started left none.
it.each([
  { step: "navigation", newPage: undefined, goto: "page.goto: net::ERR_NETWORK_CHANGED at https://site.test/cb?code=abc",
    line: "browser.navigate failed: Error: page.goto: net::ERR_NETWORK_CHANGED at https://[removed]" },
  { step: "new tab", newPage: "browserContext.newPage: Protocol error (Target.createTarget) for https://site.test/cb?code=abc", goto: undefined,
    line: "browser.call failed: Error: browserContext.newPage: Protocol error (Target.createTarget) for https://[removed]" },
])("logs why opening a tab failed at its $step", async ({ newPage, goto, line }) => {
  const written: string[] = [];
  const stderr = vi.spyOn(process.stderr, "write").mockImplementation(chunk => { written.push(String(chunk)); return true; });
  // Playwright appends a call log, which can repeat what was typed; only the first line may be kept.
  const page = { on: vi.fn(), goto: async () => { throw new Error(goto + "\nCall log:\n  - fill(\"typed-s3cret\")"); },
    url: () => "about:blank", isClosed: () => false, opener: async () => null, title: async () => "" };
  const context = { isClosed: () => false, close: async () => undefined, pages: () => [], on: vi.fn(),
    newPage: async () => { if (newPage) throw new Error(newPage); return page; } } as unknown as BrowserContext;
  const driver = createBrowserBackend({ ...profileIo, profileRoot: "/om/profiles/workspace", openCdpRelay: unavailableRelay() },
    { launch: async () => context });
  try {
    expect(await driver.tabs({ op: "open", url: "https://site.test/cb?code=abc" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(written.join("")).toBe(line + "\n");
  } finally { stderr.mockRestore(); await driver.dispose({}); }
});

it("keeps only recent profile origins and titles across browser sessions until the profile is cleared", async () => {
  const profileRoot = await mkdtemp(join(tmpdir(), "om-profile-test-"));
  const profile = join(profileRoot, "chrome");
  const events = new EventEmitter();
  let url = "about:blank";
  let time = 0;
  const page = Object.assign(events, {
    url: () => url, title: async () => "Site title", opener: async () => null, isClosed: () => false,
  });
  const storage = {
    profileRoot, clock: { now: () => time },
    writeProfileJson: async ({ filePath, data }: { filePath: string; data: unknown }) => writeFile(filePath, JSON.stringify(data)),
  };
  const open = ({ hasPage }: { hasPage: boolean }) => createBrowserBackend({ ...storage, openCdpRelay: unavailableRelay() }, {
    launch: async () => {
      await mkdir(profile, { recursive: true });
      return { isClosed: () => false, close: async () => { events.removeAllListeners(); }, pages: () => hasPage ? [page] : [], on() {} } as unknown as BrowserContext;
    },
  });
  const first = open({ hasPage: true });
  try {
    await first.tabs({ op: "list" });
    for (time = 1; time <= 14; time++) {
      url = "https://site-" + time + ".example/path?code=fixture#fragment";
      events.emit("domcontentloaded");
      await first.tabs({ op: "list" });
    }
    time = 15;
    url = "https://site-8.example/another?query=fixture";
    events.emit("domcontentloaded");
    await first.tabs({ op: "list" });
    await first.dispose({});

    const next = open({ hasPage: false });
    const result = await next.tabs({ op: "list" });
    expect(result).toMatchObject({ ok: true, value: { tabs: [], recentSites: [
      { origin: "https://site-8.example", title: "Site title", visitedAt: 15 },
      ...[14, 13, 12, 11, 10, 9, 7, 6, 5, 4, 3].map(n => ({ origin: "https://site-" + n + ".example", title: "Site title", visitedAt: n })),
    ] } });
    await next.dispose({});

    await rm(profile, { recursive: true });
    const cleared = open({ hasPage: false });
    try {
      expect(await cleared.tabs({ op: "list" })).toEqual({ ok: true, value: { tabs: [] } });
    } finally { await cleared.dispose({}); }
  } finally {
    await first.dispose({});
    await rm(profileRoot, { recursive: true, force: true });
  }
});
