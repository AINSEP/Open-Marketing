import assert from "node:assert/strict";
import { test } from "node:test";
import { createConversionDelivery, mapConversion } from "../src/conversions.ts";
import { fixtureBinding, fixtureContext, fixtureTime } from "../src/fixture.ts";

type Dependencies = Parameters<typeof createConversionDelivery>[0];
type Conversion = Parameters<ReturnType<typeof createConversionDelivery>["deliver"]>[0];
const config = { scope: fixtureBinding.scope, connectionId: fixtureBinding.connectionId, accountId: fixtureBinding.customerId,
  pluginDigest: fixtureBinding.pluginDigest, settings: { loginCustomerId: "9876543210", conversionConfiguration: { actionIds: { won: "602" } } } };
const context = { scope: fixtureBinding.scope, serviceId: "measure-worker", correlationId: fixtureContext.correlationId, traceId: fixtureContext.traceId };
const email = "a".repeat(64);
const phone = "b".repeat(64);
const event: Conversion["event"] = {
  eventId: "won-fixture-event", definitionId: "won", subjectId: "fixture-subject", occurredAt: fixtureTime - 1000,
  destination: "google-ads", purpose: "measurement", identifierDigests: { email }, identifiers: { email, phone, gclid: "test-click", fbc: "irrelevant" },
  value: { currency: "KWD", minorUnits: 1175 }, orderRef: "private-reference",
};
const conversion: Conversion = { context, event, deliveryId: "fixture-delivery",
  grant: { kind: "measurement", grantId: "grant-fixture", scope: config.scope, connectionId: config.connectionId, accountId: config.accountId,
    definitionIds: [event.definitionId], destination: event.destination, purpose: event.purpose, payloadSchema: "om.conversion.v1",
    payloadVersion: 1, expiresAt: fixtureTime + 60000, revoked: false } };
const endpoint = "https://datamanager.googleapis.com/v1/events:ingest";
const payload = {
  destinations: [{
    operatingAccount: { accountType: "GOOGLE_ADS", accountId: config.accountId },
    productDestinationId: "602", loginAccount: { accountType: "GOOGLE_ADS", accountId: "9876543210" },
  }],
  events: [{
    transactionId: "won-fixture-event", eventTimestamp: "2026-10-12T11:59:59.000Z", eventSource: "WEB",
    consent: { adUserData: "CONSENT_GRANTED" }, conversionValue: 1.175, currency: "KWD",
    adIdentifiers: { gclid: "test-click" }, userData: { userIdentifiers: [{ emailAddress: email }, { phoneNumber: phone }] },
  }],
  encoding: "HEX", validateOnly: false,
};
const unknown = { ok: true, value: { status: "unknown" } };
const delivered = { ok: true, value: { status: "delivered", receiptId: "receipt-tdd",
  diagnostics: { accepted: true, processed: null, attributed: null, observedAt: fixtureTime } } };

function credentials(): Dependencies["credentials"] {
  return { async access(input) {
    assert.deepEqual(input, { connectionId: config.connectionId, accountId: config.accountId });
    return { ok: true, value: { accessToken: "synthetic-data-manager-token" } };
  } };
}

function makeBackend(ports: Pick<Dependencies, "fetch"> & Partial<Pick<Dependencies, "credentials" | "authority">>) {
  return createConversionDelivery({
    configuration: config, clock: { now: () => fixtureTime },
    observer: { observe() {} },
    async wait() { throw new Error("Data Manager fixture cannot pace or retry"); },
    authority: { dispatch: input => input.execute({ isCurrent: () => true }) },
    credentials: credentials(), ...ports,
  });
}

function acceptWire({ url, init }: { url: string; init?: RequestInit }) {
  assert.equal(url, endpoint);
  assert.equal(init?.method, "POST");
  assert.equal(init.redirect, "error");
  assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-data-manager-token");
  assert.deepEqual(JSON.parse(String(init.body)), payload);
}

test("maps the conversion event ID, bound action, consent and precise value to the exact payload", () => {
  assert.deepEqual(mapConversion({ configuration: config, event }), payload);
});

test("refuses a withdrawn conversion after credential wait and allows a fresh grant check on retry", async () => {
  let current = true;
  let first = true;
  let resume!: () => void;
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const barrier = new Promise<void>(resolve => { resume = resolve; });
  const backend = makeBackend({
    authority: { dispatch: input => input.execute({ isCurrent: () => current }) },
    credentials: { async access(input) {
      const result = await credentials().access(input);
      if (first) { first = false; entered(); await barrier; }
      return result;
    } },
    async fetch(url, init) {
      assert.equal(current, true);
      acceptWire({ url: String(url), init });
      return Response.json({ requestId: "receipt-tdd" });
    },
  });
  const pending = backend.deliver(conversion);
  assert.equal(await Promise.race([started.then(() => "waiting"), pending.then(() => "finished")]), "waiting");
  current = false;
  resume();
  assert.deepEqual(await pending, { ok: false, error: { code: "forbidden", message: "Google conversion authority withdrawn", retryable: false } });
  current = true;
  assert.deepEqual(await backend.deliver(conversion), delivered);
});

test("reports a pre-handoff authority exception and retries only when authority is reachable", async () => {
  let first = true;
  const backend = makeBackend({
    authority: { async dispatch(input) {
      if (first) { first = false; throw new Error("fixture authority unavailable"); }
      return input.execute({ isCurrent: () => true });
    } },
    async fetch(url, init) {
      acceptWire({ url: String(url), init });
      return Response.json({ requestId: "receipt-tdd" });
    },
  });
  assert.deepEqual(await backend.deliver(conversion), { ok: false, error: {
    code: "unavailable", message: "Google conversion authority unavailable", retryable: false,
  } });
  assert.deepEqual(await backend.deliver(conversion), delivered);
});

test("keeps a conversion timeout after the POST uncertain during receipt-less reconciliation", async () => {
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  const timeout = new AbortController();
  let converted = false;
  const backend = makeBackend({ async fetch(url, init) {
    assert.equal(converted, false);
    acceptWire({ url: String(url), init });
    converted = true;
    return new Promise((_resolve, reject) => {
      init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason), { once: true });
      start();
    });
  } });
  const pending = backend.deliver(conversion, { signal: timeout.signal });
  assert.equal(await Promise.race([started.then(() => "submitted"), pending.then(() => "finished")]), "submitted");
  timeout.abort(new DOMException("Fixture Data Manager timeout", "TimeoutError"));
  assert.deepEqual(await pending, unknown);
  assert.deepEqual(await backend.reconcile(conversion), unknown);
});

test("preserves accepted evidence while a partial status remains inconclusive", async () => {
  const backend = makeBackend({ async fetch(url, init) {
    assert.equal(String(url), "https://datamanager.googleapis.com/v1/requestStatus:retrieve?requestId=receipt-tdd");
    assert.equal(init?.method, "GET");
    assert.equal(init.body, undefined);
    assert.equal(new Headers(init.headers).get("authorization"), "Bearer synthetic-data-manager-token");
    return Response.json({ requestStatusPerDestination: [{ destination: { operatingAccount: { accountId: config.accountId } }, requestStatus: "PARTIAL_SUCCESS" }] });
  } });
  assert.deepEqual(await backend.reconcile({ ...conversion, receiptId: "receipt-tdd" }), delivered);
});
