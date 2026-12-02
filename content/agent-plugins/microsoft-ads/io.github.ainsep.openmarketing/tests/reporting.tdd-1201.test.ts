import { expect, it } from "vitest";
import { runCampaignStatus, runReport } from "../src/reporting.js";
import { now, reportCommand, reportFixture, statusFixture } from "./fixtures.js";

const prefix = "https://reporting.api.bingads.microsoft.com/Reporting/v13/GenerateReport/";

it("returns no_data when a successful report has no file URL", async () => {
  const f = reportFixture();
  const result = await runReport({
    dependencies: f.dependencies, command: reportCommand, download: f.dependencies.download,
    rpc: async ({ request }) => {
      if (request.method !== "POST") throw new Error("Expected Microsoft RPC POST");
      const body = JSON.parse(request.body);
      if (request.url === prefix + "Submit" && body.ReportRequest.Scope.AccountIds[0] === 123) {
        return { ok: true, value: { ReportRequestId: "report-id" } };
      }
      if (request.url === prefix + "Poll" && body.ReportRequestId === "report-id") {
        return { ok: true, value: { ReportRequestStatus: { Status: "Success", ReportDownloadUrl: null } } };
      }
      throw new Error("Unexpected report request");
    },
  });
  expect(result).toEqual({ ok: true, value: {
    source: "microsoft_campaign_performance", apiVersion: "13", timezone: "UTC", retrievedAt: now,
    accountId: "123", currency: "USD", window: reportCommand.window, availability: "no_data", rows: [],
  } });
  expect(f.downloads).toEqual([]);
});

it("keeps non-Search campaigns unknown without inspecting child ads", async () => {
  const f = statusFixture();
  const result = await runCampaignStatus({ accountId: "123", campaignIds: ["456"], clock: f.dependencies.clock,
    rpc: async ({ request }) => {
      if (request.url !== "https://campaign.api.bingads.microsoft.com/CampaignManagement/v13/Campaigns/QueryByIds" ||
          request.body !== '{"AccountId":"123","CampaignIds":["456"]}') throw new Error("Unexpected status RPC");
      return { ok: true, value: { Campaigns: [{ Id: "456", CampaignType: "Shopping", Status: "Active" }], PartialErrors: [null] } };
    },
  });
  expect(result).toEqual({ ok: true, value: {
    observedAt: now, complete: false, campaigns: [{ vendorCampaignId: "456", status: "unknown", disapprovalDescriptions: [] }],
  } });
});
