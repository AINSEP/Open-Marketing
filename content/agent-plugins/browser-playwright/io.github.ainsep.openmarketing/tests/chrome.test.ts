import { expect, it, vi } from "vitest";
import type { BrowserContext } from "playwright-core";
import type { OpenCdpRelay } from "../src/index.js";
import { createBrowserBackend } from "../src/index.js";

function unavailableRelay(): ReturnType<typeof vi.fn<OpenCdpRelay>> {
  return vi.fn<OpenCdpRelay>(async () => ({ ok: false, error: { code: "unavailable", message: "No desktop relay", retryable: false } }));
}

it("opens the persistent OM Chrome profile on first use and reuses it until disposal", async () => {
  const close = vi.fn(async () => undefined);
  const context = { close, pages: () => [], on: vi.fn() } as unknown as BrowserContext;
  const launch = vi.fn(async () => context);
  const openCdpRelay = unavailableRelay();
  const driver = createBrowserBackend({ profileRoot: "/om/profiles/workspace", openCdpRelay }, { launch });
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

it.each([
  { message: "browserType.launchPersistentContext: Chromium distribution 'chrome' is not found at /opt/google/chrome/chrome", fallback: true },
  { message: "browserType.launchPersistentContext: Target page, context or browser has been closed", fallback: false },
])("uses the desktop relay only when Chrome is missing ($fallback)", async ({ message, fallback }) => {
  const openCdpRelay = unavailableRelay();
  const driver = createBrowserBackend({ profileRoot: "/om/profiles/workspace", openCdpRelay }, {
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
  const context = { close: async () => undefined, pages: () => [page], newPage: async () => page, on: vi.fn() } as unknown as BrowserContext;
  const driver = createBrowserBackend({ profileRoot: "/om/profiles/workspace", openCdpRelay: unavailableRelay() }, {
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
  const driver = createBrowserBackend({ profileRoot: "/om/profiles/workspace", openCdpRelay: unavailableRelay() },
    { launch: async () => { throw new Error("browserType.launchPersistentContext: exit code 21 at ws://127.0.0.1:9/relay-s3cret for https://site.test/cb?code=abc, tried /Users/pat-doe/Library/chrome"); } });
  try {
    const result = await driver.tabs({ op: "list" });
    expect(result).toMatchObject({ ok: false, error: { code: "unavailable" } });
    if (!result.ok) expect(result.error.message).not.toContain("exit code 21");
    expect(written.join("")).toContain("browser.launch failed: Error: browserType.launchPersistentContext: exit code 21 at ws://[removed] for https://[removed] tried /Users/[removed]/Library/chrome");
    expect(written.join("")).not.toMatch(/relay-s3cret|code=abc|pat-doe/);
  } finally { stderr.mockRestore(); await driver.dispose({}); }
});
