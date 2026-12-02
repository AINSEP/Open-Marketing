import { expect, it } from "vitest";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies } from "@open-marketing/contracts";
import { canonicalRpc } from "../src/capabilities.js";
import { statusRequest } from "../src/commands.js";
import { campaignPage, context, fixture, now } from "./fixtures.js";

const configuration = { ...pluginConfigurationSchema.parse({
  scope: context.scope, connectionId: "connection", accountId: "123", pluginDigest: "a".repeat(64), settings: {},
}), accountId: "123" };
const request = statusRequest({ accountId: "123", campaignIds: ["456"] });
function dependencies({ fetch, expiresAt = now + 60000 }: { fetch: typeof globalThis.fetch; expiresAt?: number }): PluginCapabilityDependencies {
  const f = fixture();
  return {
    configuration, clock: f.dependencies.clock, observer: f.dependencies.observer, fetch,
    wait: async () => ({ ok: true, value: undefined }),
    credentials: { async access(input) {
      if (input.connectionId !== "connection" || input.accountId !== "123") throw new Error("Unexpected credential binding");
      return { ok: true, value: { accessToken: "fixture-access", secrets: { developerToken: "fixture-developer" }, expiresAt, customerId: "987" } };
    } },
  };
}

it("uses the credential's agency customer override for a scoped RPC", async () => {
  const deps = dependencies({ fetch: async (url, init) => {
    const headers = new Headers(init?.headers);
    if (String(url) !== request.url || init?.method !== "POST" || init.body !== request.body ||
        headers.get("CustomerId") !== "987" || headers.get("CustomerAccountId") !== "123" ||
        headers.get("Authorization") !== "Bearer fixture-access" || headers.get("DeveloperToken") !== "fixture-developer") {
      return Response.json({ error: "Unexpected RPC" }, { status: 409 });
    }
    return Response.json(campaignPage);
  } });
  expect(await canonicalRpc({ dependencies: deps, configuration, customerId: "234", request, signal: new AbortController().signal })).toEqual({
    ok: true, value: campaignPage,
  });
});

it("rejects a canonical token at its exact expiry before egress", async () => {
  const deps = dependencies({ expiresAt: now, fetch: async () => { throw new Error("Expired credentials must not reach Microsoft"); } });
  expect(await canonicalRpc({ dependencies: deps, configuration, request, signal: new AbortController().signal })).toEqual({
    ok: false, error: { code: "expired", message: "Microsoft Ads request expired", retryable: false },
  });
});
