import { expect, it } from "vitest";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import { createCapabilities } from "../src/capabilities.js";
import { binding, campaignResponse, clock, context, now } from "./fixtures.js";

const connection = { connectionId: "connection", accountId: "123" };
const statusQuery = { context, connection, input: { vendorCampaignIds: ["456"] } };
function statusCapability({ operation_status, secondary_status }: { operation_status: string; secondary_status?: string }) {
  return createCapabilities({
    configuration: pluginConfigurationSchema.parse({ ...binding, settings: {} }), clock,
    observer: { observe() {} }, wait: async () => ({ ok: true, value: undefined }),
    credentials: { async access(request) {
      if (request.accountId !== "123" || request.connectionId !== "connection") throw new Error("Unexpected credential binding");
      return { ok: true, value: { accessToken: "synthetic-token" } };
    } },
    fetch: async (input, init) => {
      const url = new URL(String(input));
      const filter = JSON.stringify({ campaign_ids: ["456"], primary_status: "STATUS_ALL" });
      if (url.origin !== "https://business-api.tiktok.com" || url.pathname !== "/open_api/v1.3/campaign/get/" || init?.method !== "GET" ||
          url.searchParams.get("filtering") !== filter || url.searchParams.get("advertiser_id") !== "123") throw new Error("Unexpected status query");
      const row = { ...campaignResponse.data.list[0], operation_status, secondary_status };
      return Response.json({ ...campaignResponse, data: { ...campaignResponse.data, list: [row] } });
    },
  })["campaign.status.v1"];
}

it("keeps configured DISABLE and active secondary evidence unknown", async () => {
  const status = statusCapability({ operation_status: "DISABLE", secondary_status: "CAMPAIGN_STATUS_ENABLE" });
  expect(await status(statusQuery)).toEqual({ ok: true, value: {
    observedAt: now, complete: false, campaigns: [{ vendorCampaignId: "456", status: "unknown", disapprovalDescriptions: [] }],
  } });
});

// A secondary status matching an inherited object key makes the campaign status read return unavailable.
it.fails("treats any unrecognized secondary status as unknown", async () => {
  const status = statusCapability({ operation_status: "ENABLE", secondary_status: "constructor" });
  expect(await status(statusQuery)).toEqual({ ok: true, value: {
    observedAt: now, complete: false, campaigns: [{ vendorCampaignId: "456", status: "unknown", disapprovalDescriptions: [] }],
  } });
});
