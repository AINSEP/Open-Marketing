import { expect, it } from "vitest";
import { decodeLinkedInReport, encodeLinkedInReport, reportCommandSchema } from "../src/reporting.js";
import { analyticsPage, now, reportCommand } from "./fixtures.js";

const report = { command: reportCommand, accountId: "123", currency: "JPY", apiVersion: "202610" as const, retrievedAt: now };
const invalid = { ok: false, error: { code: "protocol_mismatch", message: "LinkedIn analytics response invalid", retryable: false } };

it("converts seeded exclusive end dates into inclusive UTC dates", () => {
  let seed = 125;
  for (let sample = 0; sample < 40; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const start = Date.UTC(2026, 0, 1 + seed % 500);
    const duration = seed % 365 + 1;
    const end = start + duration * 86400000;
    const command = reportCommandSchema.parse({ ...reportCommand, window: { start, end } });
    const encoded = encodeLinkedInReport({ command, accountId: "123" });
    const inclusive = new Date(start + (duration - 1) * 86400000);
    const expected = "(year:" + inclusive.getUTCFullYear() + ",month:" + (inclusive.getUTCMonth() + 1) + ",day:" + inclusive.getUTCDate() + ")";
    const range = new URL(encoded.url).searchParams.get("dateRange");
    expect(range?.split(",end:")[1]).toBe(expected + ")");
  }
});

it("encodes only the requested campaign URNs under the bound account", () => {
  const command = reportCommandSchema.parse({ ...reportCommand, pivot: "CAMPAIGN", campaignIds: ["37", "9007199254740993"] });
  const wire = encodeLinkedInReport({ command, accountId: "887" });
  const params = new URL(wire.url).searchParams;
  expect({ campaigns: params.get("campaigns"), accounts: params.get("accounts"), method: wire.method, restliMethod: wire.restliMethod }).toEqual({
    campaigns: "List(urn:li:sponsoredCampaign:37,urn:li:sponsoredCampaign:9007199254740993)",
    accounts: "List(urn:li:sponsoredAccount:887)", method: "GET", restliMethod: "FINDER",
  });
});

it("rejects a negative or non-integer retrieval instant", () => {
  for (const retrievedAt of [-1, now + 0.5]) {
    expect(decodeLinkedInReport({ ...report, retrievedAt, input: analyticsPage })).toEqual(invalid);
  }
});

it("rejects a month-rounded provider row outside the requested window", () => {
  const item = analyticsPage.elements[0];
  const end = { ...item.dateRange.end, day: item.dateRange.end.day + 1 };
  const input = { elements: [{ ...item, dateRange: { ...item.dateRange, end } }] };
  expect(decodeLinkedInReport({ ...report, input })).toEqual(invalid);
});

it("keeps exact spend and the bound report currency", () => {
  const result = decodeLinkedInReport({ ...report, input: analyticsPage });
  expect(result).toEqual({ ok: true, value: {
    source: "linkedin_ad_analytics", apiVersion: "202610", accountId: "123", currency: "JPY",
    retrievedAt: now, window: reportCommand.window, availability: "reported",
    rows: [{ entityUrn: "urn:li:sponsoredAccount:123", window: reportCommand.window, spend: "123456789.123456789", impressions: 123, clicks: 4 }],
  } });
});

it("labels an empty response as unconfirmed access", () => {
  const result = decodeLinkedInReport({ ...report, input: { elements: [] } });
  expect(result.ok && { availability: result.value.availability, rows: result.value.rows }).toEqual({
    availability: "no_data_access_unconfirmed", rows: [],
  });
});
