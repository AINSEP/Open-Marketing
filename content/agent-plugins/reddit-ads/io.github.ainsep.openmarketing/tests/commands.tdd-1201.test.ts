import { expect, it } from "vitest";
import { commandSchema, encodeCommand, nextPage } from "../src/commands.js";
import { businessId, reportCommand } from "./fixtures.js";

const businessUrl = "https://ads-api.reddit.com/api/v3/me/businesses?page.size=7";
const request = { url: businessUrl, method: "GET" as const };
const invalidPage = { ok: false, error: { code: "protocol_mismatch", message: "Reddit continuation invalid", retryable: false } };

it("encodes an opaque token as a single business query parameter", () => {
  const command = commandSchema.parse({ kind: "list_businesses", pageSize: 7, pageToken: "a+b&x=2" });
  expect(encodeCommand({ command, accountId: null })).toEqual({
    ok: true, value: { method: "GET", url: businessUrl + "&page.token=a%2Bb%26x%3D2" },
  });
});

it("encodes a report POST under the bound account", () => {
  const command = commandSchema.parse(reportCommand);
  const result = encodeCommand({ command, accountId: "a2_other" });
  expect(result.ok && { url: result.value.url, method: result.value.method }).toEqual({
    url: "https://ads-api.reddit.com/api/v3/ad_accounts/a2_other/reports?page.size=100",
    method: "POST",
  });
});

it("refuses parked account and campaign listings", () => {
  const expected = { ok: false, error: {
    code: "not_implemented", message: "NEEDS: official Reddit v3 list request/response schema evidence", retryable: false,
  } };
  const account = commandSchema.parse({ kind: "list_accounts", businessId });
  const campaigns = commandSchema.parse({ kind: "list_campaigns" });
  expect(encodeCommand({ command: account, accountId: null })).toEqual(expected);
  expect(encodeCommand({ command: campaigns, accountId: "a2_fixture" })).toEqual(expected);
});

it("round-trips seeded continuation tokens in same-resource links", () => {
  let seed = 378;
  for (let sample = 0; sample < 32; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const pageToken = "cursor+" + seed + "&=";
    const next = new URL(businessUrl);
    next.searchParams.set("page.token", pageToken);
    expect(nextPage({ next: next.href, request, pageToken: "prior" })).toEqual({ ok: true, value: pageToken });
  }
});

it("rejects a continuation that changes the page size", () => {
  expect(nextPage({ next: businessUrl.replace("=7", "=8") + "&page.token=next", request })).toEqual(invalidPage);
});

it("rejects a continuation with a duplicate query key", () => {
  expect(nextPage({ next: businessUrl + "&page.token=first&page.token=other", request })).toEqual(invalidPage);
});

it("treats a missing continuation as end of paging", () => {
  expect(nextPage({ request, pageToken: "last" })).toEqual({ ok: true, value: null });
});
