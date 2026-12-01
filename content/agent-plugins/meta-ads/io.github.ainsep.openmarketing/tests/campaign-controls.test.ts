import { createHash } from "node:crypto";
import { expect, it, vi } from "vitest";
import type { CapabilityInput, PluginCapabilityDependencies } from "@open-marketing/contracts";
import { createCapabilities } from "../src/index.js";
import { digest } from "../src/boundary.js";
import { clock, context, now, observer, pluginDigest } from "./fixtures.js";

const connection = { connectionId: "connection", accountId: "123" };
const call = { context, connection };
const configuration = { ...connection, scope: context.scope, pluginDigest, settings: {} };
const activate = { operationId: "activate", entityIds: ["456", "458", "457"], maxDailyBudgetMinor: 1000 };
const ack = { success: true };

const campaign = { id: "456", account_id: connection.accountId, configured_status: "PAUSED", effective_status: "PAUSED" };
const adSet = { ...campaign, id: "457", campaign_id: campaign.id, daily_budget: "1000" };
const ad = { ...campaign, id: "458", campaign_id: campaign.id, adset_id: adSet.id, effective_status: "CAMPAIGN_PAUSED" };
const activationReads = [{ data: [campaign] }, { data: [adSet] }, { data: [ad] }];
const activeCampaign = { ...campaign, configured_status: "ACTIVE", effective_status: "ACTIVE" };
const activeAdSet = { ...adSet, configured_status: "ACTIVE", effective_status: "ACTIVE" };
const activeAd = { ...ad, configured_status: "ACTIVE", effective_status: "PENDING_REVIEW" };
const pause = { operationId: "cut", entityId: ad.id, action: "pause" } as const;
const lower = { operationId: "cut", entityId: adSet.id, action: "lower_daily_budget", dailyBudgetMinor: 900 } as const;

function fixture(required: { responses: unknown[]; configuration?: PluginCapabilityDependencies["configuration"]; observedAt?: number }) {
  const requests: { method: string; path: string; parameters: string; body?: string }[] = [];
  const fetch = vi.fn<typeof globalThis.fetch>(async (input, options) => {
    const url = new URL(String(input));
    requests.push({ path: url.pathname, method: options?.method ?? "GET", parameters: url.search, body: options?.body as string | undefined });
    const response = required.responses[requests.length - 1];
    if (response instanceof Error) throw response;
    if (response instanceof Response) return response;
    return Response.json(response ?? {});
  });
  const access = vi.fn<PluginCapabilityDependencies["credentials"]["access"]>(async () => ({ ok: true, value: { accessToken: "fixture-token" } }));
  const capabilities = createCapabilities({ fetch, credentials: { access }, clock: required.observedAt === undefined ? clock : { now: () => required.observedAt! },
    observer, wait: async () => ({ ok: true, value: undefined }), configuration: required.configuration ?? configuration });
  return { capabilities, fetch, access, requests, writes: () => requests.filter(request => request.method === "POST").map(({ path, body }) => [path, body]) };
}

function stopInput(required: { argumentsDigest?: string } = {}): CapabilityInput<"campaign.halt-stop.v1"> {
  const args = { adAccountId: connection.accountId, entityIds: [campaign.id, adSet.id, ad.id], action: "stop" as const };
  return { connectionId: connection.connectionId, ...args, operationId: "halt", scope: context.scope, haltId: "halt", haltEpoch: 1, pluginDigest, bindingId: "binding",
    argumentsDigest: required.argumentsDigest ?? digest({ value: args }) };
}

it("reads all activation targets before writing ads, ad sets, then the campaign", async () => {
  const f = fixture({ responses: [...activationReads, ack, ack, ack, activeCampaign, activeAd, activeAdSet] });
  const result = await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: activate });
  expect(f.requests.map(({ method }) => method)).toEqual(["GET", "GET", "GET", "POST", "POST", "POST", "GET", "GET", "GET"]);
  expect(f.requests.slice(0, 3).map(({ path }) => path)).toEqual(["/v26.0/act_123/campaigns", "/v26.0/act_123/adsets", "/v26.0/act_123/ads"]);
  expect(f.writes()).toEqual([["/v26.0/458", "status=ACTIVE"], ["/v26.0/457", "status=ACTIVE"], ["/v26.0/456", "status=ACTIVE"]]);
  expect(new URLSearchParams(f.requests[1].parameters).get("fields")).toContain("daily_budget");
  expect(new URLSearchParams(f.requests[2].parameters).get("filtering")).toBe(JSON.stringify([{ field: "campaign.id", operator: "IN", value: [campaign.id] }]));
  expect(result).toEqual({ ok: true, value: { status: "active", entities: [
    { entityId: "456", configured: "active", effective: "ACTIVE" },
    { entityId: "458", configured: "active", effective: "PENDING_REVIEW" },
    { entityId: "457", configured: "active", effective: "ACTIVE" },
  ] } });
});

it.each([
  ["a foreign entity", { data: [{ ...ad, account_id: "999" }] }, "forbidden"],
  ["an ad from another campaign", { data: [{ ...ad, campaign_id: "999" }] }, "forbidden"],
  ["an ad outside the reviewed ad sets", { data: [{ ...ad, adset_id: "999" }] }, "conflict"],
  ["an archived entity", { data: [{ ...ad, configured_status: "ARCHIVED" }] }, "conflict"],
  ["a deleted entity", { data: [{ ...ad, configured_status: "DELETED" }] }, "conflict"],
  ["a missing entity", { data: [] }, "conflict"],
  ["an extra configured-active ad", { data: [ad, { ...ad, id: "999", configured_status: "ACTIVE" }] }, "conflict"],
  ["an unreviewed second page of ads", { data: [ad], paging: { next: "https://example.test/next" } }, "conflict"],
])("refuses activation with %s before any POST", async (_label, response, code) => {
  const f = fixture({ responses: [activationReads[0], activationReads[1], response] });
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: activate })).toMatchObject({ ok: false, error: { code } });
  expect(f.requests).toHaveLength(3);
  expect(f.writes()).toEqual([]);
});

it.each(["1001", undefined])("refuses activation with unapproved ad set budget %s", async daily_budget => {
  const f = fixture({ responses: [activationReads[0], { data: [{ ...adSet, daily_budget }] }, activationReads[2]] });
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: activate })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(f.writes()).toEqual([]);
});

it.each([
  ["missing", {}],
  ["still configured paused", { ...ad, effective_status: "ACTIVE" }],
])("reports unknown when an activation readback is %s", async (_label, readback) => {
  const f = fixture({ responses: [...activationReads, ack, ack, ack, activeCampaign, readback, activeAdSet] });
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: activate })).toMatchObject({ ok: true, value: { status: "unknown" } });
  expect(f.writes()).toHaveLength(3);
});

it("pauses a single object and confirms the matching configured status", async () => {
  const f = fixture({ responses: [activeAd, ack, ad] });
  expect(await f.capabilities["campaign.cut.v1"]({ ...call, input: pause })).toEqual({ ok: true, value: { status: "observed", configured: "paused" } });
  expect(f.writes()).toEqual([["/v26.0/458", "status=PAUSED"]]);
});

it("rejects a pause outside the bound account", async () => {
  const f = fixture({ responses: [{ ...activeAd, account_id: "999" }] });
  expect(await f.capabilities["campaign.cut.v1"]({ ...call, input: pause })).toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(f.writes()).toEqual([]);
});

it.each([1000, 1001])("refuses a budget cut to %s before POST", async dailyBudgetMinor => {
  const f = fixture({ responses: [adSet] });
  expect(await f.capabilities["campaign.cut.v1"]({ ...call, input: { ...lower, dailyBudgetMinor } })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(f.writes()).toEqual([]);
});

it.each([["900", "observed"], ["1000", "unknown"]])("checks the observed budget %s after reducing it", async (daily_budget, status) => {
  const f = fixture({ responses: [activeAdSet, ack, { ...activeAdSet, daily_budget }] });
  expect(await f.capabilities["campaign.cut.v1"]({ ...call, input: lower })).toEqual({ ok: true, value: { status, configured: "active", dailyBudgetMinor: Number(daily_budget) } });
  expect(f.writes()).toEqual([["/v26.0/457", "daily_budget=900"]]);
});

it.each([
  ["stopped", { ...ad, effective_status: "ACTIVE" }],
  ["unknown", { ...ad, configured_status: "ACTIVE" }],
])("reports %s after writing PAUSED to each permitted entity", async (status, last) => {
  const input = stopInput();
  const f = fixture({ responses: [ack, ack, ack, campaign, adSet, last] });
  expect(await f.capabilities["campaign.halt-stop.v1"]({ ...call, input })).toEqual({ ok: true, value: { status, entityIds: input.entityIds } });
  expect(f.writes()).toEqual([["/v26.0/456", "status=PAUSED"], ["/v26.0/457", "status=PAUSED"], ["/v26.0/458", "status=PAUSED"]]);
});

it("rejects a halt digest mismatch before credentials or fetch", async () => {
  const f = fixture({ responses: [] });
  const input = stopInput({ argumentsDigest: "b".repeat(64) });
  expect(await f.capabilities["campaign.halt-stop.v1"]({ ...call, input })).toMatchObject({ ok: false, error: { code: "conflict" } });
  expect(f.access).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

it.each([
  ["a rate limit", () => new Response(null, { status: 429 })],
  ["a timeout", () => new DOMException("fixture timeout", "TimeoutError")],
  ["a bad ACK", () => ({ success: false })],
] as const)("stops dispatch after %s on the first activation POST", async (_label, badAck) => {
  const f = fixture({ responses: [...activationReads, badAck()] });
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: activate })).toEqual({ ok: true, value: { status: "unknown", entities: [] } });
  expect(f.writes()).toEqual([["/v26.0/458", "status=ACTIVE"]]);
});

it("returns unknown after a lost halt ACK without another POST", async () => {
  const input = stopInput();
  const f = fixture({ responses: [new DOMException("fixture timeout", "TimeoutError")] });
  expect(await f.capabilities["campaign.halt-stop.v1"]({ ...call, input })).toEqual({ ok: true, value: { status: "unknown", entityIds: input.entityIds } });
  expect(f.writes()).toEqual([["/v26.0/456", "status=PAUSED"]]);
});

const limitAccount = { id: "act_123", currency: "USD", spend_cap: "12500", amount_spent: "2500" };
function limitEvidenceId(required: { spendCap: string; currency: string }): string {
  return createHash("sha256").update(JSON.stringify([connection.accountId, required.spendCap, required.currency])).digest("hex");
}

it.each([undefined, "0"])("explains how to configure a missing account limit (%s)", async spend_cap => {
  const f = fixture({ responses: [{ ...limitAccount, spend_cap }] });
  expect(await f.capabilities["campaign.limit-readback.v1"]({ ...call, input: {} })).toMatchObject({
    ok: false, error: { code: "unavailable", message: "Set an account spending limit in Meta Ads Manager before activating" },
  });
  expect(f.writes()).toEqual([]);
});

it.each([["USD", "12500", "2500", 10000], ["JPY", "125", "25", 100], ["HUF", "125", "25", 10000]] as const)(
  "reads the remaining %s account limit in OM minor units", async (currency, spend_cap, amount_spent, minorUnits) => {
    const f = fixture({ responses: [{ ...limitAccount, currency, spend_cap, amount_spent }] });
    expect(await f.capabilities["campaign.limit-readback.v1"]({ ...call, input: {} })).toEqual({ ok: true, value: {
      evidenceId: limitEvidenceId({ spendCap: spend_cap, currency }), amount: { currency, minorUnits },
      semantics: "hard_limit", observedAt: now, window: { start: now, end: now + 400 * 86400000 },
    } });
    expect(f.requests).toMatchObject([{ method: "GET", path: "/v26.0/act_123" }]);
  },
);

it("keeps limit evidence stable when spend and observation time change", async () => {
  const first = fixture({ responses: [limitAccount] });
  const next = fixture({ responses: [{ ...limitAccount, amount_spent: "3500" }], observedAt: now + 2000 });
  const result = await first.capabilities["campaign.limit-readback.v1"]({ ...call, input: {} });
  const evidenceId = limitEvidenceId({ spendCap: "12500", currency: "USD" });
  expect(result).toMatchObject({ ok: true, value: { evidenceId, observedAt: now } });
  expect(await next.capabilities["campaign.limit-readback.v1"]({ ...call, input: {} })).toMatchObject({
    ok: true, value: { evidenceId, observedAt: now + 2000, amount: { minorUnits: 9000, currency: "USD" } },
  });
});

it("refuses exhausted account limits", async () => {
  const f = fixture({ responses: [{ ...limitAccount, amount_spent: "12500" }] });
  expect(await f.capabilities["campaign.limit-readback.v1"]({ ...call, input: {} })).toMatchObject({ ok: false, error: { code: "unavailable" } });
});

it("returns typed configuration failures from all four handlers before I/O", async () => {
  const f = fixture({ configuration: { ...configuration, pluginDigest: "invalid" }, responses: [] });
  const results = await Promise.all([
    f.capabilities["campaign.activate-exact.v1"]({ ...call, input: activate }),
    f.capabilities["campaign.cut.v1"]({ ...call, input: pause }),
    f.capabilities["campaign.halt-stop.v1"]({ ...call, input: stopInput() }),
    f.capabilities["campaign.limit-readback.v1"]({ ...call, input: {} }),
  ]);
  for (const result of results) expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(f.access).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});
