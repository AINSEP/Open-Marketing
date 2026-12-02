import { expect, it, vi } from "vitest";
import { readCampaignDeployment } from "../src/campaign-deployment.js";
import { decimalUnits, snapshot, translateCampaign } from "../src/campaign-translation.js";
import { commandSchema, decodePagination, encodeCommand } from "../src/commands.js";
import { invokeAppleSearchAds, resolveCredential, send } from "../src/transport.js";
import type { AppleSearchAdsDependencies } from "../src/transport.js";
import { campaign, context, deploymentFixture, fixture, installCampaign, installResolved, installTarget, now, savedReferences } from "./fixtures.js";

const base = "https://api.ads.apple.com/v1";
function error(required: { code: string }) {
  return { ok: false, error: { code: required.code, message: `Apple Search Ads request failed (${required.code})`, retryable: false } };
}

it("encodes Apple campaign pagination and total counting", () => {
  let seed = 83;
  for (const offset of [0, 1000000, ...Array.from({ length: 20 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % 1000001;
  })]) {
    const limit = offset % 100 + 1;
    const encoded = encodeCommand({ command: commandSchema.parse({ kind: "list_campaigns", offset, limit }) });
    expect(encoded).toEqual({ url: base + "/campaigns/query", method: "POST", body: JSON.stringify({
      sorting: [{ field: "id", order: "ASC" }], pagination: { offset, pageSize: limit, fetchTotalCount: true },
    }) });
  }
});

it("keeps Apple account discovery on the ACL endpoint", () => {
  expect(encodeCommand({ command: { kind: "list_accounts" } })).toEqual({ url: base + "/acls", method: "GET" });
});

it("rejects Apple pages that extend past their declared total", () => {
  const input = { pagination: { offset: 7, pageSize: 2, totalCount: 8 }, offset: 7, limit: 3, returned: 2 };
  expect(decodePagination(input)).toEqual(error({ code: "protocol_mismatch" }));
  expect(decodePagination({ ...input, returned: 1 })).toEqual({ ok: true, value: {
    offset: 7, pageSize: 2, totalCount: 8, returned: 1, requestedLimit: 3, coverage: "page",
  } });
});

it("round trips exact Apple minor units for zero two and three decimal currencies", () => {
  let seed = 181;
  for (const { currency, exponent } of [{ currency: "JPY", exponent: 0 }, { currency: "USD", exponent: 2 }, { currency: "BHD", exponent: 3 }]) {
    for (const minorUnits of [1, 999, Number.MAX_SAFE_INTEGER, ...Array.from({ length: 10 }, () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed + 1;
    })]) {
      const dailyBudget = { minorUnits, currency };
      const result = translateCampaign({ campaign: installCampaign, target: { ...installTarget, dailyBudget },
        resolved: { ...installResolved, currency, currencyExponent: exponent, bid: { minorUnits: 1, currency } } });
      if (!result.ok) throw new Error(JSON.stringify(result.error));
      const budget = result.value.campaign.dailyBudget.value;
      const [whole, decimal = ""] = budget.amount.split(".");
      expect({ units: BigInt(whole + decimal), currency: budget.currency, scale: decimal.length }).toEqual({
        units: BigInt(minorUnits), currency, scale: exponent,
      });
      expect(budget.amount.includes(".")).toBe(exponent !== 0);
    }
  }
});

it("compares Apple decimals independently of trailing zeros", () => {
  const expected = 123n * 10n ** 62n;
  expect(["1.23", "1.230", "1.230000"].map(amount => decimalUnits({ amount }))).toEqual([expected, expected, expected]);
  expect(decimalUnits({ amount: "01.230" })).toBe(-1n);
});

it("snapshots Apple input using serialized UTF-8 byte length", () => {
  const input = { note: "界".repeat(21843) };
  expect(snapshot({ input })).toEqual(error({ code: "limit_exceeded" }));
  const cycle: { self?: unknown } = {};
  cycle.self = cycle;
  expect(snapshot({ input: cycle })).toEqual(error({ code: "invalid_input" }));
  input.note = "東京";
  const frozen = snapshot({ input });
  input.note = "updated";
  expect(frozen).toEqual({ ok: true, value: { note: "東京" } });
});

it("returns a partial Apple receipt without discovering any missing child", async () => {
  const f = deploymentFixture();
  const dependencies: AppleSearchAdsDependencies = { ...f.dependencies, async fetch(url, init) {
    expect({ url: String(url), method: init?.method, scope: new Headers(init?.headers).get("X-AP-Context") }).toEqual({
      url: base + "/campaigns/456", method: "GET", scope: "adAccountId=123",
    });
    return Response.json({ result: f.rows[0] });
  } };
  const references = { campaign: "456" };
  const result = await readCampaignDeployment({ context, operationId: "recover-apple", plan: f.plan, dependencies, references });
  expect(result).toEqual({ ok: true, value: { status: "unknown", references, entityIds: ["456"], hierarchy: [{
    ...f.plan.campaign, id: "456", adAccountId: "123", systemStatus: "NOT_RUNNING", deleted: false,
  }] } });
});

it("keeps Apple recovery IDs stable while the first read is pending", async () => {
  const f = deploymentFixture();
  const first = Promise.withResolvers<Response>();
  const started = Promise.withResolvers<void>();
  const pathRows = { "/v1/campaigns/456": 0, "/v1/adgroups/567": 1, "/v1/ads/678": 2 };
  const dependencies: AppleSearchAdsDependencies = { ...f.dependencies, async fetch(url, init) {
    const parsed = new URL(String(url));
    const row = pathRows[parsed.pathname as keyof typeof pathRows];
    if (parsed.origin !== "https://api.ads.apple.com" || init?.method !== "GET" || row === undefined) return new Response(null, { status: 404 });
    if (row !== 0) return Response.json({ result: f.rows[row] });
    started.resolve();
    return first.promise;
  } };
  const references = { ...savedReferences };
  const pending = readCampaignDeployment({ context, operationId: "recover-apple", plan: f.plan, dependencies, references });
  await started.promise;
  references.adgroup = "999";
  first.resolve(Response.json({ result: f.rows[0] }));
  const result = await pending;
  expect(result.ok && { status: result.value.status, references: result.value.references, ids: result.value.entityIds }).toEqual({
    status: "acknowledged", references: savedReferences, ids: ["456", "567", "678"],
  });
});

it("redacts Apple throttling and decodes an explicit follow-up query", async () => {
  const f = fixture();
  let response = Response.json({ error: { code: "LIMIT", message: "private detail" } }, { status: 429 });
  const dependencies: AppleSearchAdsDependencies = { ...f.dependencies, async fetch(url, init) {
    expect({ url: String(url), method: init?.method, scope: new Headers(init?.headers).get("X-AP-Context") }).toEqual({
      url: base + "/campaigns/query", method: "POST", scope: "adAccountId=123",
    });
    return response;
  } };
  const input = { context, operationId: "query-apple", command: { kind: "list_campaigns", offset: 5, limit: 2 }, dependencies };
  expect(await invokeAppleSearchAds(input)).toEqual(error({ code: "limit_exceeded" }));
  response = Response.json({ result: [campaign], pagination: { totalCount: 6, pageSize: 2, offset: 5 } });
  expect(await invokeAppleSearchAds(input)).toEqual({ ok: true, value: { operationId: "query-apple", status: "succeeded", data: {
    source: "apple_search_ads", apiVersion: "v1", retrievedAt: now, accountId: "123",
    pagination: { totalCount: 6, pageSize: 2, offset: 5, returned: 1, requestedLimit: 2, coverage: "page" },
    items: [{ ...campaign, id: "456", adAccountId: "123" }],
  } } });
});

it("classifies the Apple network deadline as unavailable", async () => {
  const f = fixture();
  const deadline = new AbortController();
  const started = Promise.withResolvers<AbortSignal>();
  const budget = Promise.withResolvers<number>();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockImplementation(milliseconds => {
    budget.resolve(milliseconds);
    return deadline.signal;
  });
  try {
    const dependencies: AppleSearchAdsDependencies = { ...f.dependencies, async fetch(url, init) {
      expect(String(url)).toBe(base + "/acls");
      const signal = init!.signal!;
      started.resolve(signal);
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("private detail")), { once: true }));
    } };
    const pending = send({ request: { url: base + "/acls", method: "GET" }, token: "fixture-token", accountId: null, dependencies });
    const signal = await started.promise;
    deadline.abort();
    expect(await pending).toEqual(error({ code: "unavailable" }));
    expect({ budget: await budget.promise, aborted: signal.aborted }).toEqual({ budget: 15000, aborted: true });
  } finally { timeout.mockRestore(); }
});

it("carries account-free Apple binding and redacts custody denials", async () => {
  const f = fixture();
  const configuration = { ...f.dependencies.configuration, accountId: null, currency: null };
  const signal = new AbortController().signal;
  let denied = true;
  const dependencies: AppleSearchAdsDependencies = { ...f.dependencies, configuration, credentials: { async access(input, options) {
    expect({ input, signal: options?.signal }).toEqual({ input: { connectionId: "connection", accountId: null }, signal });
    return denied ? { ok: false, error: { code: "forbidden", message: "private denial", retryable: true } }
      : { ok: true, value: { accessToken: "discovery-token", expiresAt: now + 1 } };
  } } };
  expect(await resolveCredential({ dependencies, configuration }, { signal })).toEqual(error({ code: "forbidden" }));
  denied = false;
  expect(await resolveCredential({ dependencies, configuration }, { signal })).toEqual({ ok: true, value: { accessToken: "discovery-token", expiresAt: now + 1 } });
});

it("rejects an Apple campaign page with a foreign account row", async () => {
  const f = fixture();
  const dependencies: AppleSearchAdsDependencies = { ...f.dependencies, async fetch(url, init) {
    if (String(url) !== base + "/campaigns/query" || init?.method !== "POST") return new Response(null, { status: 404 });
    return Response.json({ result: [campaign, { ...campaign, id: 457, adAccountId: 999 }], pagination: { offset: 0, pageSize: 2, totalCount: 2 } });
  } };
  const output = await invokeAppleSearchAds({ context, operationId: "foreign-apple", command: { kind: "list_campaigns", limit: 2 }, dependencies });
  expect(output).toEqual(error({ code: "protocol_mismatch" }));
});
