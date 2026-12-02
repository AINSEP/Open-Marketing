import { expect, it } from "vitest";
import { commandSchema, configurationSchema, cursor } from "../src/ports.js";

const accountId = "11111111-1111-1111-1111-111111111111";
const scope = { ownerId: "owner", workspaceId: "workspace" };
const configuration = { scope, accountId, connectionId: "connection", currency: "USD", timezone: "America/Los_Angeles", apiVersion: "v1" as const, pluginDigest: "a".repeat(64) };

it("defaults the campaign list to 100 and refuses requests below 50", () => {
  expect(commandSchema.parse({ kind: "list_campaigns" })).toEqual({ kind: "list_campaigns", pageSize: 100 });
  expect(commandSchema.safeParse({ kind: "list_campaigns", pageSize: 49 }).success).toBe(false);
});

it("round-trips legal seeded cursors while rejecting inserted whitespace", () => {
  let seed = 761;
  for (let sample = 0; sample < 24; sample++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    const valid = "a+/" + String(seed) + "=";
    expect(cursor.parse(valid)).toBe(valid);
    expect(cursor.safeParse(valid + " ").success).toBe(false);
  }
});

it("keeps discovery bindings account-null and currency codes uppercase", () => {
  const discovery = { ...configuration, accountId: null };
  expect(configurationSchema.parse(discovery)).toEqual(discovery);
  expect(configurationSchema.safeParse({ ...discovery, currency: "usd" }).success).toBe(false);
});
