import { expect, it, vi } from "vitest";
import type { CapabilityInput, PluginCapabilityDependencies } from "@open-marketing/contracts";
import { createCampaignActivationCapabilities, createCapabilities } from "../src/index.js";
import { digest } from "../src/boundary.js";
import { clock, context, now, observer, pluginDigest } from "./fixtures.js";

const connection = { connectionId: "connection", accountId: "123" };
const call = { context, connection };
const configuration = { ...connection, scope: context.scope, pluginDigest, settings: {} };
const selection = { campaignId: "456", entityIds: ["456", "458", "457"] };
const activate = { ...selection, operationId: "activate", maxDailyBudgetMinor: 1000, minimumAccountRoomMinor: 5000 };
const ack = { success: true };

const campaign = { id: "456", account_id: connection.accountId, configured_status: "PAUSED", effective_status: "PAUSED", spend_cap: "5000", can_use_spend_cap: true, is_budget_schedule_enabled: false, is_adset_budget_sharing_enabled: false };
const adSet = { ...campaign, id: "457", campaign_id: campaign.id, daily_budget: "1000", start_time: new Date(now).toISOString(), end_time: new Date(now + 86400000).toISOString() };
const ad = { ...campaign, id: "458", campaign_id: campaign.id, adset_id: adSet.id, effective_status: "CAMPAIGN_PAUSED" };
// Synthetic pinned Graph responses — pending owner sandbox verification.
const account = { id: "act_123", currency: "USD", timezone_name: "UTC", spend_cap: "12500", amount_spent: "2500" };
const activationReads = [{ data: [campaign] }, { data: [adSet] }, { data: [ad] }, account];
async function reviewedActivation() {
  const golden = fixture({ responses: activationReads });
  const result = await golden.capabilities["campaign.activation-evidence.v1"]({ ...call, input: selection });
  if (!result.ok) throw new Error(result.error.message);
  return { ...activate, evidenceDigest: result.value.materialDigest };
}
const activeCampaign = { ...campaign, configured_status: "ACTIVE", effective_status: "ACTIVE" };
const activeAdSet = { ...adSet, configured_status: "ACTIVE", effective_status: "ACTIVE" };
const activeAd = { ...ad, configured_status: "ACTIVE", effective_status: "PENDING_REVIEW" };
const pause = { operationId: "cut", entityId: ad.id, action: "pause" } as const;
const lower = { operationId: "cut", entityId: adSet.id, action: "lower_daily_budget", dailyBudgetMinor: 900 } as const;

function fixture(required: { responses: unknown[]; configuration?: PluginCapabilityDependencies["configuration"]; observedAt?: number; unverified?: boolean }) {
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
  const dependencies: PluginCapabilityDependencies = { fetch, credentials: { access }, clock: required.observedAt === undefined ? clock : { now: () => required.observedAt! },
    observer, wait: async () => ({ ok: true, value: undefined }), configuration: required.configuration ?? configuration };
  const capabilities = { ...createCapabilities(dependencies),
    ...(required.unverified ? {} : createCampaignActivationCapabilities({ dependencies, billingProof: "d".repeat(64) })) };
  return { capabilities, fetch, access, requests, writes: () => requests.filter(request => request.method === "POST").map(({ path, body }) => [path, body]) };
}

function stopInput(required: { argumentsDigest?: string } = {}): CapabilityInput<"campaign.halt-stop.v1"> {
  const args = { adAccountId: connection.accountId, entityIds: [campaign.id, adSet.id, ad.id], action: "stop" as const };
  return { connectionId: connection.connectionId, ...args, operationId: "halt", scope: context.scope, haltId: "halt", haltEpoch: 1, pluginDigest, bindingId: "binding",
    argumentsDigest: required.argumentsDigest ?? digest({ value: args }) };
}

it("reads all activation targets before writing ads, ad sets, then the campaign", async () => {
  const f = fixture({ responses: [...activationReads, ack, ack, ack, activeCampaign, activeAd, activeAdSet] });
  const result = await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() });
  expect(f.requests.map(({ method }) => method)).toEqual(["GET", "GET", "GET", "GET", "POST", "POST", "POST", "GET", "GET", "GET"]);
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
  ["an ad outside the reviewed ad sets", { data: [{ ...ad, adset_id: "999" }] }, "unavailable"],
  ["an archived entity", { data: [{ ...ad, configured_status: "ARCHIVED" }] }, "unavailable"],
  ["a deleted entity", { data: [{ ...ad, configured_status: "DELETED" }] }, "unavailable"],
  ["a missing entity", { data: [] }, "unavailable"],
  ["an extra configured-active ad", { data: [ad, { ...ad, id: "999", configured_status: "ACTIVE" }] }, "unavailable"],
  ["an unreviewed second page of ads", { data: [ad], paging: { next: "https://example.test/next" } }, "conflict"],
])("refuses activation with %s before any POST", async (_label, response, code) => {
  const f = fixture({ responses: [activationReads[0], activationReads[1], response, account] });
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() })).toMatchObject({ ok: false, error: { code } });
  expect(f.writes()).toEqual([]);
});

it.each([["1001", "conflict"], [undefined, "unavailable"]] as const)("refuses activation with unapproved ad set budget %s", async (daily_budget, code) => {
  const f = fixture({ responses: [activationReads[0], { data: [{ ...adSet, daily_budget }] }, activationReads[2], account] });
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() })).toMatchObject({ ok: false, error: { code } });
  expect(f.writes()).toEqual([]);
});

it.each([
  ["missing", {}],
  ["still configured paused", { ...ad, effective_status: "ACTIVE" }],
])("reports unknown when an activation readback is %s", async (_label, readback) => {
  const f = fixture({ responses: [...activationReads, ack, ack, ack, activeCampaign, readback, activeAdSet] });
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() })).toMatchObject({ ok: true, value: { status: "unknown" } });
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
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() })).toEqual({ ok: true, value: { status: "unknown", entities: [] } });
  expect(f.writes()).toEqual([["/v26.0/458", "status=ACTIVE"]]);
});

it("returns unknown after a lost halt ACK without another POST", async () => {
  const input = stopInput();
  const f = fixture({ responses: [new DOMException("fixture timeout", "TimeoutError")] });
  expect(await f.capabilities["campaign.halt-stop.v1"]({ ...call, input })).toEqual({ ok: true, value: { status: "unknown", entityIds: input.entityIds } });
  expect(f.writes()).toEqual([["/v26.0/456", "status=PAUSED"]]);
});

it("separates configured budget, billing ceilings and cumulative room across multiple sets", async () => {
  const sets = { data: [adSet, { ...adSet, id: "459", daily_budget: "2000" }] };
  const input = { ...selection, entityIds: [...selection.entityIds, "459"] };
  const first = fixture({ responses: [activationReads[0], sets, activationReads[2], account] });
  const later = fixture({ observedAt: now + 2000, responses: [activationReads[0], sets, activationReads[2], { ...account, amount_spent: "3500" }] });
  const evidence = await first.capabilities["campaign.activation-evidence.v1"]({ ...call, input });
  expect(evidence).toMatchObject({ ok: true, value: { configuredBudget: { minorUnits: 3000 }, dailyCeiling: { minorUnits: 5000 },
    flightCeiling: { minorUnits: 5000 }, coverage: { start: now, end: now + 86400000 }, accountLimit: { semantics: "resettable_cumulative",
      cap: { minorUnits: 12500 }, room: { minorUnits: 10000 }, observedAt: now } } });
  expect(await later.capabilities["campaign.activation-evidence.v1"]({ ...call, input })).toMatchObject({ ok: true, value: {
    materialDigest: evidence.ok && evidence.value.materialDigest, coverage: { start: now, end: now + 86400000 },
    accountLimit: { room: { minorUnits: 9000 }, observedAt: now + 2000 } } });
});

it.each([undefined, "0", "999999999999999999"])("refuses an unprovable campaign cap (%s) before POST", async spend_cap => {
  const f = fixture({ responses: [{ data: [{ ...campaign, spend_cap }] }, ...activationReads.slice(1)] });
  expect((await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() })).ok).toBe(false);
  expect(f.writes()).toEqual([]);
});

it("denies the legacy activation shape, an unverified billing case and schedule drift before writes", async () => {
  const unverified = fixture({ responses: [], unverified: true });
  expect((await unverified.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() })).ok).toBe(false);
  expect(unverified.fetch).not.toHaveBeenCalled();
  const f = fixture({ responses: [activationReads[0], { data: [{ ...adSet, end_time: new Date(now + 3600000).toISOString() }] }, ...activationReads.slice(2)] });
  expect((await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: { ...activate, evidenceDigest: "" } })).ok).toBe(false);
  expect(f.fetch).not.toHaveBeenCalled();
  expect((await f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() })).ok).toBe(false);
  expect(f.writes()).toEqual([]);
});

it("returns typed configuration failures from all four handlers before I/O", async () => {
  const f = fixture({ configuration: { ...configuration, pluginDigest: "invalid" }, responses: [] });
  const results = await Promise.all([
    f.capabilities["campaign.activate-exact.v1"]({ ...call, input: await reviewedActivation() }),
    f.capabilities["campaign.cut.v1"]({ ...call, input: pause }),
    f.capabilities["campaign.halt-stop.v1"]({ ...call, input: stopInput() }),
    f.capabilities["campaign.activation-evidence.v1"]({ ...call, input: selection }),
  ]);
  for (const result of results) expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(f.access).not.toHaveBeenCalled();
  expect(f.fetch).not.toHaveBeenCalled();
});

it("raises the reviewed ad set budget as spend and reads the actual amount without changing status", async () => {
  const review = await reviewedActivation();
  const f = fixture({ responses: [...activationReads, ack, { ...adSet, daily_budget: "1500" }] });
  const input = { ...review, budgetIncrease: { entityId: adSet.id, dailyBudgetMinor: 1500 } };
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input })).toMatchObject({
    ok: true, value: { status: "budget_observed", dailyBudgetMinor: 1500 },
  });
  expect(f.writes()).toEqual([["/v26.0/457", "daily_budget=1500"]]);
  expect(f.requests.at(-1)?.method).toBe("GET");
});

it("does not raise using drifted or unverified evidence", async () => {
  const review = await reviewedActivation();
  const input = { ...review, budgetIncrease: { entityId: adSet.id, dailyBudgetMinor: 1500 } };
  const drifted = fixture({ responses: [activationReads[0], { data: [{ ...adSet, daily_budget: "1100" }] }, ...activationReads.slice(2)] });
  const unverified = fixture({ responses: activationReads, unverified: true });
  for (const f of [drifted, unverified]) {
    expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input })).toMatchObject({ ok: false });
    expect(f.writes()).toEqual([]);
  }
});

const { daily_budget: _daily, ...unbudgeted } = adSet;
const lifetimeReads = [activationReads[0], { data: [{ ...unbudgeted, lifetime_budget: "4000" }] }, activationReads[2], account];

it("reads a lifetime budget as such and leaves daily evidence without a budget kind", async () => {
  const lifetime = await fixture({ responses: lifetimeReads }).capabilities["campaign.activation-evidence.v1"]({ ...call, input: selection });
  expect(lifetime).toMatchObject({ ok: true, value: { budgetKind: "lifetime", configuredBudget: { minorUnits: 4000, currency: "USD" } } });
  const daily = await fixture({ responses: activationReads }).capabilities["campaign.activation-evidence.v1"]({ ...call, input: selection });
  expect(daily.ok && "budgetKind" in daily.value).toBe(false);
});

it("refuses a daily budget increase on a lifetime campaign", async () => {
  const evidence = await fixture({ responses: lifetimeReads }).capabilities["campaign.activation-evidence.v1"]({ ...call, input: selection });
  if (!evidence.ok) throw new Error(evidence.error.message);
  const f = fixture({ responses: lifetimeReads });
  const input = { ...activate, maxDailyBudgetMinor: 4000, evidenceDigest: evidence.value.materialDigest, budgetIncrease: { entityId: adSet.id, dailyBudgetMinor: 4500 } };
  expect(await f.capabilities["campaign.activate-exact.v1"]({ ...call, input })).toMatchObject({ ok: false });
  expect(f.writes()).toEqual([]);
});
