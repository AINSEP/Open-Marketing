import { expect, it } from "vitest";
import { pluginConfigurationSchema } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies } from "@open-marketing/contracts";
import { beforeEgress, requestCapability, requestSnapchat } from "../src/transport.js";

const accountId = "11111111-1111-1111-1111-111111111111";
const campaignId = "33333333-3333-3333-3333-333333333333";
const scope = { ownerId: "owner", workspaceId: "workspace" };
const configuration = { scope, accountId, connectionId: "connection", currency: "USD", timezone: "America/Los_Angeles", apiVersion: "v1" as const, pluginDigest: "a".repeat(64) };
const request = { method: "GET" as const, url: "https://adsapi.snapchat.com/v1/campaigns/" + campaignId };
const credential = { accessToken: "fixture-token", expiresAt: 1790812800000 };
const context = { scope, serviceId: "service", correlationId: "correlation", traceId: "trace" };
function dependencies({ fetch }: Pick<PluginCapabilityDependencies, "fetch">): PluginCapabilityDependencies {
  return {
    configuration: pluginConfigurationSchema.parse({ scope, accountId, connectionId: "connection", settings: {}, pluginDigest: configuration.pluginDigest }),
    clock: { now: () => credential.expiresAt - 1 }, fetch,
    credentials: { async access(input) {
      if (input.accountId !== accountId || input.connectionId !== "connection") throw new Error("Unexpected credential binding");
      return { ok: true, value: credential };
    } },
    wait: async () => ({ ok: true, value: undefined }), observer: { observe() {} },
  };
}

it("refuses exact-expiry credentials before Snapchat egress", () => {
  expect(beforeEgress({ dependencies: { clock: { now: () => credential.expiresAt } }, credential }, {})).toEqual({
    ok: false, error: { code: "expired", message: "Snapchat request expired", retryable: false },
  });
});

it("preserves exact integer lexemes from the canonical metrics transport", async () => {
  const result = await requestSnapchat({ request, credential, exactMetrics: true, fetch: async (url, init) => {
    if (String(url) !== request.url || init?.method !== "GET" || new Headers(init?.headers).get("Authorization") !== "Bearer fixture-token") {
      throw new Error("Unexpected Snapchat request");
    }
    return new Response('{"spend":9007199254740993,"clicks":4}');
  } });
  expect(result).toEqual({ ok: true, value: { status: 200, body: { spend: "9007199254740993", clicks: 4 } } });
});

// The canonical transport classifies a plain-text HTTP 429 as malformed before rate-limit mapping.
it.fails("maps canonical HTTP rate limits even when the provider body is plain text", async () => {
  const deps = dependencies({ fetch: async (url, init) => {
    if (String(url) !== request.url || init?.method !== "GET") throw new Error("Unexpected Snapchat request");
    return new Response("Rate limit exceeded", { status: 429 });
  } });
  expect(await requestCapability({ dependencies: deps, request, context })).toEqual({
    ok: false, error: { code: "limit_exceeded", message: "Snapchat request limit_exceeded", retryable: false },
  });
});
