import type { ObserverEvent, Outcome } from "@open-marketing/contracts";
import { createHubspotFake, fakeHubspotToken } from "../../../../../development/e2e/fake-services/hubspot.mjs";
import { createHubspotAdapter } from "../src/index.js";
import type { HubspotCommand, HubspotDependencies, HubspotGatewayPort, HubspotInvocation } from "../src/index.js";

export function invocation(required: { command: HubspotCommand }): HubspotInvocation {
  return { context: { scope: { ownerId: "owner", workspaceId: "workspace" }, principal: { kind: "owner", ownerId: "owner" }, correlationId: "correlation", traceId: "trace", runId: "run" },
    operationId: "operation", command: required.command };
}
export function denial(): Outcome<never> { return { ok: false, error: { code: "forbidden", message: "Fixture denied", retryable: false } }; }
/** Fake HubSpot behind the injected fetch; the gateway double records each barrier crossing. */
export function fixture(required: { token?: string; gateway?: HubspotGatewayPort } = {}) {
  const fake = createHubspotFake();
  const gated: Parameters<HubspotGatewayPort["dispatch"]>[0][] = [];
  const observations: ObserverEvent[] = [];
  const state = { allow: true };
  const gateway: HubspotGatewayPort = required.gateway ?? { async dispatch(input) { gated.push(input); return state.allow ? input.execute() : denial(); } };
  const dependencies: HubspotDependencies = {
    configuration: { scope: invocation({ command: { kind: "deals_list", limit: 1 } }).context.scope, connectionId: "connection", pluginDigest: "a".repeat(64), bindingId: "binding" },
    gateway, credentials: { async access() { return { ok: true, value: { accessToken: required.token ?? fakeHubspotToken } }; } },
    fetch: fake.fetch, now: () => 1791849600000, deadline: () => new AbortController().signal, observer: { observe(event) { observations.push(event); } },
  };
  return { adapter: createHubspotAdapter(dependencies), dependencies, fake, gated, observations, state };
}
