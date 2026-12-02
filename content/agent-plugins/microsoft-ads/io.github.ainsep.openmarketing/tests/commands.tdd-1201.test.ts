import { expect, it } from "vitest";
import { decodeList, statusRequest, vendorIdSchema } from "../src/commands.js";
import { campaignPage, fixture } from "./fixtures.js";

const account = { Id: 123, ParentCustomerId: 234, Name: "Fixture", CurrencyCode: "USD", AccountLifeCycleStatus: "Active" };
const projectedAccount = { ...account, Id: "123", ParentCustomerId: "234" };

it("pins the status request to the account and exact ordered campaign IDs", () => {
  expect(statusRequest({ accountId: "123", campaignIds: ["456", "437"] })).toEqual({
    url: "https://campaign.api.bingads.microsoft.com/CampaignManagement/v13/Campaigns/QueryByIds",
    method: "POST", body: JSON.stringify({ AccountId: "123", CampaignIds: ["456", "437"] }),
  });
});

it("returns the page-10000 index and stops after that page", () => {
  const configuration = fixture().dependencies.configuration;
  for (const [pageIndex, nextPageIndex] of [[9999, 10000], [10000, null]] as const) {
    const command = { kind: "list_accounts" as const, pageSize: 1, pageIndex };
    const input = { Accounts: [{ ...account, secret: "private" }] };
    expect(decodeList({ input, command, configuration })).toEqual({
      ok: true, value: { items: [projectedAccount], nextPageIndex, pageLimitReached: nextPageIndex === null },
    });
  }
});

it("projects campaign rows against the selected account and discards private fields", () => {
  const configuration = fixture().dependencies.configuration;
  expect(decodeList({ input: campaignPage, command: { kind: "list_campaigns" }, configuration })).toEqual({
    ok: true, value: { accountId: "123", campaignType: "Search", items: [{ Id: "456", Name: "Fixture", Status: "Paused" }] },
  });
});

it("rejects duplicate accounts even when ID wire types differ", () => {
  const configuration = fixture().dependencies.configuration;
  const input = { Accounts: [account, { ...account, Id: "123", Name: "Duplicate" }] };
  expect(decodeList({ input, command: { kind: "list_accounts", pageSize: 2 }, configuration })).toEqual({
    ok: false, error: { code: "protocol_mismatch", message: "Microsoft Ads request protocol_mismatch", retryable: false },
  });
});

it("accepts exact vendor IDs and rejects generated IDs just beyond the safe boundary", () => {
  let seed = 358;
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  for (let sample = 0; sample < 32; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const offset = BigInt(seed % 1000 + 1);
    expect(vendorIdSchema.parse(String(max - offset))).toBe(String(max - offset));
    expect(vendorIdSchema.safeParse(String(max + offset)).success).toBe(false);
  }
});
