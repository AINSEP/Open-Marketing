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
