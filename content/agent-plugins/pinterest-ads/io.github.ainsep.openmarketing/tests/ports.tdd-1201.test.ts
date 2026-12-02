import { expect, it } from "vitest";
import { accounts, cursor, reportCommandSchema } from "../src/ports.js";
import { report } from "./fixtures.js";

it("accepts distinct campaign IDs and refuses duplicates at the 100-ID boundary", () => {
  let seed = 527;
  const campaignIds = Array.from({ length: 100 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return String(seed);
  });
  const input = { ...report, level: "CAMPAIGN", campaignIds };
  expect(reportCommandSchema.parse(input)).toEqual(input);
  expect(reportCommandSchema.safeParse({ ...input, campaignIds: [...campaignIds.slice(1), campaignIds[1]] }).success).toBe(false);
});

it("accepts the maximum bookmark length and refuses the next character", () => {
  const full = "a".repeat(2048);
  expect(accounts.parse({ kind: "list_accounts", pageToken: full })).toEqual({
    kind: "list_accounts", pageSize: 100, pageToken: full,
  });
  expect(cursor.safeParse(full + "b").success).toBe(false);
});
