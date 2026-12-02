import { expect, it } from "vitest";
import { commandSchema, encodeCommand } from "../src/commands.js";
import { configuration, now, report } from "./fixtures.js";

it("round-trips seeded bookmarks on account discovery without an account binding", () => {
  const discovery = { ...configuration, accountId: null, currency: null };
  let seed = 682;
  for (let sample = 0; sample < 24; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const pageToken = "next+/" + String(seed) + "=&other=2";
    const command = commandSchema.parse({ kind: "list_accounts", pageToken });
    const result = encodeCommand({ command, configuration: discovery, now });
    expect(result.ok && result.value).toEqual({
      method: "GET", url: "https://api.pinterest.com/v5/ad_accounts?page_size=100&bookmark=" + encodeURIComponent(pageToken),
    });
  }
});

it("refuses a campaign list without an installed account", () => {
  const command = commandSchema.parse({ kind: "list_campaigns", pageSize: 20 });
  expect(encodeCommand({ command, configuration: { ...configuration, accountId: null }, now })).toEqual({
    ok: false, error: { code: "forbidden", message: "Pinterest request forbidden", retryable: false },
  });
});

it("keeps a date-valid aggregate report parked", () => {
  const command = commandSchema.parse(report);
  expect(encodeCommand({ command, configuration, now })).toEqual({
    ok: false, error: { code: "unavailable", message: "Pinterest request unavailable", retryable: false },
  });
});

it("refuses report encoding if the account currency is unknown", () => {
  const command = commandSchema.parse({ ...report, startDate: "2026-10-22" });
  expect(encodeCommand({ command, configuration: { ...configuration, currency: null }, now })).toEqual({
    ok: false, error: { code: "unavailable", message: "Pinterest request unavailable", retryable: false },
  });
});
