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

it("reads the OM browser account again before the click and refuses after a switch", async () => {
  const { service, driver, openTab, ref, postingAccounts } = setup();
  await postingAccounts.saveFirst({ ...site, account: alice });
  const tabId = await openTab();
  const accountRef = await ref({ tabId, name: "@Alice" });
  const button = await ref({ tabId, name: "Post" });
  const request: BrowserCommit = { tabId, kind: "post", action: { kind: "click", button: "left", ref: button },
    label: "Post", summary: "Post the update", posting: { accountRef, destination: "Feed", content: "Exact text", media: ["photo.png"] } };
  const { posting } = value(await service.checkCommit({ context: agentContext, request }));
  expect(posting).toMatchObject({ expected: alice, observed: { handle: "@Alice" } });
  const look = driver.look.bind(driver);
  vi.spyOn(driver, "look").mockImplementation(async (query, options) => {
    const result = await look(query, options);
    if (query.op !== "element" || query.ref !== accountRef || !result.ok || result.value.op !== "element") return result;
    return { ok: true, value: { op: "element", element: { ...result.value.element, name: "@Bob" } } };
  });
  const click = vi.spyOn(driver, "act");
  expect(await service.commit({ context, operationId: "click", request, posting })).toMatchObject({ ok: false, error: { message: expect.stringContaining("Switch to Alice") } });
  expect(click).not.toHaveBeenCalled();
});
