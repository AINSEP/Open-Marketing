import assert from "node:assert/strict";
import { test } from "node:test";
import { createTools } from "../src/hosted.ts";

const scope = { ownerId: "owner-1", workspaceId: "workspace-1" };
const context = { scope, principal: { kind: "owner" as const, ownerId: "owner-1" }, traceId: "trace-1", correlationId: "correlation-1" };
const connection = { connectionId: "google-1", accountId: null };
const dependencies = ({ fetched }: { fetched: string[] }) => ({
  configuration: { scope, ...connection, pluginDigest: "a".repeat(64), settings: {} },
  credentials: { access: async () => ({ ok: true as const, value: { accessToken: "fixture-only", secrets: { developerToken: "a".repeat(22) }, expiresAt: 4102444800000 } }) },
  clock: { now: () => 1 }, observer: { observe() {} }, wait: async () => ({ ok: true as const, value: undefined }),
  fetch: (async (url: string | URL | Request) => { fetched.push(String(url)); return String(url).endsWith("googleAds:search")
    ? new Response("{}", { status: 403 }) : Response.json({ resourceNames: ["customers/1234567890"] }); }) as typeof fetch,
});
const call = { context, connection, name: "accounts_discover", operationId: "op-1", input: {}, moneyExposure: null, requiredLimit: null };

test("lists an account by its ID when its name cannot be read", async () => {
  const fetched: string[] = [];
  const result = await createTools(dependencies({ fetched })).invoke(call);
  assert.deepEqual(result, { ok: true, value: { accounts: [{ accountId: "1234567890", label: "1234567890" }], hasMore: false } });
  assert.deepEqual(fetched, ["https://googleads.googleapis.com/v26/customers:listAccessibleCustomers",
    "https://googleads.googleapis.com/v26/customers/1234567890/googleAds:search"]);
});

test("refuses a foreign connection before any read", async () => {
  const fetched: string[] = [];
  const result = await createTools(dependencies({ fetched })).invoke({ ...call, connection: { connectionId: "other", accountId: null } });
  assert.equal(result.ok, false);
  assert.deepEqual(fetched, []);
});

type Row = { id: string; descriptiveName?: string; manager?: boolean };
/** Made-up accounts: each directly reachable one answers with itself and its clients; null refuses the read. */
function hierarchy({ accounts }: { accounts: Record<string, Row[] | null> }, { seen = [] }: { seen?: (string | null)[] } = {}) {
  const reply = (async (url: string | URL | Request, init?: RequestInit) => {
    const root = /customers\/([0-9]{10})\/googleAds/.exec(String(url))?.[1];
    if (!root) return Response.json({ resourceNames: Object.keys(accounts).map(id => "customers/" + id) });
    seen.push(new Headers(init?.headers).get("login-customer-id"));
    const rows = accounts[root];
    return rows ? Response.json({ results: rows.map(customerClient => ({ customerClient })) }) : new Response("{}", { status: 403 });
  }) as typeof fetch;
  return { ...dependencies({ fetched: [] }), fetch: reply };
}
const manager = [{ id: "1111111111", descriptiveName: "Sample Agency", manager: true }, { id: "2222222222", descriptiveName: "Sample Shop" },
  { id: "3333333333", descriptiveName: "Sample Shop" }];

test("lists a manager's clients, marks the manager and tells equal names apart", async () => {
  const seen: (string | null)[] = [];
  const result = await createTools(hierarchy({ accounts: { "1111111111": manager, "4444444444": null } }, { seen })).invoke(call);
  assert.deepEqual(result.ok && (result.value as { accounts: unknown }).accounts, [
    { accountId: "4444444444", label: "4444444444" },
    { accountId: "2222222222", label: "Sample Shop, 2222222222 (through manager 1111111111)", loginAccountId: "1111111111" },
    { accountId: "3333333333", label: "Sample Shop, 3333333333 (through manager 1111111111)", loginAccountId: "1111111111" },
    { accountId: "1111111111", label: "Sample Agency (manager account, has no campaigns)" },
  ]);
  assert.deepEqual(seen, ["1111111111", "4444444444"]);
});

test("finds one client reached through a manager", async () => {
  const result = await createTools(hierarchy({ accounts: { "1111111111": manager } })).invoke({ ...call, input: { accountId: "2222222222" } });
  assert.deepEqual(result.ok && (result.value as { accounts: unknown }).accounts,
    [{ accountId: "2222222222", label: "Sample Shop, 2222222222 (through manager 1111111111)", loginAccountId: "1111111111" }]);
});

test("reads names for ten accounts at most and says the list is shortened", async () => {
  const ids = Array.from({ length: 12 }, (_, index) => String(5000000000 + index));
  const seen: (string | null)[] = [];
  const result = await createTools(hierarchy({ accounts: Object.fromEntries(ids.map(id => [id, null])) }, { seen })).invoke(call);
  assert.equal(seen.length, 10);
  assert.equal(result.ok && (result.value as { hasMore: boolean }).hasMore, true);
});
