import { expect, it, vi } from "vitest";
import { createNavigationController, type BrowserRoutePort } from "../src/features/navigate/index.js";
import { testRuntime } from "./support/runtime.js";

it("publishes Dashboard again when browser history returns to the empty hash", () => {
  const { runtime } = testRuntime();
  let value = "";
  let onHistoryChange: (() => void) | undefined;
  const browser: BrowserRoutePort = {
    read() { return value; },
    write(input) { value = input.target; return { ok: true, value: input.target }; },
    listen({ listener }) { onHistoryChange = listener; return () => { onHistoryChange = undefined; }; },
  };
  const route = createNavigationController({ browser, timers: runtime.timers, timeoutMs: 5000 });
  const published = vi.fn(() => route.getSnapshot());
  route.subscribe({ listener: published });

  try {
    expect(route.getSnapshot()).toBe("workspaces");
    route.select({ target: "playground" });
    expect(published).toHaveLastReturnedWith("playground");

    value = "";
    onHistoryChange?.();

    expect(route.getSnapshot()).toBe("workspaces");
    expect(published).toHaveBeenCalledTimes(2);
    expect(published).toHaveLastReturnedWith("workspaces");
    expect(value).toBe("");
  } finally {
    route.dispose();
  }
});
