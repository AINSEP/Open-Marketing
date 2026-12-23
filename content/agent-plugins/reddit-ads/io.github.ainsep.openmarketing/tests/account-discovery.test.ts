import { expect, it } from "vitest";
import { createTools } from "../src/index.js";

const scope = { ownerId: "owner", workspaceId: "workspace" };
const context = { scope, principal: { kind: "owner" as const, ownerId: "owner" }, traceId: "trace", correlationId: "correlation" };
const connection = { connectionId: "connection", accountId: null };
const call = { context, connection, name: "accounts_discover", operationId: "op-1", input: { accountId: "a2_fixture" }, moneyExposure: null, requiredLimit: null };

it("proves the named account with one read before any account is linked", async () => {
  const fetched: string[] = [];
  const tools = createTools({ configuration: { scope, ...connection, pluginDigest: "a".repeat(64), settings: {} },
    credentials: {
    // Like the host: no credential for an account that is not bound yet.
    access: async (input: { accountId?: string | null }) => input.accountId == null ? ({ ok: true as const, value: { accessToken: "fixture-only", expiresAt: 4102444800000 } }) : { ok: false as const, error: { code: "forbidden" as const, message: "Plugin credential account mismatch", retryable: false } } },
    clock: { now: () => 1 }, observer: { observe() {} }, wait: async () => ({ ok: true as const, value: undefined }),
    fetch: (async (url: string | URL | Request) => { fetched.push(String(url)); return Response.json({ data: { id: "a2_fixture", name: "Fixture account", currency: "USD" } }); }) as typeof fetch });
  expect(await tools.invoke(call)).toEqual({ ok: true, value: { accounts: [{ accountId: "a2_fixture", label: "Fixture account" }], hasMore: false } });
  expect(fetched).toEqual(["https://ads-api.reddit.com/api/v3/ad_accounts/a2_fixture"]);
});
