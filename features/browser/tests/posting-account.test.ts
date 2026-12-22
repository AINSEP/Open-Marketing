import { expect, it, vi } from "vitest";
import type { BrowserCommit } from "@open-marketing/contracts";
import { agentContext, context, message, setup, value } from "./fixtures.js";
import { memoryPostingAccounts, postingAccountSuite } from "./posting-account-suite.js";

postingAccountSuite({ name: "memory posting accounts", create: memoryPostingAccounts });

const site = { context, origin: "https://social.example" };
const alice = { handle: "alice", label: "Alice" };

it("matches a saved handle regardless of case and @, and treats other sites as first use", async () => {
  const { service, postingAccounts } = setup();
  await postingAccounts.saveFirst({ ...site, account: alice });
  const check = service.postingAccounts.check;
  const observed = { handle: " @ALICE ", label: "Alice from the page" };
  expect(await check({ ...site, observed })).toMatchObject({ ok: true, value: { expected: alice } });
  expect(await check({ ...site, origin: "https://other.example", observed })).toMatchObject({ ok: true, value: { expected: null } });
  for (const account of [null, { handle: "@", label: "Unknown" }, { handle: "bob", label: "Bob" }]) {
    expect(await check({ ...site, observed: account })).toMatchObject({ ok: false, error: { message: "Switch to Alice (alice) in Chrome, then tell me." } });
  }
});

it.each(["signed-in account", "saved account"])("refuses the click if the %s changes after review", async changed => {
  const { service, driver, openTab, ref, postingAccounts } = setup();
  await postingAccounts.saveFirst({ ...site, account: alice });
  const tabId = await openTab();
  const accountRef = await ref({ tabId, name: "@Alice" });
  const button = await ref({ tabId, name: "Post" });
  const request: BrowserCommit = { tabId, kind: "post", action: { kind: "click", button: "left", ref: button },
    label: "Post", summary: "Post the update", posting: { accountRef, destination: "Feed", content: "Exact text", media: ["photo.png"] } };
  const { posting } = value(await service.checkCommit({ context: agentContext, request }));
  expect(posting).toMatchObject({ expected: alice, observed: { handle: "@Alice" } });
  if (changed === "saved account") {
    vi.spyOn(postingAccounts, "get").mockResolvedValueOnce({ ok: true, value: alice })
      .mockResolvedValue({ ok: true, value: { handle: "bob", label: "Bob" } });
  }
  const look = driver.look.bind(driver);
  vi.spyOn(driver, "look").mockImplementation(async (query, options) => {
    const result = await look(query, options);
    if (changed !== "signed-in account" || query.op !== "element" || query.ref !== accountRef || !result.ok || result.value.op !== "element") return result;
    return { ok: true, value: { op: "element", element: { ...result.value.element, name: "@Bob" } } };
  });
  const click = vi.spyOn(driver, "act");
  const onSending = vi.fn();
  expect(await service.commit({ context, operationId: "click", request, posting, onSending })).toMatchObject({ ok: false, error: { message: expect.stringContaining(changed === "saved account" ? "Switch to Bob" : "Switch to Alice") } });
  expect(click).not.toHaveBeenCalled();
  expect(onSending).not.toHaveBeenCalled();
});

/** A tab with a draft ready to post, and refs from one snapshot. */
async function draftPost() {
  const f = setup();
  const tabId = await f.openTab();
  const accountRef = await f.ref({ tabId, name: "@Alice" });
  const request: BrowserCommit = { tabId, kind: "publish", action: { kind: "click", button: "left", ref: await f.ref({ tabId, name: "Post" }) },
    label: "Post", summary: "Publish the update", posting: { accountRef, destination: "Feed", content: "Exact text", media: [] } };
  return { ...f, request };
}

it("reviews and sends a post with the refs the agent already has", async () => {
  const { service, driver, request } = await draftPost();
  const { posting } = value(await service.checkCommit({ context: agentContext, request }));
  expect(posting).toMatchObject({ expected: null, observed: { handle: "@Alice" } });
  const onSending = vi.fn(() => expect(driver.calls).not.toContain("act:click"));
  expect(value(await service.commit({ context, operationId: "click", request, posting, onSending })).status).not.toBe("unknown");
  expect(driver.calls).toContain("act:click");
  expect(onSending).toHaveBeenCalledOnce();
});

it("names the real reason when the account cannot be read", async () => {
  const stale = await draftPost();
  const posting = { ...stale.request.posting!, accountRef: "0.account" };
  expect(message(await stale.service.checkCommit({ context: agentContext, request: { ...stale.request, posting } }))).toMatch(/^browser\.stale_ref/);
  const moved = await draftPost();
  const tabs = moved.driver.tabs.bind(moved.driver);
  vi.spyOn(moved.driver, "tabs").mockImplementation(async (query, options) => {
    const listed = value(await tabs(query, options));
    return { ok: true, value: { tabs: listed.tabs.map(tab => ({ ...tab, url: "https://other.example/" })) } };
  });
  expect(message(await moved.service.checkCommit({ context: agentContext, request: moved.request }))).toMatch(/^browser\.stale_ref: the tab moved to another site/);
});
