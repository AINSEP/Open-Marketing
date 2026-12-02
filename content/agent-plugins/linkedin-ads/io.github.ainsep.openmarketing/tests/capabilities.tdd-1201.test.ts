import { expect, it } from "vitest";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import { createCapabilities, metricMapping } from "../src/capabilities.js";
import { configuration, context, fixture, now } from "./fixtures.js";

const connection = { accountId: "123", connectionId: "connection" };
const statusUrl = "https://api.linkedin.com/rest/adAccounts/123/adCampaigns?ids=List(45)";

it("requires an unambiguous RUNNABLE state for configured ACTIVE", async () => {
  const f = fixture();
  const statuses = [["RUNNABLE", "STOPPED"], ["RUNNABLE"]];
  const capabilities = createCapabilities({
    ...f.dependencies,
    configuration: pluginConfigurationSchema.parse({ ...connection, scope: context.scope, pluginDigest: configuration.pluginDigest, settings: {} }),
    wait: async () => ({ ok: true, value: undefined }),
    fetch: async (url, init) => {
      const servingStatuses = statuses.shift();
      if (String(url) !== statusUrl || init?.method !== "GET" || !servingStatuses) throw new Error("Unexpected LinkedIn campaign request");
      return Response.json({ results: { "45": { id: "45", account: "urn:li:sponsoredAccount:123", status: "ACTIVE", servingStatuses } } });
    },
  });
  const query = { context, connection, input: { vendorCampaignIds: ["45"] } };
  for (const status of ["unknown", "active"]) {
    expect(await capabilities["campaign.status.v1"](query)).toEqual({ ok: true, value: {
      observedAt: now, complete: status === "active", campaigns: [{ vendorCampaignId: "45", status, disapprovalDescriptions: [] }],
    } });
  }
});

it("maps canonical spend to LinkedIn local-currency cost", () => {
  expect([metricMapping.grains.account?.spend?.vendorField, metricMapping.grains.campaign?.spend?.vendorField]).toEqual([
    "costInLocalCurrency", "costInLocalCurrency",
  ]);
});
