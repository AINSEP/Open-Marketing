import { expect, it } from "vitest";
import { decodeList, encodeCommand } from "../src/commands.js";

const accountId = "11111111-1111-1111-1111-111111111111";
const campaignId = "33333333-3333-3333-3333-333333333333";
const scope = { ownerId: "owner", workspaceId: "workspace" };
const configuration = { scope, accountId, connectionId: "connection", currency: "USD", timezone: "America/Los_Angeles", apiVersion: "v1" as const, pluginDigest: "a".repeat(64) };
const command = { kind: "list_campaigns" as const, pageSize: 75, cursor: "AA+/_=" };
const validCampaign = { id: campaignId, ad_account_id: accountId, name: "Fixture campaign", status: "PAUSED" };

it("encodes an account-scoped campaign list with an opaque cursor", () => {
  expect(encodeCommand({ command, configuration })).toEqual({
    url: "https://adsapi.snapchat.com/v1/adaccounts/" + accountId + "/campaigns?limit=75&cursor=AA%2B%2F_%3D", method: "GET",
  });
});

it("requests swipe metrics for a campaign TOTAL report", () => {
  const window = { start: "2026-10-01T00:00:00-07:00", end: "2026-10-02T00:00:00-07:00" };
  const result = encodeCommand({ command: { kind: "report", campaignId, window }, configuration });
  const url = new URL(result.url);
  expect({ path: url.pathname, query: Object.fromEntries(url.searchParams) }).toEqual({
    path: "/v1/campaigns/" + campaignId + "/stats",
    query: { granularity: "TOTAL", fields: "spend,impressions,swipes", start_time: window.start, end_time: window.end },
  });
});

it("rejects an ambiguous provider continuation with two cursor values", () => {
  const request = encodeCommand({ command, configuration });
  const next = new URL(request.url);
  next.searchParams.append("cursor", "second");
  const body = { request_status: "SUCCESS", campaigns: [{ sub_request_status: "SUCCESS", campaign: validCampaign }], paging: { next_link: next.href } };
  expect(decodeList({ body, command, configuration, request })).toEqual({
    ok: false, error: { code: "protocol_mismatch", message: "Snapchat request protocol_mismatch", retryable: false },
  });
});

it("rejects a campaign readback carrying a different requested campaign ID", () => {
  const request = { method: "GET" as const, url: "https://adsapi.snapchat.com/v1/campaigns/" + campaignId };
  const body = { request_status: "SUCCESS", campaigns: [{ sub_request_status: "SUCCESS", campaign: validCampaign }] };
  expect(decodeList({ body, command, configuration, request, ownershipId: accountId })).toEqual({
    ok: false, error: { code: "forbidden", message: "Snapchat request forbidden", retryable: false },
  });
});
