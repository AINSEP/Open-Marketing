import { expect, it } from "vitest";
import { commandSchema, encodeKakaoCommand } from "../src/commands.js";
import type { KakaoCredentialPort } from "../src/ports.js";
import { decodeKakaoReport, reportBeforeToday, reportCommandSchema } from "../src/reporting.js";
import { checkCredential, createKakaoAdsAdapter, requestKakaoRead } from "../src/transport.js";
import { campaigns, fixture, invocation, now, pendingBody, report, reportCommand } from "./fixtures.js";

const base = "https://apis.moment.kakao.com/openapi/v4/";
const reportInput = { accountId: "123", start: "20261001", end: "20261002", retrievedAt: now };
const malformedReport = { ok: false, error: { code: "protocol_mismatch", message: "Kakao report invalid", retryable: false } };
const campaignInput = invocation({ command: { kind: "list_campaigns", config: "OFF" } });
const campaignOutcome = { ok: true, value: { operationId: "operation", data: { content: [{ id: "456", name: "Fixture campaign", config: "OFF" }] } } };

it("encodes Kakao discovery pages independently of the configured account", () => {
  let seed = 129;
  for (const page of [undefined, 0, 1000000, ...Array.from({ length: 20 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed % 1000001;
  })]) {
    const command = commandSchema.parse({ kind: "list_accounts", page });
    expect(encodeKakaoCommand({ command, accountId: "123" })).toEqual({ url: base + `adAccounts/pages?page=${page ?? 0}&size=10`, accountId: null });
  }
});

it("encodes Kakao account reports with the bound account and BASIC daily metrics", () => {
  expect(encodeKakaoCommand({ command: reportCommand, accountId: "123" })).toEqual({
    url: base + "adAccounts/report?adAccountId=123&start=20261001&end=20261001&timeUnit=DAY&level=AD_ACCOUNT&metricsGroup=BASIC", accountId: "123",
  });
});

it("encodes Kakao campaign configuration only when supplied", () => {
  for (const config of ["ON", "OFF", undefined] as const) {
    const command = commandSchema.parse({ kind: "list_campaigns", config });
    expect(encodeKakaoCommand({ command, accountId: "123" })).toEqual({
      url: base + "campaigns" + (config === undefined ? "" : `?config=${config}`), accountId: "123",
    });
  }
});

it("rejects duplicate Kakao days spelled in different vendor formats", () => {
  const original = report.data[0];
  const duplicate = { ...original, start: "20261001", end: "20261001" };
  expect(decodeKakaoReport({ ...reportInput, input: { code: 200, data: [original, duplicate] } })).toEqual(malformedReport);
});

it("accepts empty Kakao ranges and rejects populated multi-day rows", () => {
  const empty = { start: "20261001", end: "2026-10-02", dimensions: {}, metrics: {} };
  expect(decodeKakaoReport({ ...reportInput, input: { code: 200, data: [empty] } })).toEqual({
    ok: true, value: { source: "kakao-moment-v4", metricsGroup: "BASIC", retrievedAt: now, rows: [empty] },
  });
  const populated = { ...empty, dimensions: { ad_account_id: "123" }, metrics: { imp: 1 } };
  expect(decodeKakaoReport({ ...reportInput, input: { code: 200, data: [populated] } })).toEqual(malformedReport);
});

it("bounds Kakao dates to 31 inclusive Gregorian days", () => {
  const dayLength = 86400000;
  let seed = 701;
  const cal = ({ time }: { time: number }) => new Date(time).toISOString().slice(0, 10).replaceAll("-", "");
  for (const time of [Date.UTC(2024, 1, 29), Date.UTC(2025, 11, 31), ...Array.from({ length: 24 }, () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Date.UTC(2024, 0, 1) + (seed % 1096) * dayLength;
  })]) {
    const accepted = { kind: "report", start: cal({ time }), end: cal({ time: time + 30 * dayLength }) };
    expect(reportCommandSchema.parse(accepted)).toEqual(accepted);
    expect(reportCommandSchema.safeParse({ ...accepted, end: cal({ time: time + 31 * dayLength }) }).success).toBe(false);
    expect(reportCommandSchema.safeParse({ ...accepted, end: cal({ time: time - dayLength }) }).success).toBe(false);
  }
  expect(reportCommandSchema.safeParse({ kind: "report", start: "20260229", end: "20260301" }).success).toBe(false);
});

it("switches the Kakao reporting day at 15:00 UTC", () => {
  const boundary = Date.parse("2026-10-01T15:00:00.000Z");
  expect(reportBeforeToday({ end: "20261001", now: boundary - 1 })).toBe(false);
  expect(reportBeforeToday({ end: "20261001", now: boundary })).toBe(true);
});

it("maps Kakao business throttle code and allows an explicit second read", async () => {
  const f = fixture();
  let response = Response.json({ code: -10, message: "private vendor detail" }, { status: 400 });
  const adapter = createKakaoAdsAdapter({ ...f.dependencies, async fetch(url, init) {
    expect(String(url)).toBe(base + "campaigns?config=OFF");
    expect(new Headers(init?.headers).get("adAccountId")).toBe("123");
    return response;
  } });
  expect(await adapter.invoke(campaignInput)).toEqual({
    ok: false, error: { code: "limit_exceeded", message: "Kakao request limit_exceeded", retryable: false },
  });
  response = Response.json(campaigns);
  expect(await adapter.invoke(campaignInput)).toEqual(campaignOutcome);
});

it("preserves credential expiry at the exact Kakao clock boundary", () => {
  expect(checkCredential({ input: { accessToken: "business-token", expiresAt: now }, now })).toEqual({
    ok: false, error: { code: "expired", message: "Kakao request expired", retryable: false },
  });
  expect(checkCredential({ input: { accessToken: "business-token" }, now })).toEqual({ ok: true, value: "business-token" });
});

// Regression: Malformed UTF-8 in a Kakao success payload returns a protocol mismatch.
it("rejects malformed UTF-8 in a Kakao success payload", async () => {
  const request = { url: base + "campaigns?config=OFF", accountId: "123" };
  const bytes = Buffer.concat([Buffer.from('{"content":[{"id":456,"name":"'), Buffer.from([0xff]), Buffer.from('","config":"OFF"}]}')]);
  const result = await requestKakaoRead({ request, token: "fixture-token", dependencies: { async fetch(url, init) {
    if (String(url) !== request.url || init?.method !== "GET") return new Response(null, { status: 404 });
    return new Response(bytes);
  } } });
  expect(result).toEqual({ ok: false, error: { code: "protocol_mismatch", message: "Kakao request protocol_mismatch", retryable: false } });
});

it("uses the configured account when resolving Kakao custody", async () => {
  const f = fixture();
  const credentials: KakaoCredentialPort = { async access(input) {
    expect(input).toEqual({ connectionId: "connection", accountId: "123" });
    return { ok: true, value: { accessToken: "bound-kakao-token" } };
  } };
  const adapter = createKakaoAdsAdapter({ ...f.dependencies, credentials, async fetch(url, init) {
    expect(String(url)).toBe(base + "campaigns?config=OFF");
    expect(new Headers(init?.headers).get("Authorization")).toBe("Bearer bound-kakao-token");
    return Response.json(campaigns);
  } });
  expect(await adapter.invoke(campaignInput)).toEqual(campaignOutcome);
});

it("ends Kakao reads on the injected deadline during the response body", async () => {
  const pending = pendingBody();
  const f = fixture();
  const request = { url: base + "campaigns?config=OFF", accountId: "123" };
  const result = requestKakaoRead({ request, token: "fixture-token", dependencies: { ...f.dependencies, async fetch(url, init) {
    expect([String(url), init?.method]).toEqual([request.url, "GET"]);
    return pending.response({ signal: init!.signal! });
  } } });
  const { body } = await pending.started;
  f.deadlines[0].controller.abort();
  expect(await result).toEqual({ ok: false, error: { code: "unavailable", message: "Kakao request unavailable", retryable: false } });
  expect({ locked: body.locked, budget: f.deadlines[0].timeoutMs }).toEqual({ locked: false, budget: 15000 });
});

it("refuses a Kakao report containing a foreign account", () => {
  const first = report.data[0];
  const foreign = { ...first, start: "2026-10-02", end: "2026-10-02", dimensions: { ad_account_id: "456" } };
  expect(decodeKakaoReport({ ...reportInput, input: { code: 200, data: [first, foreign] } })).toEqual({
    ok: false, error: { code: "forbidden", message: "Kakao report account mismatch", retryable: false },
  });
});

it("retains the original Kakao command when the input changes during custody", async () => {
  const f = fixture();
  const started = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const credentials: KakaoCredentialPort = { async access(input) {
    expect(input).toEqual({ connectionId: "connection", accountId: "123" });
    started.resolve();
    await release.promise;
    return { ok: true, value: { accessToken: "fixture-token" } };
  } };
  const adapter = createKakaoAdsAdapter({ ...f.dependencies, credentials, async fetch(url, init) {
    if (String(url) !== base + "campaigns?config=OFF" || init?.method !== "GET") return new Response(null, { status: 404 });
    return Response.json(campaigns);
  } });
  const command = { kind: "list_campaigns" as const, config: "OFF" as "ON" | "OFF" };
  const task = adapter.invoke(invocation({ command }));
  await started.promise;
  command.config = "ON";
  release.resolve();
  expect(await task).toEqual(campaignOutcome);
});
