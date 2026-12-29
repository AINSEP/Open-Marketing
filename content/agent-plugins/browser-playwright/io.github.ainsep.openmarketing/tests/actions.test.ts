import { afterEach, expect, it, vi, type Mock } from "vitest";
import type { BrowserContext, Dialog, Page } from "playwright-core";
import { plan, perform } from "../src/actions.js";
import type { Live, TabState } from "../src/connection.js";

type Action = Parameters<typeof plan>[0]["action"];

function fakeDialog(required: { message: string; dismiss: () => Promise<void> }): Dialog {
  return { type: () => "confirm", message: () => required.message, accept: async () => undefined,
    dismiss: required.dismiss } as unknown as Dialog;
}

function fakeTab(required: { dialog?: Dialog } = {}): TabState {
  const page = { url: () => "http://localhost/", isClosed: () => false } as unknown as Page;
  return { tabId: "t1", page, generation: 1, refs: new Map(), controller: "agent", released: false,
    ...(required.dialog === undefined ? {} : { dialog: required.dialog }) };
}

function fakeLive(): Live {
  return { context: {} as BrowserContext, close: async () => undefined, cancel: () => undefined, resume: () => undefined,
    tabs: new Map(), downloads: { count: 0 }, windowsOpened: { count: 0 } };
}

async function planned(required: { tab: TabState; action: Action }) {
  const outcome = await plan({ tab: required.tab, action: required.action });
  if (!outcome.ok) throw new Error(outcome.error.message);
  return outcome.value;
}

afterEach(() => { vi.useRealTimers(); });

it("clears the dialog only after a resolved dismiss and reports a sent receipt", async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<void>();
  let during: Dialog | undefined;
  const tab = fakeTab();
  const dialog = fakeDialog({ message: "Continue?", dismiss: async () => { during = tab.dialog; await gate.promise; } });
  tab.dialog = dialog;
  const dispatch = await planned({ tab, action: { kind: "dialog", action: "dismiss" } });
  const running = perform({ live: fakeLive(), tab, dispatch });
  await vi.advanceTimersByTimeAsync(450);
  expect(tab.dialog).toBe(dialog);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(450);
  const receipt = await running;
  if (!receipt.ok) throw new Error(receipt.error.message);
  expect(during).toBe(dialog);
  expect(receipt.value.status).toBe("sent");
  expect(tab.dialog).toBeUndefined();
  expect(receipt.value.observed.dialog).toBeUndefined();
});

it("a rejected dismiss reports an unknown status and clears the handled dialog", async () => {
  vi.useFakeTimers();
  let during: Dialog | undefined;
  const tab = fakeTab();
  const dialog = fakeDialog({ message: "Continue?", dismiss: async () => { during = tab.dialog; throw new Error("cdp gone"); } });
  tab.dialog = dialog;
  const dispatch = await planned({ tab, action: { kind: "dialog", action: "dismiss" } });
  const running = perform({ live: fakeLive(), tab, dispatch });
  let settled = false;
  void running.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(400);
  expect(settled).toBe(true);
  const receipt = await running;
  if (!receipt.ok) throw new Error(receipt.error.message);
  expect(during).toBe(dialog);
  expect(receipt.value.status).toBe("unknown");
  expect(tab.dialog).toBeUndefined();
});

it("does not return while a dismiss that resolves after 500 ms is still pending", async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<void>();
  const dialog = fakeDialog({ message: "Continue?", dismiss: () => gate.promise });
  const tab = fakeTab({ dialog });
  const dispatch = await planned({ tab, action: { kind: "dialog", action: "dismiss" } });
  const running = perform({ live: fakeLive(), tab, dispatch });
  let settled = false;
  void running.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(500);
  expect(settled).toBe(false);
  gate.resolve();
  await vi.advanceTimersByTimeAsync(450);
  const receipt = await running;
  if (!receipt.ok) throw new Error(receipt.error.message);
  expect(receipt.value.status).toBe("sent");
  expect(tab.dialog).toBeUndefined();
});

it("a new dialog that opens during a dismiss is kept and reported", async () => {
  vi.useFakeTimers();
  const tab = fakeTab();
  const fresh = fakeDialog({ message: "Fresh", dismiss: async () => undefined });
  const old = fakeDialog({ message: "Old", dismiss: async () => { tab.dialog = fresh; } });
  tab.dialog = old;
  const dispatch = await planned({ tab, action: { kind: "dialog", action: "dismiss" } });
  const running = perform({ live: fakeLive(), tab, dispatch });
  await vi.advanceTimersByTimeAsync(450);
  const receipt = await running;
  if (!receipt.ok) throw new Error(receipt.error.message);
  expect(tab.dialog).toBe(fresh);
  expect(receipt.value.observed.dialog?.message).toBe("Fresh");
});

it("a dismiss that never settles times out as unknown and clears the dialog", async () => {
  vi.useFakeTimers();
  const dialog = fakeDialog({ message: "Continue?", dismiss: () => new Promise<void>(() => undefined) });
  const tab = fakeTab({ dialog });
  const dispatch = await planned({ tab, action: { kind: "dialog", action: "dismiss" } });
  const running = perform({ live: fakeLive(), tab, dispatch });
  await vi.advanceTimersByTimeAsync(10_450);
  const receipt = await running;
  if (!receipt.ok) throw new Error(receipt.error.message);
  expect(receipt.value.status).toBe("unknown");
  expect(tab.dialog).toBeUndefined();
});

it("a dismiss that settles after the public timeout stays unknown and is not retried", async () => {
  vi.useFakeTimers();
  const gate = Promise.withResolvers<void>();
  let calls = 0;
  const dialog = fakeDialog({ message: "Continue?", dismiss: () => { calls += 1; return gate.promise; } });
  const tab = fakeTab({ dialog });
  try {
    const dispatch = await planned({ tab, action: { kind: "dialog", action: "dismiss" } });
    const running = perform({ live: fakeLive(), tab, dispatch });
    await vi.advanceTimersByTimeAsync(10_450);
    const receipt = await running;
    if (!receipt.ok) throw new Error(receipt.error.message);
    expect(receipt.value.status).toBe("unknown");
    expect(tab.dialog).toBeUndefined();
    gate.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(calls).toBe(1);
    expect(tab.dialog).toBeUndefined();
  } finally {
    gate.resolve();
    vi.useRealTimers();
  }
});

it("ignores the dialog that was already open and reports the new one", async () => {
  vi.useFakeTimers();
  const old = fakeDialog({ message: "Old", dismiss: async () => undefined });
  const fresh = fakeDialog({ message: "Fresh", dismiss: async () => undefined });
  const tab = fakeTab({ dialog: old });
  const dispatch = { priorDialog: old, run: async () => { await new Promise<void>(resolve => { setTimeout(resolve, 500); }); tab.dialog = fresh; return new Promise(() => undefined); } };
  const running = perform({ live: fakeLive(), tab, dispatch });
  let settled = false;
  void running.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(450);
  expect(settled).toBe(false);
  await vi.advanceTimersByTimeAsync(550);
  const receipt = await running;
  if (!receipt.ok) throw new Error(receipt.error.message);
  expect(receipt.value.observed.dialog?.message).toBe("Fresh");
});

it("a non-dialog action reports a dialog that opened after planning", async () => {
  vi.useFakeTimers();
  const fresh = fakeDialog({ message: "Fresh", dismiss: async () => undefined });
  const tab = fakeTab();
  const dispatch = { run: async () => { await new Promise<void>(resolve => { setTimeout(resolve, 100); }); tab.dialog = fresh; return new Promise(() => undefined); } };
  const running = perform({ live: fakeLive(), tab, dispatch });
  await vi.advanceTimersByTimeAsync(150);
  const receipt = await running;
  if (!receipt.ok) throw new Error(receipt.error.message);
  expect(receipt.value.observed.dialog?.message).toBe("Fresh");
});

it("refuses a non-dialog action while a dialog is open", async () => {
  const tab = fakeTab({ dialog: fakeDialog({ message: "Continue?", dismiss: async () => undefined }) });
  const outcome = await plan({ tab, action: { kind: "press", key: "Tab" } });
  expect(outcome.ok).toBe(false);
  expect(outcome.ok ? "" : outcome.error.message).toMatch(/^browser\.dialog_open/);
});

it("a failed download click does not wait out the download timeout", async () => {
  vi.useFakeTimers();
  const live = fakeLive();
  let settled = false;
  const running = perform({ live, tab: fakeTab(), dispatch: { download: true, run: async () => { throw new Error("click failed"); } } });
  void running.then(() => { settled = true; });
  await vi.advanceTimersByTimeAsync(2_000);
  expect(settled).toBe(true);
  const receipt = await running;
  expect(receipt.ok && receipt.value.status).toBe("unknown");
});

function refTab(required: { holdsFocus: boolean; press: Mock }): TabState {
  const locator = { count: async () => 1, focus: async () => undefined, evaluate: async () => required.holdsFocus, press: required.press };
  const tab = fakeTab();
  tab.page = { ...tab.page, locator: () => locator } as unknown as Page;
  tab.refs.set("e1", { role: "button", name: "Fixture" });
  return tab;
}

it.each(["Enter", "Space", "Shift+Space", "NumpadEnter", "Control+Enter"])("presses %s only when the referenced control takes focus", async key => {
  const press = vi.fn();
  const action = { kind: "press" as const, ref: "1.e1", key };
  expect((await plan({ tab: refTab({ holdsFocus: false, press }), action })).ok).toBe(false);
  await (await planned({ tab: refTab({ holdsFocus: true, press }), action })).run();
  expect(press.mock.calls.map(([sent]) => sent)).toEqual([key]);
});

it("presses other keys without a focus check", async () => {
  const press = vi.fn();
  await (await planned({ tab: refTab({ holdsFocus: false, press }), action: { kind: "press", ref: "1.e1", key: "Escape" } })).run();
  expect(press.mock.calls.map(([sent]) => sent)).toEqual(["Escape"]);
});
