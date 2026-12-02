import { createHash, createHmac } from "node:crypto";
import { expect, it } from "vitest";
import type { PluginCapabilityDependencies } from "@open-marketing/contracts";
import { ingestWebhook } from "../src/webhooks.js";
import { configuration, resourceBinding } from "./fixtures.js";

const appSecret = "synthetic-wa-app-secret";
const asset = { metadata: { phone_number_id: resourceBinding.phoneNumberId } };
const card = { accessToken: "synthetic-wa-bearer", wabaId: resourceBinding.wabaId, phoneNumberId: resourceBinding.phoneNumberId, appSecret };
const error = ({ code }: { code: string }) => ({ ok: false, error: { code, message: "WhatsApp webhook " + code, retryable: false } });

function callback({ changes }: { changes: unknown[] }) {
  const dependencies: PluginCapabilityDependencies = {
    configuration, clock: { now: () => 1000 }, observer: { observe() {} },
    credentials: { async access(input) {
      expect(input).toEqual({ connectionId: configuration.connectionId, accountId: configuration.accountId });
      return { ok: true, value: { accessToken: JSON.stringify(card) } };
    } },
    async fetch() { throw new Error("Webhook fixture has no egress"); },
    async wait() { throw new Error("Webhook fixture has no wait port"); },
  };
  const rawBody = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [{ id: resourceBinding.wabaId, changes }] }));
  return { dependencies, path: "/fixture/whatsapp", rawBody, headers: {
    "x-hub-signature-256": "sha256=" + createHmac("sha256", appSecret).update(rawBody).digest("hex"),
  } };
}

it("projects the full signed WhatsApp delivery state sequence and skips an unknown status", async () => {
  const states = ["sent", "delivered", "read", "failed"];
  const event = callback({ changes: [{ field: "messages", value: { ...asset, statuses: [
    { status: "new-vendor-status" },
    ...states.map((status, i) => ({ id: "wamid-1", recipient_id: "15555550100", timestamp: String(i), status })),
  ] } }] });
  const expected = { ok: true, value: { events: states.map((status, i) => ({
    kind: "delivery", channel: "whatsapp", providerMessageId: "wamid-1", eventId: "wamid-1:" + status,
    recipient: "+15555550100", occurredAt: new Date(i * 1000).toISOString(), status,
  })) } };
  expect(await ingestWebhook(event)).toEqual(expected);
  expect(await ingestWebhook(event)).toEqual(expected);
});

it("binds a replayed phone-less preference exactly to its identity and vendor time", async () => {
  const category = "marketing_messages";
  const user_id = "US.synthetic-user";
  const preference = { category, user_id, value: "stop", timestamp: 1792886400 };
  const expectedId = createHash("sha256").update(JSON.stringify([
    configuration.scope.ownerId, configuration.scope.workspaceId, resourceBinding.wabaId, resourceBinding.phoneNumberId,
    "user_id", user_id, category, "stop", 1792886400,
  ])).digest("hex");
  const changes = [{ field: "user_preferences", value: { ...asset, user_preferences: [preference, { ...preference, value: "resume" }] } }];
  const event = callback({ changes });
  const expected = { ok: true, value: { events: [{
    kind: "stop", channel: "whatsapp", userId: user_id, occurredAt: "2026-10-25T00:00:00.000Z", eventId: expectedId,
  }] } };
  expect(await ingestWebhook(event)).toEqual(expected);
  const replay = callback({ changes: [{ field: "user_preferences", value: {
    ...asset, user_preferences: [{ ...preference, timestamp: "1792886400" }],
  } }] });
  expect(await ingestWebhook(replay)).toEqual(expected);
});

it("validates the signed maximum timestamp before returning a delivery event", async () => {
  const statuses = [{ id: "wamid-1", recipient_id: "15555550100", timestamp: "253402300800", status: "read" }];
  const event = callback({ changes: [{ field: "messages", value: { ...asset, statuses } }] });
  expect(await ingestWebhook(event)).toEqual(error({ code: "invalid_input" }));
});

it("does not carry broker denial across a retry of a signed webhook", async () => {
  const event = callback({ changes: [] });
  let denied = true;
  const dependencies: PluginCapabilityDependencies = { ...event.dependencies, credentials: { async access(input) {
    if (denied) {
      denied = false;
      return { ok: false, error: { code: "unavailable", message: "synthetic broker failure", retryable: true } };
    }
    return event.dependencies.credentials.access(input);
  } } };
  expect(await ingestWebhook({ ...event, dependencies })).toEqual(error({ code: "unauthenticated" }));
  expect(await ingestWebhook({ ...event, dependencies })).toEqual({ ok: true, value: { events: [] } });
});

it("authenticates the exact signed WhatsApp bytes before permitting projection", async () => {
  const event = callback({ changes: [{ field: "messages", value: { ...asset, statuses: [
    { id: "wamid-byte-test", recipient_id: "15555550100", timestamp: "0", status: "sent" },
  ] } }] });
  expect(await ingestWebhook({ ...event, rawBody: Buffer.concat([event.rawBody, Buffer.from(" ")]) }))
    .toEqual(error({ code: "unauthenticated" }));
  expect(await ingestWebhook(event)).toEqual({ ok: true, value: { events: [{
    channel: "whatsapp", kind: "delivery", providerMessageId: "wamid-byte-test", eventId: "wamid-byte-test:sent",
    recipient: "+15555550100", occurredAt: "1970-01-01T00:00:00.000Z", status: "sent",
  }] } });
});

it("normalizes a signed button payload withdrawal while preserving the vendor message identity", async () => {
  const message = { id: "wamid-button", from: "15555550100", timestamp: "1792886400", type: "button",
    button: { text: "Button text", payload: " ¡Detener promociones! " } };
  const event = callback({ changes: [{ field: "messages", value: { ...asset, messages: [message] } }] });
  expect(await ingestWebhook(event)).toEqual({ ok: true, value: { events: [{
    kind: "stop", channel: "whatsapp", waId: message.from, providerMessageId: message.id, eventId: "wamid-button:stop",
    recipient: "+15555550100", occurredAt: "2026-10-25T00:00:00.000Z",
  }] } });
});
