import { pluginConfigurationSchema } from "@open-marketing/contracts";
import type { PluginCapabilityDependencies } from "@open-marketing/contracts";
import { expect, it } from "vitest";
import { failure } from "../src/ports.js";
import type { AmazonDependencies } from "../src/ports.js";
import { createAmazonAdsAdapter, createCapabilities, requestDeployment } from "../src/transport.js";
import { completedReport, context, credential, fixture, invocation, now, profile, reportId, requestReport } from "./fixtures.js";

const discovery = {
  status: "succeeded", observedState: "unknown", data: { items: [{ ...profile, profileId: "123" }], nextToken: null },
};

it("returns a redacted non-retryable Amazon error", () => {
  expect(failure({ code: "unauthenticated" })).toEqual({ ok: false, error: {
    code: "unauthenticated", message: "Amazon Ads: unauthenticated; reconnect with current sealed credentials", retryable: false,
  } });
});

it("maps an Amazon 429 to limit exceeded before an explicit retry", async () => {
  const input = invocation();
  const f = fixture();
  let response = new Response("private vendor diagnostic", { status: 429 });
  const adapter = createAmazonAdsAdapter({ ...f.dependencies, fetch: async (url, init) => {
    expect(String(url)).toBe("https://advertising-api.amazon.com/v2/profiles");
    expect(init?.method).toBe("GET");
    return response;
  } });
  expect(await adapter.invoke(input)).toEqual({ ok: false, error: {
    code: "limit_exceeded", message: "Amazon Ads: limit_exceeded", retryable: false,
  } });
  response = Response.json([profile]);
  expect(await adapter.invoke({ ...input, operationId: "retry" })).toEqual({ ok: true, value: { ...discovery, operationId: "retry" } });
});

it("uses the EU deployment path and Sponsored Products ad-group media", async () => {
  const f = fixture({ credential: { ...credential, region: "EU" } });
  const body = { adGroupIdFilter: { include: ["789"] } };
  const media = "application/vnd.spAdGroup.v3+json";
  const reply = { adGroups: [{ adGroupId: "789", campaignId: "456" }] };
  const request = Promise.withResolvers<{ url: string; init?: RequestInit }>();
  const dependencies: AmazonDependencies = { ...f.dependencies, configuration: { ...f.dependencies.configuration, region: "EU" as const },
    fetch: async (url, init) => {
      request.resolve({ url: String(url), init });
      if (String(url) !== "https://advertising-api-eu.amazon.com/sp/adGroups/list" || init?.method !== "POST") {
        return new Response(null, { status: 404 });
      }
      return Response.json(reply, { status: 207 });
    },
  };
  const result = await requestDeployment({ dependencies, context, resource: "adGroups", read: true, body });
  expect(await request.promise).toEqual({ url: "https://advertising-api-eu.amazon.com/sp/adGroups/list", init: {
    method: "POST", redirect: "error", body: JSON.stringify(body), signal: f.deadlines[0].controller.signal,
    headers: { Authorization: "Bearer fixture-token", "Amazon-Advertising-API-ClientId": "fixture-client",
      "Amazon-Advertising-API-Scope": "123", Accept: media, "Content-Type": media },
  } });
  expect(result).toEqual({ ok: true, value: { status: 207, body: reply } });
});

it("rejects a broker token exactly at expiry", async () => {
  const f = fixture();
  let expiresAt = now;
  const adapter = createAmazonAdsAdapter({ ...f.dependencies,
    credentials: { async access(input) {
      expect(input).toEqual({ connectionId: "connection", accountId: "123" });
      return { ok: true, value: { accessToken: JSON.stringify(credential), expiresAt } };
    } },
    async fetch(url, init) {
      expect(String(url)).toBe("https://advertising-api.amazon.com/v2/profiles");
      expect(init?.method).toBe("GET");
      return Response.json([profile]);
    },
  });
  expect(await adapter.invoke(invocation())).toEqual({ ok: false, error: {
    code: "expired", message: "Amazon Ads: expired; reconnect with current sealed credentials", retryable: false,
  } });
  expiresAt = now + 1;
  expect(await adapter.invoke(invocation())).toEqual({ ok: true, value: { ...discovery, operationId: "operation" } });
});

it("treats an expired Amazon network deadline as unavailable", async () => {
  const f = fixture();
  const started = Promise.withResolvers<AbortSignal>();
  const adapter = createAmazonAdsAdapter({ ...f.dependencies, fetch: async (url, init) => {
    expect(String(url)).toBe("https://advertising-api.amazon.com/v2/profiles");
    expect(init?.method).toBe("GET");
    return new Promise((_resolve, reject) => {
      const signal = init!.signal!;
      signal.addEventListener("abort", () => reject(new Error("private transport detail")), { once: true });
      started.resolve(signal);
    });
  } });
  const pending = adapter.invoke(invocation());
  const signal = await started.promise;
  f.deadlines[0].controller.abort();
  expect(await pending).toEqual({ ok: false, error: { code: "unavailable", message: "Amazon Ads: unavailable", retryable: false } });
  expect({ observedAbort: signal.aborted, budget: f.deadlines[0].timeoutMs }).toEqual({ observedAbort: true, budget: 15000 });
});

it("refuses Amazon reports when profile currency disagrees with report currency", async () => {
  const f = fixture();
  const binding = { profileId: "123", reportingAccountId: "reporting-identity", profileCurrency: "USD", reportCurrency: "EUR" };
  const dependencies: AmazonDependencies = { ...f.dependencies, configuration: { ...f.dependencies.configuration, reporting: binding }, async fetch(url, init) {
    expect([String(url), init?.method, new Headers(init?.headers).get("Amazon-Ads-AccountId")]).toEqual([
      "https://advertising-api.amazon.com/reporting/reports/" + reportId, "GET", "reporting-identity",
    ]);
    return Response.json(completedReport);
  } };
  const adapter = createAmazonAdsAdapter(dependencies);
  const input = invocation({ command: { kind: "get_report", reportId } });
  expect(await adapter.invoke(input)).toEqual({ ok: false, error: { code: "forbidden", message: "Amazon Ads: forbidden", retryable: false } });
  binding.reportCurrency = "USD";
  expect(await adapter.invoke({ ...input, operationId: "verified-report" })).toEqual({ ok: true, value: {
    operationId: "verified-report", status: "succeeded", observedState: "unknown",
    data: { reportId, status: "COMPLETED", startDate: "2026-10-01", endDate: "2026-10-02", preset: "spCampaigns" },
  } });
});

it("turns an ambiguous Amazon report-create response into an unknown receipt", async () => {
  const f = fixture();
  const reporting = { profileId: "123", reportingAccountId: "reporting-identity", profileCurrency: "USD", reportCurrency: "USD" };
  const target = "https://advertising-api.amazon.com/reporting/reports";
  const request = Promise.withResolvers<{ url: string; init?: RequestInit }>();
  const dependencies: AmazonDependencies = { ...f.dependencies, configuration: { ...f.dependencies.configuration, reporting }, async fetch(url, init) {
    if (String(url) !== target || init?.method !== "POST") return new Response(null, { status: 404 });
    request.resolve({ url: String(url), init });
    return new Response("private multistatus diagnostics", { status: 207 });
  } };
  expect(await createAmazonAdsAdapter(dependencies).invoke(invocation({ command: requestReport }))).toEqual({
    ok: true, value: { operationId: "operation", status: "unknown", observedState: "unknown", data: null },
  });
  const sent = await request.promise;
  expect(JSON.parse(String(sent.init?.body))).toEqual({ startDate: "2026-10-01", endDate: "2026-10-02", configuration: {
    adProduct: "SPONSORED_PRODUCTS", groupBy: ["campaign", "adGroup"], columns: ["adGroupId", "campaignId", "impressions", "clicks", "cost", "date"],
    reportTypeId: "spCampaigns", timeUnit: "DAILY", format: "GZIP_JSON",
  } });
});

it("leaves Amazon canonical reads parked on repeated factory calls", () => {
  const f = fixture();
  const configuration = pluginConfigurationSchema.parse({ scope: context.scope, connectionId: "connection", accountId: "123", pluginDigest: "a".repeat(64), settings: {} });
  const dependencies: PluginCapabilityDependencies = {
    ...f.dependencies, configuration,
    fetch: async () => { throw new Error("parked capabilities must not dispatch"); },
    credentials: { async access() { throw new Error("parked capabilities must not access custody"); } },
    wait: async () => { throw new Error("parked capabilities must not wait"); },
    observer: { observe() { throw new Error("parked capabilities must not emit observations"); } },
  };
  expect(createCapabilities(dependencies)).toEqual({});
  expect(createCapabilities({ ...dependencies, configuration: { ...configuration, accountId: "456" } })).toEqual({});
});
