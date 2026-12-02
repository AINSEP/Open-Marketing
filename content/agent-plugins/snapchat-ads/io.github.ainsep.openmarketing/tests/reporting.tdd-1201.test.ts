import { expect, it } from "vitest";
import { decodeReport, reportWindowValid } from "../src/reporting.js";

const accountId = "11111111-1111-1111-1111-111111111111";
const campaignId = "33333333-3333-3333-3333-333333333333";
const scope = { ownerId: "owner", workspaceId: "workspace" };
const configuration = { scope, accountId, connectionId: "connection", currency: "USD", timezone: "America/Los_Angeles", apiVersion: "v1" as const, pluginDigest: "a".repeat(64) };
const window = { start: "2026-03-08T00:00:00-08:00", end: "2026-03-09T00:00:00-07:00" };
const command = { kind: "report" as const, campaignId, window };
const stat = { id: campaignId, type: "CAMPAIGN", granularity: "TOTAL", start_time: window.start, end_time: window.end,
  stats: { spend: "9007199254740993", impressions: 15, swipes: 0 } };
function body({ row }: { row: typeof stat }) {
  return { request_status: "SUCCESS", total_stats: [{ sub_request_status: "SUCCESS", total_stat: row }] };
}

it("accepts local midnight across DST and rejects a fractional offset", () => {
  expect(reportWindowValid({ command, timezone: configuration.timezone })).toBe(true);
  const shifted = { ...window, start: window.start.replace("00:00:00", "00:00:00.001") };
  expect(reportWindowValid({ command: { ...command, window: shifted }, timezone: configuration.timezone })).toBe(false);
});

it("accepts equivalent offsets without losing exact campaign micros", () => {
  const row = { ...stat, end_time: "2026-03-09T07:00:00Z" };
  const result = decodeReport({ body: body({ row }), command, configuration, retrievedAt: 1790812800000 });
  expect(result.ok && { reportWindow: result.value.requestedWindow, rows: result.value.rows }).toEqual({
    reportWindow: window, rows: [{ ...row, stats: { spend: "9007199254740993", impressions: "15", swipes: "0" } }],
  });
});

it("rejects an aggregate for a foreign campaign before exposing metrics", () => {
  const row = { ...stat, id: accountId };
  expect(decodeReport({ body: body({ row }), command, configuration, retrievedAt: 1790812800000 })).toEqual({
    ok: false, error: { code: "forbidden", message: "Snapchat request forbidden", retryable: false },
  });
});
