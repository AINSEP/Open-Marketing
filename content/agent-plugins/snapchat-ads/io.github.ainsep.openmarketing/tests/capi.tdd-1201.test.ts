import { expect, it } from "vitest";
import { createSnapchatCapiBackend } from "../src/capi.js";
import type { SnapchatCapiDependencies, SnapchatCapiRequest } from "../src/ports.js";

const accountId = "11111111-1111-1111-1111-111111111111";
const campaignId = "33333333-3333-3333-3333-333333333333";
const scope = { ownerId: "owner", workspaceId: "workspace" };
const configuration = { scope, accountId, connectionId: "connection", currency: "USD", timezone: "America/Los_Angeles", apiVersion: "v1" as const, pluginDigest: "a".repeat(64) };
const now = 1790812800000;
const request: SnapchatCapiRequest = {
  context: { scope, serviceId: "measure", correlationId: "correlation", traceId: "trace" }, deliveryId: "delivery",
  event: { eventId: "event", definitionId: "offline-signup", subjectId: "subject", occurredAt: now - 1000,
    destination: "snapchat-offline", purpose: "measurement", identifiers: { email: "b".repeat(64) }, identifierDigests: { email: "c".repeat(64) } },
  grant: { kind: "measurement", grantId: "grant", scope, connectionId: "connection", accountId, definitionIds: ["offline-signup"],
    destination: "snapchat-offline", purpose: "measurement", payloadSchema: "offline-v1", payloadVersion: 1, expiresAt: now + 10000, revoked: false },
};
function backend({ pixelAccountId }: { pixelAccountId: string }) {
  const credentialRequests: unknown[] = [];
  const dependencies: SnapchatCapiDependencies = {
    configuration: { ...configuration, mode: "production-server", pixelId: campaignId, pixelAccountId,
      destination: "snapchat-offline", purpose: "measurement", payloadSchema: "offline-v1",
      definition: { id: "offline-signup", actionSource: "OFFLINE", eventName: "SIGN_UP" },
    },
    clock: { now: () => now }, observer: { observe() {} },
    credentials: { async access(input) {
      credentialRequests.push(input);
      return { ok: true, value: { accessToken: "fixture-token" } };
    } },
    authority: { async dispatch() { throw new Error("Unexpected offline dispatch"); } },
    fetch: async () => { throw new Error("Unexpected Snapchat conversion request"); },
  };
  return { conversion: createSnapchatCapiBackend(dependencies), credentialRequests };
}

it("refuses an offline event if the Pixel belongs to another account", async () => {
  const { conversion, credentialRequests } = backend({ pixelAccountId: campaignId });
  expect(await conversion.deliver(request)).toEqual({
    ok: false, error: { code: "forbidden", message: "Snapchat request forbidden", retryable: false },
  });
  expect(credentialRequests).toEqual([]);
});

it("returns unknown during reconciliation without obtaining a Pixel token", async () => {
  const { conversion, credentialRequests } = backend({ pixelAccountId: accountId });
  expect(await conversion.reconcile(request)).toEqual({ ok: true, value: { status: "unknown" } });
  expect(credentialRequests).toEqual([]);
});
