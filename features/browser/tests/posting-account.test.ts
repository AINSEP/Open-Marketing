import { expect, it, vi } from "vitest";
import type { BrowserCommit } from "@open-marketing/contracts";
import { agentContext, context, setup, value } from "./fixtures.js";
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
  expect(await service.commit({ context, operationId: "click", request, posting })).toMatchObject({ ok: false, error: { message: expect.stringContaining(changed === "saved account" ? "Switch to Bob" : "Switch to Alice") } });
  expect(click).not.toHaveBeenCalled();
});
