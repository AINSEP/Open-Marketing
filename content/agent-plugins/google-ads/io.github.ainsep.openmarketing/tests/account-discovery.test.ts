import assert from "node:assert/strict";
import { test } from "node:test";
import { createTools } from "../src/hosted.ts";

const scope = { ownerId: "owner-1", workspaceId: "workspace-1" };
const context = { scope, principal: { kind: "owner" as const, ownerId: "owner-1" }, traceId: "trace-1", correlationId: "correlation-1" };
const connection = { connectionId: "google-1", accountId: null };
const dependencies = (fetched: string[]) => ({
  configuration: { scope, ...connection, pluginDigest: "a".repeat(64), settings: {} },
  credentials: { access: async () => ({ ok: true as const, value: { accessToken: "fixture-only", secrets: { developerToken: "a".repeat(22) }, expiresAt: 4102444800000 } }) },
  clock: { now: () => 1 }, observer: { observe() {} }, wait: async () => ({ ok: true as const, value: undefined }),
  fetch: (async (url: string | URL | Request) => { fetched.push(String(url)); return Response.json({ resourceNames: ["customers/1234567890"] }); }) as typeof fetch,
});
const call = { context, connection, name: "accounts_discover", operationId: "op-1", input: {}, moneyExposure: null, requiredLimit: null };

test("discovers accounts with one read before any account is linked", async () => {
  const fetched: string[] = [];
  const result = await createTools(dependencies(fetched)).invoke(call);
  assert.deepEqual(result, { ok: true, value: { accounts: [{ accountId: "1234567890", label: "1234567890" }], hasMore: false } });
  assert.deepEqual(fetched, ["https://googleads.googleapis.com/v26/customers:listAccessibleCustomers"]);
});

test("refuses a foreign connection before any read", async () => {
  const fetched: string[] = [];
  const result = await createTools(dependencies(fetched)).invoke({ ...call, connection: { connectionId: "other", accountId: null } });
  assert.equal(result.ok, false);
  assert.deepEqual(fetched, []);
});
