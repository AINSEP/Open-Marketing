import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import type { PluginCapabilityDependencies } from "@open-marketing/contracts";
import { ingestWebhook } from "../src/webhooks.js";
import { binding, credential } from "./fixtures.js";

const path = "/fixture/twilio";
const webhookUrl = "https://example.test" + path;
const authToken = "synthetic-tdd-token";
const messageSid = "SM" + "b".repeat(32);
const customer = "+15555550100";
const sender = "+15555550200";
const base = { AccountSid: binding.accountId, MessagingServiceSid: credential.messagingServiceSid,
  MessageSid: messageSid, From: sender, To: customer };
const status = ({ state }: { state: string }) => ({ kind: "delivery", channel: "sms", eventId: messageSid + ":" + state,
  providerMessageId: messageSid, recipient: customer, status: state });
const error = ({ code }: { code: string }) => ({ ok: false, error: { code, message: "Twilio webhook " + code, retryable: false } });

function callback({ fields }: { fields: Record<string, string> }) {
  const dependencies: PluginCapabilityDependencies = {
    configuration: binding, clock: { now: () => 1000 }, observer: { observe() {} },
    credentials: { async access(input) {
      expect(input).toEqual({ connectionId: binding.connectionId, accountId: binding.accountId });
      return { ok: true, value: { accessToken: JSON.stringify({ ...credential, authToken, webhookUrl }) } };
    } },
    async fetch() { throw new Error("Webhook fixture has no egress"); },
    async wait() { throw new Error("Webhook fixture has no wait port"); },
  };
  const signed = Object.entries(fields).sort(([left], [right]) => left < right ? -1 : 1);
  const signature = createHmac("sha1", authToken).update(webhookUrl + signed.flat().join("")).digest("base64");
  return { dependencies, path, rawBody: Buffer.from(new URLSearchParams(fields).toString()), headers: { "x-twilio-signature": signature } };
}

it("projects each known Twilio status into a distinct replay ID for the recipient", async () => {
  for (const state of ["accepted", "queued", "sending", "sent", "delivered", "undelivered", "failed", "read", "canceled"]) {
    const event = callback({ fields: { ...base, MessageStatus: state } });
    const expected = { ok: true, value: { events: [status({ state })] } };
    expect(await ingestWebhook(event)).toEqual(expected);
    expect(await ingestWebhook(event)).toEqual(expected);
  }
});

it("withdraws consent for padded mixed-case opt-out and reports ordinary inbound text only as a reply", async () => {
  const incoming = { ...base, From: customer, To: sender };
  for (const Body of [" stop ", " STOPALL ", " Unsubscribe ", " cancel ", " end ", " quit ", " revoke ", " OptOut "]) {
    expect(await ingestWebhook(callback({ fields: { ...incoming, Body } }))).toEqual({ ok: true, value: { events: [{
      channel: "sms", kind: "stop", eventId: messageSid + ":stop", providerMessageId: messageSid, recipient: customer,
    }] } });
  }
  for (const Body of ["START", "HELP", "STOP tomorrow", "unstoppable"]) {
    expect(await ingestWebhook(callback({ fields: { ...incoming, Body } }))).toEqual({ ok: true, value: { events: [{
      channel: "sms", kind: "reply", eventId: messageSid + ":reply", providerMessageId: messageSid, sender: customer, text: Body,
    }] } });
  }
});

it("rejects an oversized webhook before looking up signing credentials", async () => {
  const event = callback({ fields: { ...base, MessageStatus: "sent" } });
  const dependencies = { ...event.dependencies, credentials: { async access(): Promise<never> { throw new Error("Payload limit must win"); } } };
  expect(await ingestWebhook({ ...event, dependencies, rawBody: Buffer.alloc(262145) })).toEqual(error({ code: "limit_exceeded" }));
});

it("retries after broker denial using fresh credentials for the same signed callback", async () => {
  const event = callback({ fields: { ...base, MessageStatus: "delivered" } });
  let denied = true;
  const dependencies: PluginCapabilityDependencies = { ...event.dependencies, credentials: { async access(input) {
    if (denied) {
      denied = false;
      return { ok: false, error: { code: "unavailable", message: "fixture broker down", retryable: true } };
    }
    return event.dependencies.credentials.access(input);
  } } };
  expect(await ingestWebhook({ ...event, dependencies })).toEqual(error({ code: "unauthenticated" }));
  expect(await ingestWebhook({ ...event, dependencies })).toEqual({ ok: true, value: { events: [status({ state: "delivered" })] } });
});

it("rejects a signed delivery callback missing a recognized vendor status", async () => {
  expect(await ingestWebhook(callback({ fields: { ...base, MessageStatus: "future_unknown" } }))).toEqual(error({ code: "forbidden" }));
});

it("authenticates all decoded fields in sorted order across equivalent form encodings", async () => {
  const event = callback({ fields: { SignedExtra: "café + cake", ...base, MessageStatus: "sent" } });
  const pairs = [...new URLSearchParams(event.rawBody.toString()).entries()].toReversed();
  const encoded = new URLSearchParams(pairs).toString().replaceAll("+", "%20");
  expect(await ingestWebhook({ ...event, rawBody: Buffer.from(encoded) }))
    .toEqual({ ok: true, value: { events: [status({ state: "sent" })] } });
});

it("rejects a signed request when its callback credential has reached expiry", async () => {
  const event = callback({ fields: { ...base, MessageStatus: "sent" } });
  const dependencies: PluginCapabilityDependencies = { ...event.dependencies, credentials: { async access(input) {
    const credential = await event.dependencies.credentials.access(input);
    if (!credential.ok) throw new Error("Expected synthetic signing credential");
    return { ok: true, value: { ...credential.value, expiresAt: event.dependencies.clock.now({}) } };
  } } };
  expect(await ingestWebhook({ ...event, dependencies })).toEqual(error({ code: "unauthenticated" }));
});
