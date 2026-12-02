import { expect, it } from "vitest";
import { deployCampaignPaused, readCampaignDeployment } from "../src/campaign-deployment.js";
import { translateCampaign } from "../src/campaign-translation.js";
import { decodeList, encodeCommand, yandexDirectCommandSchema } from "../src/commands.js";
import { decodeReport, encodeReport, reportCommandSchema } from "../src/reporting.js";
import { requestYandexRead, verifyAccount } from "../src/transport.js";
import type { YandexDirectDependencies } from "../src/transport.js";
import { account, campaign, configuration, context, fixture, now, report, tsv } from "./fixtures.js";

const base = "https://api.direct.yandex.com/json/v501/";
const login = "fixture-login";
const credential = { accessToken: "synthetic-secret", clientLogin: login };
const commonHeaders = { "Content-Type": "application/json; charset=utf-8", "Accept-Language": "en" };
function error(required: { code: string }) {
  return { ok: false, error: { code: required.code, message: "Yandex Direct request " + required.code, retryable: false } };
}

it("keeps Yandex connected discovery separate from agency pagination", () => {
  const connected = { kind: "list_accounts", view: "connected", offset: 0, limit: 3 } as const;
  const agency = { ...connected, view: "agency", offset: 2 } as const;
  const fields = { FieldNames: ["ClientId", "Login", "Currency", "Type"] };
  expect(encodeCommand({ command: connected, clientLogin: login })).toEqual({
    url: base + "clients", method: "POST", headers: commonHeaders, body: JSON.stringify({ method: "get", params: fields }),
  });
  expect(encodeCommand({ command: agency, clientLogin: login })).toEqual({
    url: base + "agencyclients", method: "POST", headers: commonHeaders, body: JSON.stringify({ method: "get", params: {
      ...fields, SelectionCriteria: {}, Page: { Limit: 3, Offset: 2 },
    } }),
  });
  expect(yandexDirectCommandSchema.safeParse({ ...connected, offset: 1 }).success).toBe(false);
});

it("keeps Yandex campaign IDs exact on the wire", () => {
  let seed = 432;
  const ids = [Number.MAX_SAFE_INTEGER, ...Array.from({ length: 16 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed + 1;
  })];
  const command = { kind: "list_campaigns", ids: ids.map(String), offset: 6, limit: 30 } as const;
  expect(encodeCommand({ command, clientLogin: login })).toEqual({
    url: base + "campaigns", method: "POST", headers: { ...commonHeaders, "Client-Login": login }, body: JSON.stringify({ method: "get", params: {
      SelectionCriteria: { Ids: ids }, FieldNames: ["Id", "Name", "Type", "State", "Status"], Page: { Limit: 30, Offset: 6 },
    } }),
  });
  expect(yandexDirectCommandSchema.safeParse({ ...command, ids: ["9007199254740992"] }).success).toBe(false);
});

it("rejects nonprogressing Yandex offsets without poisoning the next decode", () => {
  const command = { kind: "list_campaigns" as const, ids: ["456"], offset: 10, limit: 3 };
  const decode = ({ next }: { next: number }) => decodeList({ command, accountId: "123", input: { result: { Campaigns: [{ ...campaign, unconsumed: "private" }], LimitedBy: next } } });
  expect(decode({ next: 9 })).toEqual(error({ code: "protocol_mismatch" }));
  expect(decode({ next: 10 })).toEqual(error({ code: "protocol_mismatch" }));
  expect(decode({ next: 15 })).toEqual({ ok: true, value: {
    items: [{ ...campaign, Id: "456" }], accountId: "123", potentiallyIncomplete: true, nextOffset: 15,
  } });
});

it("orders Yandex campaign TSV by date then requested campaign ID", () => {
  const command = reportCommandSchema.parse({ ...report, campaignIds: ["456", "9007199254740991"], limit: 12, offset: 24 });
  expect(encodeReport({ command })).toEqual({ params: {
    SelectionCriteria: { DateFrom: "2026-10-01", DateTo: "2026-10-02", Filter: [{ Field: "CampaignId", Operator: "IN", Values: ["456", "9007199254740991"] }] },
    FieldNames: ["Date", "CampaignId", "Impressions", "Clicks", "Cost"], Page: { Limit: 12, Offset: 24 },
    OrderBy: [{ Field: "Date", SortOrder: "ASCENDING" }, { Field: "CampaignId", SortOrder: "ASCENDING" }],
    ReportName: "OM campaign 2026-10-01 2026-10-02", ReportType: "CAMPAIGN_PERFORMANCE_REPORT", DateRangeType: "CUSTOM_DATE", Format: "TSV", IncludeVAT: "NO", IncludeDiscount: "NO",
  } });
});

it("preserves exact Yandex TSV counters when the offset cap prevents continuation", () => {
  const command = reportCommandSchema.parse({ ...report, offset: 1000000, limit: 1 });
  expect(decodeReport({ command, text: tsv.replaceAll("\n", "\r\n"), accountId: "123", currency: "RUB", retrievedAt: now })).toEqual({ ok: true, value: {
    source: "yandex_direct_reports", apiVersion: "v501", accountId: "123", currency: "RUB", retrievedAt: now,
    dateFrom: "2026-10-01", dateTo: "2026-10-02", calendar: "provider", includeVAT: false, moneyUnit: "micros", availability: "reported",
    potentiallyIncomplete: true, nextOffset: null, rows: [{ Date: "2026-10-01", CampaignId: "456", Impressions: "9007199254740993", Clicks: "2", Cost: "12345678901234567890" }],
  } });
});

it("rejects the entire Yandex TSV page when a campaign day repeats", () => {
  let seed = 56;
  const rows = Array.from({ length: 12 }, (_, index) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return { Date: "2026-10-01", CampaignId: String(456 + index), Impressions: String(seed), Clicks: "2", Cost: "33" };
  });
  const command = reportCommandSchema.parse({ ...report, campaignIds: rows.map(row => row.CampaignId) });
  const header = "Date\tCampaignId\tImpressions\tClicks\tCost\n";
  const body = rows.map(row => Object.values(row).join("\t")).join("\n");
  const input = { command, accountId: "123", currency: "RUB", retrievedAt: now };
  const accepted = decodeReport({ ...input, text: header + body });
  expect(accepted.ok && accepted.value.rows).toEqual(rows);
  expect(decodeReport({ ...input, text: header + body + "\n" + Object.values(rows[0]).join("\t") })).toEqual({
    ok: false, error: { code: "protocol_mismatch", message: "Yandex Direct report invalid", retryable: false },
  });
});

function intent(required: { minorUnits: number }) {
  const creativeDigest = "a".repeat(64);
  return { campaign: { name: "Fixture traffic", objective: "traffic", schedule: {
    timezone: "Europe/Moscow", window: { start: Date.parse("2026-11-01T00:00:00+03:00"), end: Date.parse("2026-11-08T00:00:00+03:00") },
  }, audience: { countries: ["RU", "KZ"] }, creativeIds: ["fixture-creative"], creativeDigest },
  target: { accountId: "123", weeklyBudget: { currency: "RUB", minorUnits: required.minorUnits } },
  resolved: { accountId: "123", clientLogin: login, currency: "RUB", currencyExponent: 2, creativeId: "fixture-creative", creativeDigest,
    responsiveAd: { Titles: ["Fixture title"], Texts: ["Fixture copy"], Href: "https://example.test/landing" },
    locations: [{ country: "RU", regionId: 225 }, { country: "KZ", regionId: 159 }] },
  };
}

it("converts Yandex local midnight and weekly budget into exact DRAFT fields", () => {
  let seed = 151;
  for (const minorUnits of [1, ...Array.from({ length: 12 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed + 1;
  })]) {
    const result = translateCampaign(intent({ minorUnits }));
    expect(result.ok && { status: result.value.desiredStatus, campaign: result.value.campaign, regions: result.value.group.RegionIds }).toEqual({
      status: "DRAFT", regions: [159, 225], campaign: { Name: "Fixture traffic", StartDate: "2026-11-01", EndDate: "2026-11-08", TimeZone: "Europe/Moscow",
        UnifiedCampaign: { BiddingStrategy: { Search: { BiddingStrategyType: "WB_MAXIMUM_CLICKS", WbMaximumClicks: { WeeklySpendLimit: minorUnits * 10000 } }, Network: { BiddingStrategyType: "SERVING_OFF" } } },
      },
    });
  }
});

it("rejects Yandex weekly spend one minor unit above the exact micros limit", () => {
  const last = Number(BigInt(Number.MAX_SAFE_INTEGER) / 10000n);
  const accepted = translateCampaign(intent({ minorUnits: last }));
  expect(accepted.ok && accepted.value.campaign.UnifiedCampaign.BiddingStrategy.Search.WbMaximumClicks.WeeklySpendLimit).toBe(last * 10000);
  expect(translateCampaign(intent({ minorUnits: last + 1 }))).toEqual(error({ code: "limit_exceeded" }));
});

it("refuses Yandex DRAFT recovery when the account reports a different currency", async () => {
  const f = fixture();
  const approved = translateCampaign(intent({ minorUnits: 12345 }));
  if (!approved.ok) throw new Error("Could not prepare the approved fixture");
  const row = { ...approved.value.campaign, Id: 456, Status: "DRAFT", State: "OFF", Type: "UNIFIED_CAMPAIGN" };
  const { clientLogin: _clientLogin, ...binding } = configuration;
  let currency = "USD";
  const dependencies: YandexDirectDependencies = { ...f.dependencies, configuration: binding, async fetch(url, init) {
    const { method, params } = JSON.parse(String(init?.body));
    if (init?.method !== "POST" || method !== "get") return new Response(null, { status: 400 });
    if (String(url) === base + "clients") return Response.json({ result: { Clients: [{ ...account, Currency: currency }] } });
    if (String(url) === base + "campaigns" && params.SelectionCriteria?.Ids?.[0] === 456) return Response.json({ result: { Campaigns: [row] } });
    return new Response(null, { status: 404 });
  } };
  const references = { campaign: "456" };
  const input = { context, operationId: "recover-yandex", plan: approved.value, dependencies, references };
  expect(await readCampaignDeployment(input)).toEqual({ ok: true, value: { status: "unknown", references, entityIds: ["456"], hierarchy: [] } });
  currency = "RUB";
  expect(await readCampaignDeployment(input)).toEqual({ ok: true, value: {
    status: "unknown", references, entityIds: ["456"], hierarchy: [{ ...row, Id: "456", accountId: "123" }],
  } });
});

it("redacts Yandex HTTP throttling and permits a subsequent read", async () => {
  const request = encodeCommand({ command: reportCommandSchema.parse(report), clientLogin: login });
  const f = fixture();
  let response = new Response("private Yandex diagnostic", { status: 429 });
  const dependencies: YandexDirectDependencies = { ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method, new Headers(init?.headers).get("Client-Login")]).toEqual([base + "reports", "POST", login]);
    return response;
  } };
  const input = { dependencies, request, token: credential.accessToken };
  expect(await requestYandexRead(input)).toEqual(error({ code: "limit_exceeded" }));
  response = new Response(tsv);
  expect(await requestYandexRead(input)).toEqual({ ok: true, value: tsv });
});

it("requires exact Yandex login and account proof before trusting currency", async () => {
  const f = fixture();
  let representative = "foreign-fixture";
  const dependencies: YandexDirectDependencies = { ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method, new Headers(init?.headers).get("Client-Login")]).toEqual([base + "clients", "POST", login]);
    expect(JSON.parse(String(init?.body))).toEqual({ method: "get", params: { FieldNames: ["ClientId", "Login", "Currency"] } });
    return new Response(`{"result":{"Clients":[{"ClientId":123,"Login":"${representative}","Currency":"KZT"}]}}`);
  } };
  const input = { dependencies, credential, accountId: "123" };
  expect(await verifyAccount(input)).toEqual(error({ code: "forbidden" }));
  representative = login;
  expect(await verifyAccount(input)).toEqual({ ok: true, value: "KZT" });
});

it("stops a pending Yandex transport at its injected deadline", async () => {
  const request = encodeCommand({ command: { kind: "list_accounts", view: "connected", limit: 1, offset: 0 } });
  const f = fixture();
  const started = Promise.withResolvers<AbortSignal>();
  const dependencies: YandexDirectDependencies = { ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method]).toEqual([base + "clients", "POST"]);
    const signal = init!.signal!;
    started.resolve(signal);
    return new Promise<Response>((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("private timeout")), { once: true }));
  } };
  const pending = requestYandexRead({ dependencies, request, token: credential.accessToken });
  const signal = await started.promise;
  f.deadlines[0].controller.abort();
  expect(await pending).toEqual(error({ code: "unavailable" }));
  expect({ aborted: signal.aborted, budget: f.deadlines[0].milliseconds }).toEqual({ aborted: true, budget: 15000 });
});

it("keeps queued Yandex reports unavailable without implicit polling", async () => {
  const request = encodeCommand({ command: reportCommandSchema.parse(report), clientLogin: login });
  const f = fixture();
  const transcript: { url: string; method?: string }[] = [];
  const queued = new Response("private queue details", { status: 202, headers: { retryIn: "3" } });
  const dependencies: YandexDirectDependencies = { ...f.dependencies, async fetch(url, init) {
    transcript.push({ url: String(url), method: init?.method });
    if (String(url) !== base + "reports" || init?.method !== "POST" || queued.bodyUsed) return new Response(null, { status: 400 });
    return queued;
  } };
  expect(await requestYandexRead({ request, token: credential.accessToken, dependencies })).toEqual(error({ code: "unavailable" }));
  expect(transcript).toEqual([{ url: base + "reports", method: "POST" }]);
});

it("labels a header-only Yandex account report as no-data access unconfirmed", () => {
  const command = reportCommandSchema.parse({ kind: "report", view: "account", dateFrom: report.dateFrom, dateTo: report.dateTo });
  expect(decodeReport({ command, text: "Date\tImpressions\tClicks\tCost\n", accountId: "123", currency: "RUB", retrievedAt: now })).toEqual({
    ok: true, value: { source: "yandex_direct_reports", apiVersion: "v501", accountId: "123", currency: "RUB", retrievedAt: now,
      dateFrom: "2026-10-01", dateTo: "2026-10-02", calendar: "provider", includeVAT: false, moneyUnit: "micros",
      availability: "no_data_access_unconfirmed", potentiallyIncomplete: false, nextOffset: null, rows: [] },
  });
});

it("refuses Yandex creation when the approved plan belongs to a different account", async () => {
  const approved = translateCampaign(intent({ minorUnits: 12345 }));
  if (!approved.ok) throw new Error("Could not prepare the approved fixture");
  const f = fixture();
  const { clientLogin: _clientLogin, ...binding } = configuration;
  const dependencies = { ...f.dependencies, configuration: binding,
    credentials: { async access() { throw new Error("foreign plans must not access custody"); } },
    fetch: async () => { throw new Error("foreign plans must not dispatch"); },
  };
  expect(await deployCampaignPaused({ context, operationId: "foreign-yandex", plan: { ...approved.value, accountId: "234" }, dependencies,
    async checkpoint() { throw new Error("foreign plans must not checkpoint"); },
  })).toEqual(error({ code: "conflict" }));
});
