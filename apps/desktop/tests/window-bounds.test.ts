import { expect, it, vi } from "vitest";
import { boundsKey, createBoundsStore, rememberWindowBounds, startupBounds, type BoundsFiles } from "../src/window-bounds.js";

const fallback = { x: 40, y: 25, width: 1360, height: 875 };
const display = { bounds: { x: 0, y: 0, width: 1920, height: 1080 } };
const memory = ({ initial }: { initial?: string } = {}) => {
 const state = { text: initial };
 const files: BoundsFiles = { read: () => state.text, write: ({ text }) => { state.text = text; } };
 return { state, store: createBoundsStore({ files }) };
};
const key = boundsKey({ userDataDir: "/user/" });

it("keys the store by one file under the user data directory", () => {
 expect(key).toBe("/user/window-bounds.json");
});

it("restores saved bounds that are still on a connected display", () => {
 const { store } = memory({ initial: JSON.stringify({ x: 200, y: 100, width: 900, height: 700 }) });
 expect(startupBounds({ store, key, displays: [display], fallback })).toEqual({ x: 200, y: 100, width: 900, height: 700 });
});

it("falls back to the centered default when nothing is saved, the file is corrupt, or the display is gone", () => {
 expect(startupBounds({ store: memory().store, key, displays: [display], fallback })).toEqual(fallback);
 expect(startupBounds({ store: memory({ initial: "{not json" }).store, key, displays: [display], fallback })).toEqual(fallback);
 expect(startupBounds({ store: memory({ initial: '{"x":"a"}' }).store, key, displays: [display], fallback })).toEqual(fallback);
 const offscreen = memory({ initial: JSON.stringify({ x: 5000, y: 5000, width: 900, height: 700 }) });
 expect(startupBounds({ store: offscreen.store, key, displays: [display], fallback })).toEqual(fallback);
});

function fakeWindow() {
 const listeners = new Map<string, () => void>();
 let bounds = { x: 10, y: 20, width: 800, height: 600 };
 return { setBounds: (next: typeof bounds) => { bounds = next; }, emit: ({ event }: { event: string }) => listeners.get(event)?.(),
  window: { getNormalBounds: () => bounds, isMinimized: () => false,
   onGeometryChange: ({ listener }: { listener: () => void }) => { listeners.set("change", listener); },
   onClose: ({ listener }: { listener: () => void }) => { listeners.set("close", listener); } } };
}

it("saves after resize and move settle (debounced), and immediately on close", () => {
 const { state, store } = memory();
 const fake = fakeWindow();
 const timers: { callback: () => void; cancelled: boolean }[] = [];
 const schedule = vi.fn(({ callback }: { callback: () => void; delayMs: number }) => { const timer = { callback, cancelled: false }; timers.push(timer); return () => { timer.cancelled = true; }; });
 rememberWindowBounds({ window: fake.window, store, key, schedule });
 fake.emit({ event: "change" }); fake.emit({ event: "change" }); fake.emit({ event: "change" });
 expect(timers.filter(timer => !timer.cancelled)).toHaveLength(1);
 expect(state.text).toBeUndefined();
 timers.find(timer => !timer.cancelled)?.callback();
 expect(JSON.parse(state.text ?? "")).toEqual({ x: 10, y: 20, width: 800, height: 600 });
 fake.setBounds({ x: 1, y: 2, width: 700, height: 500 });
 fake.emit({ event: "close" });
 expect(JSON.parse(state.text ?? "")).toEqual({ x: 1, y: 2, width: 700, height: 500 });
});

it("ignores a failing write", () => {
 const fake = fakeWindow();
 const store = createBoundsStore({ files: { read: () => undefined, write: () => { throw new Error("EACCES"); } } });
 rememberWindowBounds({ window: fake.window, store, key, schedule: () => () => {} });
 expect(() => fake.emit({ event: "close" })).not.toThrow();
});
