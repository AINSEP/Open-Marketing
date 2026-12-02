import { expect, it } from "vitest";
import { projectMetrics, projectStatus } from "../src/metrics-status.js";
import { dailyMetric, now } from "./fixtures.js";

const accountId = "a2_fixture";
const id = "1729";
const options = { connection: { connectionId: "connection", accountId }, grain: "account" as const,
  days: { start: "2026-10-20", end: "2026-10-21" }, currency: "USD", retrievedAt: now, complete: true };

it("uses effective vendor status when configured state disagrees", () => {
  const statuses = { ACTIVE: "active", PAUSED: "paused", CAMPAIGN_PAUSED: "paused", ARCHIVED: "ended",
    COMPLETED: "ended", DELETED: "ended", PENDING_APPROVAL: "pending", REJECTED: "disapproved" };
  for (const [effective_status, status] of Object.entries(statuses)) {
    expect(projectStatus({ id, accountId, input: { data: { id, account_id: accountId, configured_status: "ACTIVE", effective_status } } })).toEqual({
      ok: true, value: { vendorCampaignId: id, status, disapprovalDescriptions: [] },
    });
  }
});

it("maps absent and unrecognized effective states to unknown", () => {
  for (const effective_status of [undefined, null, "constructor", "AWAITING_BILLING"]) {
    expect(projectStatus({ id, accountId, input: { data: { id, account_id: accountId, configured_status: "ACTIVE", effective_status } } })).toEqual({
      ok: true, value: { vendorCampaignId: id, status: "unknown", disapprovalDescriptions: [] },
    });
  }
});

it("refuses a campaign ID owned by a different account", () => {
  expect(projectStatus({ id, accountId, input: { data: { id, account_id: "a2_someone_else", effective_status: "ACTIVE" } } })).toEqual({
    ok: false, error: { code: "forbidden", message: "Reddit capability forbidden", retryable: false },
  });
});

it("drops exclusive-end overfetch and retains exact in-range spend", () => {
  const input = { metrics: [dailyMetric, { ...dailyMetric, date: "2026-10-21T00:00:00Z", spend: "1" }] };
  const result = projectMetrics({ ...options, input });
  expect(result.ok && result.value.rows).toEqual([{
    day: "2026-10-20", entity: { grain: "account" }, metrics: { spend: "9007199254740993", impressions: "0", clicks: null },
  }]);
});

it("validates ownership on exclusive-end rows before discarding them", () => {
  const input = { metrics: [dailyMetric, { ...dailyMetric, date: "2026-10-21", account_id: "a2_foreign" }] };
  expect(projectMetrics({ ...options, input })).toEqual({
    ok: false, error: { code: "forbidden", message: "Reddit capability forbidden", retryable: false },
  });
});
