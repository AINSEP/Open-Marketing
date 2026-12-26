import { expect, it } from "vitest";
import type { Locator, Page } from "playwright-core";
import type { TabState } from "../src/connection.js";
import { find, holds, readElement, snapshot } from "../src/snapshot.js";

/** One account button. Like Playwright, a renamed element gets a new native ref. */
function accountTab(): { tab: TabState; rename: (input: { name: string }) => void } {
  let shown = { name: "@Alice", native: "e1" };
  const facts = { tag: "button", submitsForm: false, disabled: false, frameOrigin: "http://localhost" };
  const locator: Page["locator"] = selector => ({ count: async () => selector === "aria-ref=" + shown.native ? 1 : 0, evaluate: async () => facts }) as unknown as Locator;
  const page = { url: () => "http://localhost/", title: async () => "Compose", frames: () => [{ url: () => "http://localhost/" }],
    ariaSnapshot: async () => `- button "${shown.name}" [ref=${shown.native}]`, locator,
  } as unknown as Page;
  const tab: TabState = { tabId: "t1", page, generation: 1, refs: new Map(), controller: "agent", released: false };
  return { tab, rename({ name }) { shown = { name, native: "e2" }; } };
}

async function accountRef({ tab }: { tab: TabState }): Promise<string> {
  const found = await find({ tab, query: "@Alice" });
  if (!found.ok || !found.value[0]) throw new Error("missing account");
  return found.value[0].ref;
}

it("a live read keeps the ref of an unchanged element", async () => {
  const { tab } = accountTab();
  const ref = await accountRef({ tab });
  expect(await readElement({ tab, ref, live: true })).toMatchObject({ ok: true, value: { ref, name: "@Alice" } });
  expect(await readElement({ tab, ref })).toMatchObject({ ok: true, value: { ref } });
});

it("a live read never returns the account name remembered from the last snapshot", async () => {
  const { tab, rename } = accountTab();
  const ref = await accountRef({ tab });
  rename({ name: "@Bob" });
  expect(await readElement({ tab, ref, live: true })).toMatchObject({ ok: false, error: { message: "browser.stale_ref" } });
});

it("find reads only matching element facts, even when the page has unrelated fields", async () => {
  const { tab } = accountTab();
  const checked: string[] = [];
  const locator = tab.page.locator;
  tab.page.ariaSnapshot = async () => '- textbox "Other" [ref=e2]\n- button "@Alice" [ref=e1]';
  tab.page.locator = (selector, options) => {
    checked.push(selector);
    return locator(selector, options);
  };
  expect(await find({ tab, query: "@Alice" })).toMatchObject({ ok: true, value: [{ name: "@Alice" }] });
  expect(checked).toEqual(["aria-ref=e1"]);
});

it("requires a readable page to verify that text is absent", async () => {
  const { tab } = accountTab();
  const condition = { kind: "text_absent" as const, text: "Fixture status" };
  tab.page.locator = () => ({ async innerText() { throw new Error("Fixture navigation"); } }) as unknown as Locator;
  expect(await holds({ tab, condition })).toMatchObject({ ok: false, error: { code: "conflict", retryable: true } });
  tab.page.locator = () => ({ async innerText() { return ""; } }) as unknown as Locator;
  expect(await holds({ tab, condition })).toEqual({ ok: true, value: true });
});

it("keeps the outline without claiming empty text when the document read fails", async () => {
  const { tab } = accountTab();
  tab.page.ariaSnapshot = async () => "- heading \"Fixture\"";
  tab.page.locator = () => ({ async evaluate() { throw new Error("Fixture navigation"); } }) as unknown as Locator;
  const result = await snapshot({ tab, snapshotId: "s1", includeText: true });
  expect(result).toMatchObject({ ok: true, value: { outline: expect.stringContaining("Fixture") } });
  if (result.ok) expect(result.value).not.toHaveProperty("text");
});
