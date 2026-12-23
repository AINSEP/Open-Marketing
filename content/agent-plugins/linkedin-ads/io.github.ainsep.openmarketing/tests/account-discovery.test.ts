import { expect, it } from "vitest";
import { createTools } from "../src/transport.js";

const scope = { ownerId: "owner", workspaceId: "workspace" };
const context = { scope, principal: { kind: "owner" as const, ownerId: "owner" }, traceId: "trace", correlationId: "correlation" };
const connection = { connectionId: "connection", accountId: null };
const call = { context, connection, name: "accounts_discover", operationId: "op-1", input: {}, moneyExposure: null, requiredLimit: null };

it("lists accounts with one search before any account is linked", async () => {
  const fetched: string[] = [];
  const tools = createTools({ configuration: { scope, ...connection, pluginDigest: "a".repeat(64), settings: {} },
    credentials: { access: async () => ({ ok: true as const, value: { accessToken: "fixture-only", expiresAt: 4102444800000 } }) },
    clock: { now: () => 1 }, observer: { observe() {} }, wait: async () => ({ ok: true as const, value: undefined }),
    fetch: (async (url: string | URL | Request) => { fetched.push(String(url)); return Response.json({ elements: [{ id: 123, name: "Fixture account" }] }); }) as typeof fetch });
  expect(await tools.invoke(call)).toEqual({ ok: true, value: { accounts: [{ accountId: "123", label: "Fixture account" }], hasMore: false } });
  expect(fetched).toEqual(["https://api.linkedin.com/rest/adAccounts?q=search&pageSize=100"]);
});
