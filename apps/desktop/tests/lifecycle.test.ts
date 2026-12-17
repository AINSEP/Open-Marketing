import { expect, it } from "vitest";
import { activateAction, quitsWhenLastWindowCloses } from "../src/lifecycle.js";

it("quits on the last window close everywhere except macOS", () => {
 expect(quitsWhenLastWindowCloses({ platform: "darwin" })).toBe(false);
 for (const platform of ["win32", "linux", "freebsd"] as const) expect(quitsWhenLastWindowCloses({ platform })).toBe(true);
});

it("dock activate focuses a live window, reopens a closed one while running, and does nothing elsewhere or when not running", () => {
 expect(activateAction({ platform: "darwin", hasWindow: true, running: true })).toBe("focus");
 expect(activateAction({ platform: "darwin", hasWindow: false, running: true })).toBe("reopen");
 expect(activateAction({ platform: "darwin", hasWindow: false, running: false })).toBe("none");
 expect(activateAction({ platform: "win32", hasWindow: false, running: true })).toBe("none");
});
