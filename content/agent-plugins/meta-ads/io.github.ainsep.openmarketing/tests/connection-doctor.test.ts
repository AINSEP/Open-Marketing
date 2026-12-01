import { describe, expect, it } from "vitest";
import { checkConnection, checkInstagramLink, checkPayment, pausedAdScopes, paymentFix, instagramFix, appLiveFix } from "../src/connection-doctor.js";
import type { InstagramGraphCall } from "../src/instagram-post.js";
import { failure } from "../src/boundary.js";

const now = 1790000000000;
const validToken = { data: { is_valid: true, expires_at: 0, scopes: [...pausedAdScopes], access_token: "secret-token" } };
/** One call-shaped port double varies independent read faults without any vendor egress. */
function fixture(required: { token?: unknown; account?: unknown; page?: unknown; pages?: unknown; refused?: string } = {}) {
  const calls: Parameters<InstagramGraphCall>[0][] = [];
  const call: InstagramGraphCall = async input => {
    calls.push(input);
    if (input.path === required.refused) return failure({ code: "forbidden", message: "RAW VENDOR secret-token billing-123" });
    const responses: Record<string, unknown> = { debug_token: required.token ?? validToken,
      act_123: required.account ?? { account_status: 1, funding_source: "billing-123" },
      "me/accounts": required.pages ?? { data: [{ id: "456" }] },
      "456": required.page ?? { id: "456", instagram_business_account: { id: "789" }, access_token: "secret-token" } };
    return { ok: true, value: responses[input.path] };
  };
  return { call, calls };
}
async function report(required: Parameters<typeof fixture>[0] = {}) {
  const f = fixture(required);
  const result = await checkConnection({ call: f.call, accountId: "123", now });
  if (!result.ok) throw new Error("Expected complete checklist");
  return { checks: result.value.checks, calls: f.calls };
}

describe("stateless setup checklist", () => {
  it("returns all seven checks with four GETs and no billing/token/vendor data", async () => {
    const result = await report();
    expect(result.checks.map(check => [check.id, check.status])).toEqual([
      ["token", "pass"], ["permissions", "pass"], ["account", "pass"], ["payment", "pass"], ["page", "pass"], ["instagram", "pass"], ["app_live", "unknown"],
    ]);
    expect(result.calls).toHaveLength(4);
    expect(result.calls.every(call => call.method === "GET")).toBe(true);
    expect(result.calls).toContainEqual({ method: "GET", path: "act_123", parameters: { fields: "account_status,funding_source" } });
    expect(JSON.stringify(result.checks)).not.toMatch(/secret-token|billing-123|RAW VENDOR|access_token/);
    expect(result.checks.every(check => check.fix.length <= 200)).toBe(true);
    expect(result.checks.at(-1)?.fix).toBe(appLiveFix);
  });
  it.each([
    { status: "pass", account: { account_status: 1 }, fix: "" },
    { status: "blocked", account: { account_status: 2 }, fix: "Review the disabled ad account in Meta Account Quality" },
    { status: "unknown", account: {}, fix: "Check the ad account status in Meta Business Settings" },
    { status: "unknown", account: { account_status: "2" }, fix: "Check the ad account status in Meta Business Settings" },
    { status: "unknown", account: { account_status: 3 }, fix: "Check the ad account status in Meta Business Settings" },
  ])("reports account $status for $account independently of payment", async ({ account, status, fix }) => {
    const { checks, calls } = await report({ account: { ...account, funding_source: "billing-123" } });
    expect(checks).toContainEqual({ id: "account", status, fix });
    expect(checks).toContainEqual({ id: "payment", status: "pass", fix: "" });
    expect(calls).toHaveLength(4);
  });
  it.each([
    { data: { ...validToken.data, is_valid: false } },
    { data: { ...validToken.data, expires_at: now / 1000 - 1 } },
    { data: { ...validToken.data, data_access_expires_at: now / 1000 } },
  ])("blocks invalid/expired tokens while returning other checks", async token => {
    expect((await report({ token })).checks).toContainEqual(expect.objectContaining({ id: "token", status: "blocked" }));
  });
  it("blocks missing scopes without returning debug output", async () => {
    const { checks } = await report({ token: { data: { is_valid: true, scopes: ["ads_read"] } } });
    expect(checks).toContainEqual(expect.objectContaining({ id: "permissions", status: "blocked", fix: expect.stringContaining("ads_management") }));
  });
  it.each(["debug_token", "act_123", "me/accounts", "456"])("reports unknown when %s is refused and never leaks the error", async refused => {
    const { checks } = await report({ refused });
    expect(checks.some(check => check.status === "unknown" && check.id !== "app_live")).toBe(true);
    expect(JSON.stringify(checks)).not.toMatch(/secret-token|RAW VENDOR|billing-123/);
  });
  it.each([{}, { funding_source: null }, { funding_source: "0" }])("blocks absent payment: %j", async account => {
    expect((await report({ account })).checks).toContainEqual({ id: "payment", status: "blocked", fix: paymentFix });
  });
  it("treats malformed payment evidence as unknown", () => {
    expect(checkPayment({ input: { funding_source: { private: "billing" } } }).status).toBe("unknown");
  });
  it("retains active account evidence when payment is malformed", async () => {
    const { checks } = await report({ account: { account_status: 1, funding_source: { private: "billing-123" } } });
    expect(checks).toContainEqual({ id: "account", status: "pass", fix: "" });
    expect(checks).toContainEqual({ id: "payment", status: "unknown", fix: "Check the payment method in Meta Billing" });
  });
  it.each([{ data: [] }, { data: [{ id: "456" }, { id: "789" }] }, { data: [{ id: "456" }], paging: { next: "secret-token" } }])("blocks missing/ambiguous/truncated Pages without paging", async pages => {
    const { checks, calls } = await report({ pages });
    expect(checks).toContainEqual(expect.objectContaining({ id: "page", status: "blocked" }));
    expect(calls).toHaveLength(3);
  });
  it("blocks missing Instagram link", async () => {
    expect((await report({ page: { id: "456", instagram_business_account: null } })).checks).toContainEqual({ id: "instagram", status: "blocked", fix: instagramFix });
  });
  it("rejects a selected identity that differs from the Page link", () => {
    expect(checkInstagramLink({ input: { id: "456", instagram_business_account: { id: "789" } }, expectedId: "999" })).toEqual({ check: { id: "instagram", status: "blocked", fix: instagramFix } });
  });
  it("reports malformed Instagram evidence as unknown and wrong Page as blocked", async () => {
    expect(checkInstagramLink({ input: { id: "456", instagram_business_account: "wrong" } }).check.status).toBe("unknown");
    expect((await report({ page: { id: "999" } })).checks).toContainEqual(expect.objectContaining({ id: "page", status: "blocked" }));
  });
  it("an explicit Page saves one read and check again reads fresh facts", async () => {
    const f = fixture();
    for (let attempt = 0; attempt < 2; attempt++) await checkConnection({ call: f.call, accountId: "123", pageId: "456", now });
    expect(f.calls).toHaveLength(6);
    expect(f.calls.some(call => call.path === "me/accounts")).toBe(false);
  });
});
