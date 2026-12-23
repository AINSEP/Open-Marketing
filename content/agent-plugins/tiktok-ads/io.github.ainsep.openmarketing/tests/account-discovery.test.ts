import { expect, it } from "vitest";
import { createTools } from "../src/adapter.js";

const scope = { ownerId: "owner", workspaceId: "workspace" };
const context = { scope, principal: { kind: "owner" as const, ownerId: "owner" }, traceId: "trace", correlationId: "correlation" };
const connection = { connectionId: "connection", accountId: null };
const call = { context, connection, name: "accounts_discover", operationId: "op-1", input: {}, moneyExposure: null, requiredLimit: null };
const dependencies = ({ fetched }: { fetched: string[] }) => ({
  configuration: { scope, ...connection, pluginDigest: "a".repeat(64), settings: {} },
  credentials: {
    // Like the host: no credential for an account that is not bound yet.
    access: async (input: { accountId?: string | null }) => input.accountId == null ? ({ ok: true as const, value: { accessToken: "fixture-only", expiresAt: 4102444800000 } }) : { ok: false as const, error: { code: "forbidden" as const, message: "Plugin credential account mismatch", retryable: false } } },
  clock: { now: () => 1 }, observer: { observe() {} }, wait: async () => ({ ok: true as const, value: undefined }),
  fetch: (async (url: string | URL | Request) => { fetched.push(String(url)); return Response.json({ code: 0, data: { list: [{ advertiser_id: "123", name: "Fixture advertiser", currency: "USD", timezone: "Etc/UTC" }] } }); }) as typeof fetch,
});

it("proves a named advertiser with one read before any account is linked", async () => {
  const fetched: string[] = [];
  const result = await createTools(dependencies({ fetched })).invoke({ ...call, input: { accountId: "123" } });
  expect(result).toEqual({ ok: true, value: { accounts: [{ accountId: "123", label: "Fixture advertiser" }], hasMore: false } });
  expect(fetched).toEqual(["https://business-api.tiktok.com/open_api/v1.3/advertiser/info/?advertiser_ids=%5B%22123%22%5D"]);
});

it("asks for the advertiser ID without reading anything", async () => {
  const fetched: string[] = [];
  const result = await createTools(dependencies({ fetched })).invoke(call);
  expect(result).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  expect(fetched).toEqual([]);
});
