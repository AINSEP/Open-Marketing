import { expect, it } from "vitest";
import { decodeReport, encodeDailyReport, encodeReport, reportCommandSchema } from "../src/reporting.js";
import { metric, now, reportCommand } from "./fixtures.js";

const command = reportCommandSchema.parse(reportCommand);
const report = { command, accountId: "a2_fixture", currency: "USD", retrievedAt: now };
const invalidReport = { ok: false, error: { code: "protocol_mismatch", message: "Reddit report response invalid", retryable: false } };

it("keeps aggregate bounds in UTC without millisecond suffixes", () => {
  expect(JSON.parse(encodeReport({ command }))).toEqual({ data: {
    breakdowns: ["AD_ACCOUNT_ID"], fields: ["SPEND", "IMPRESSIONS", "CLICKS"],
    starts_at: "2026-10-23T00:00:00Z", ends_at: "2026-10-24T00:00:00Z", time_zone_id: "UTC",
  } });
});

it("uses the campaign and date breakdowns for daily campaign reports", () => {
  const days = { start: "2026-10-23", end: "2026-10-24" };
  expect(JSON.parse(encodeDailyReport({ input: { grain: "campaign", days } }))).toEqual({ data: {
    breakdowns: ["CAMPAIGN_ID", "DATE"], fields: ["SPEND", "IMPRESSIONS", "CLICKS"],
    starts_at: "2026-10-23T00:00:00Z", ends_at: "2026-10-24T00:00:00Z", time_zone_id: "UTC",
  } });
});

it("enforces the inclusive 31-day ceiling for seeded UTC windows", () => {
  let seed = 911;
  for (let sample = 0; sample < 128; sample++) {
    seed = (Math.imul(seed, 1103515245) + 12345) >>> 0;
    const days = seed % 40 + 1;
    const start = now + (seed % 321) * 86400000;
    const window = { start, end: start + days * 86400000 };
    const outcome = reportCommandSchema.safeParse({ ...reportCommand, window });
    expect(outcome.success && outcome.data.window).toEqual(days <= 31 ? window : false);
  }
});

it("rejects a campaign report row without a campaign ID", () => {
  const campaignReport = { ...report, command: { ...command, pivot: "CAMPAIGN" as const } };
  expect(decodeReport({ ...campaignReport, input: { metrics: [metric] } })).toEqual(invalidReport);
});

it("rejects a mismatched provider currency", () => {
  expect(decodeReport({ ...report, input: { metrics: [{ ...metric, currency: "EUR" }] } })).toEqual(invalidReport);
});

it("preserves the maximum-safe spend string alongside null impressions", () => {
  const input = { metrics: [{ ...metric, spend: "9007199254740991", impressions: null, clicks: 0 }] };
  const result = decodeReport({ ...report, input });
  expect(result.ok && result.value.rows).toEqual([
    { entityId: "a2_fixture", spendMicros: "9007199254740991", impressions: null, clicks: 0 },
  ]);
});
