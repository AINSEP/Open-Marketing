import { expect, it } from "vitest";
import type { PluginCapabilityDependencies, PluginToolInvocation } from "@open-marketing/contracts";
import { createHubspotFake, fakeHubspotToken } from "../../../../../development/e2e/fake-services/hubspot.mjs";
import { createTools } from "../src/index.js";

const scope = { ownerId: "owner", workspaceId: "workspace" };
const context = { scope, principal: { kind: "owner" as const, ownerId: "owner" }, correlationId: "correlation", traceId: "trace", runId: "run" };

/** The host broker's pasted-token envelope: the token plus its reconnect hook. */
const hostCredential = { accessToken: fakeHubspotToken, requireReconnect: async () => ({ ok: true as const, value: undefined }) };

function tools() {
  const fake = createHubspotFake();
  const dependencies = { configuration: { scope, connectionId: "connection", pluginDigest: "a".repeat(64) }, fetch: fake.fetch,
    credentials: { async access() { return { ok: true as const, value: hostCredential }; } },
    clock: { now: () => 1791849600000 }, observer: { observe() {} }, wait: async () => ({ ok: true as const, value: undefined }) };
  return createTools(dependencies as unknown as PluginCapabilityDependencies);
}
function call(required: { name: string; input: unknown; accountId?: string | null }): PluginToolInvocation {
  return { context, connection: { connectionId: "connection", accountId: required.accountId ?? null }, name: required.name,
    operationId: "operation", input: required.input, moneyExposure: null, requiredLimit: null };
}

// Root: the token schema was strict, so the host envelope's requireReconnect hook made every call "unauthenticated".
it("accepts the host credential envelope, not only a bare token", async () => {
  const listed = await tools().invoke(call({ name: "deals_list", input: { kind: "deals_list", limit: 1 } }));
  expect(listed).toMatchObject({ ok: true, value: { records: [{ id: "102" }] } });
});

// Root: accounts_discover required { kind } while om_account_bind calls discovery with { accountId }, so a HubSpot portal could never be bound.
it("answers the host's account-binding discovery call with the portal", async () => {
  const bound = await tools().invoke(call({ name: "accounts_discover", input: { accountId: "4242" } }));
  expect(bound).toEqual({ ok: true, value: { accounts: [{ accountId: "4242" }], hasMore: false } });
  const listed = await tools().invoke(call({ name: "accounts_discover", input: {} }));
  expect(listed).toEqual({ ok: true, value: { accounts: [{ accountId: "4242" }], hasMore: false } });
});

it("keeps unknown discovery keys and other tools' inputs fail-closed", async () => {
  expect(await tools().invoke(call({ name: "accounts_discover", input: { portal: "4242" } }))).toMatchObject({ ok: false, error: { code: "invalid_input" } });
  const listed = await tools().invoke(call({ name: "contacts_list", input: { kind: "contacts_list", limit: 1 } }));
  expect(listed).toMatchObject({ ok: true, value: { records: [{ id: "100" }], nextCursor: "100" } });
});
