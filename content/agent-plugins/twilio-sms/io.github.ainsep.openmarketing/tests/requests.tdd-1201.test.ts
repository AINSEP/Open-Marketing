import { expect, it } from "vitest";
import { decodeTwilioRead, encodeTwilioRead } from "../src/commands.js";
import type { TwilioCommand } from "../src/commands.js";
import { countMessageSegments, sendMessage } from "../src/broadcast.js";
import { createTwilioSmsAdapter, readBody } from "../src/transport.js";
import type { TwilioSmsAdapter } from "../src/ports.js";
import { accountBody, binding, broadcastFixture, context, credential as fixtureCredential, fixture, invocation } from "./fixtures.js";

const credential = { ...fixtureCredential, authToken: undefined, webhookUrl: undefined };
const recipient = "+15555550100";
const smsId = "SM" + "b".repeat(32);
const accepted = { ok: true, value: { status: "accepted", deliveryId: "sms-1", providerMessageId: smsId } };
const intent = { context, recipient, deliveryId: "sms-1", message: { content: "Café + tea & cake? ☕" } };

it("encodes each read on the fixed endpoint for its registered selector", () => {
  const messaging = "https://messaging.twilio.com/v1";
  const paths = [
    [{ kind: "account_status" }, "https://api.twilio.com/2010-04-01/Accounts/" + credential.accountSid + ".json"],
    [{ kind: "sender_status", resource: "service" }, messaging + "/Services/" + credential.messagingServiceSid],
    [{ kind: "sender_status", resource: "number" }, messaging + "/Services/" + credential.messagingServiceSid + "/PhoneNumbers/" + credential.phoneNumberSid],
    [{ kind: "sender_status", resource: "brand" }, messaging + "/a2p/BrandRegistrations/" + credential.brandSid],
    [{ kind: "sender_status", resource: "campaign" }, messaging + "/Services/" + credential.messagingServiceSid + "/Compliance/Usa2p/" + credential.campaignSid],
    [{ kind: "sender_status", resource: "toll_free" }, messaging + "/Tollfree/Verifications/" + credential.tollfreeVerificationSid],
  ] satisfies [TwilioCommand, string][];
  for (const [command, url] of paths) expect(encodeTwilioRead({ credential, command })).toBe(url);
});

it("refuses a campaign lookup without its bound brand registration", () => {
  const command = { kind: "sender_status", resource: "campaign" } as const;
  expect(encodeTwilioRead({ command, credential: { ...credential, brandSid: undefined } })).toBeNull();
});

it("rejects a response whose phone number belongs to a different messaging service", () => {
  const command = { kind: "sender_status", resource: "number" } as const;
  const input = { sid: credential.phoneNumberSid, account_sid: credential.accountSid, service_sid: "MG" + "f".repeat(32), capabilities: ["SMS"] };
  expect(decodeTwilioRead({ credential, command, input })).toEqual({ ok: false, error: {
    code: "protocol_mismatch", message: "Twilio resource binding mismatch", retryable: false,
  } });
});

it("projects the Twilio account observation without vendor-only fields", () => {
  expect(decodeTwilioRead({ credential, command: { kind: "account_status" }, input: accountBody }))
    .toEqual({ ok: true, value: { sid: binding.accountId, status: "active", type: "Trial" } });
});

it("decodes a split UTF-8 sequence as one character and releases the response body", async () => {
  const bytes = Buffer.from('{"body":"Café"}');
  const split = bytes.indexOf(0xc3) + 1;
  const response = new Response(new ReadableStream({
    start(stream) { stream.enqueue(bytes.subarray(0, split)); stream.enqueue(bytes.subarray(split)); stream.close(); },
  }));
  expect(await readBody({ response })).toEqual({ ok: true, value: { body: "Café" } });
  expect(response.body?.locked).toBe(false);
});

it("reports a host read timeout and reads a fresh account response on the next operation", async () => {
  const setup = fixture();
  const deadlines = [new AbortController(), new AbortController()];
  setup.deadlineSignal.mockImplementation(({ timeoutMs }) => {
    expect(timeoutMs).toBe(15000);
    return deadlines.shift()!.signal;
  });
  let start!: () => void;
  const started = new Promise<void>(resolve => { start = resolve; });
  setup.fetch.mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe("https://api.twilio.com/2010-04-01/Accounts/" + binding.accountId + ".json");
    expect(init?.method).toBe("GET");
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      start();
    });
  });
  setup.fetch.mockImplementationOnce(async (url, init) => {
    expect(String(url)).toBe("https://api.twilio.com/2010-04-01/Accounts/" + binding.accountId + ".json");
    expect(init?.signal?.aborted).toBe(false);
    return Response.json({ ...accountBody, type: "Full" });
  });
  const deadline = deadlines[0]!;
  const adapter: TwilioSmsAdapter = createTwilioSmsAdapter(setup.dependencies);
  const pending = adapter.invoke(invocation);
  const first = await Promise.race([started.then(() => "started"), pending.then(() => "finished")]);
  expect(first).toBe("started");
  deadline.abort(new DOMException("Read deadline", "TimeoutError"));
  expect(await pending).toEqual({ ok: false, error: { code: "unavailable", message: "Twilio read unavailable", retryable: false } });
  expect(await adapter.invoke({ ...invocation, operationId: "second-read" })).toEqual({ ok: true, value: {
    operationId: "second-read", status: "succeeded", sendReadiness: "unknown", data: { sid: binding.accountId, status: "active", type: "Full" },
  } });
});

it("counts seeded ASCII lengths on both sides of the single-segment cutoff", () => {
  let seed = 1201;
  const lengths = [1, 66, 67, 70, 71, 132, 133, 1600];
  for (let i = 0; i < 64; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    lengths.push(1 + seed % 1600);
  }
  for (const length of lengths) {
    expect(countMessageSegments({ content: "x".repeat(length) })).toEqual({ ok: true, value: length <= 70 ? 1 : Math.ceil(length / 66) });
  }
});

it("refuses a single grapheme too large for a conservative part", () => {
  expect(countMessageSegments({ content: "a" + "\u0301".repeat(66) }))
    .toEqual({ ok: false, error: { code: "invalid_input", message: "Twilio delivery invalid_input", retryable: false } });
});

it("sends the approved SMS text and recipient unchanged through URL form encoding", async () => {
  const setup = broadcastFixture();
  const native = setup.dependencies.fetch;
  const dependencies = { ...setup.dependencies, fetch: (async (url, init) => {
    if (init?.method === "POST") {
      expect(String(url)).toBe("https://api.twilio.com/2010-04-01/Accounts/" + binding.accountId + "/Messages.json");
      expect(new Headers(init.headers).get("content-type")).toBe("application/x-www-form-urlencoded");
      expect(String(init.body)).toBe("MessagingServiceSid=" + credential.messagingServiceSid + "&To=%2B15555550100&Body=Caf%C3%A9+%2B+tea+%26+cake%3F+%E2%98%95");
    } else {
      expect(init?.method).toBe("GET");
      expect(["https://lookups.twilio.com/v2/PhoneNumbers/%2B15555550100", "https://pricing.twilio.com/v1/Messaging/Countries/US"]).toContain(String(url));
    }
    return native(url, init);
  }) as typeof fetch };
  expect(await sendMessage({ ...intent, dependencies })).toEqual(accepted);
});

it("retry after a transient pricing failure submits the intent under the fresh quote", async () => {
  const setup = broadcastFixture();
  const endpoint = "https://pricing.twilio.com/v1/Messaging/Countries/US";
  let failed = false;
  const dependencies = { ...setup.dependencies, fetch: (async (url, init) => {
    if (String(url) === endpoint && !failed) {
      failed = true;
      return new Response("synthetic error", { status: 503 });
    }
    if (init?.method === "POST") {
      expect(new URLSearchParams(String(init.body)).get("Body")).toBe(intent.message.content);
      expect(String(url)).toBe("https://api.twilio.com/2010-04-01/Accounts/" + binding.accountId + "/Messages.json");
    } else {
      expect([endpoint, "https://lookups.twilio.com/v2/PhoneNumbers/%2B15555550100"]).toContain(String(url));
    }
    return setup.dependencies.fetch(url, init);
  }) as typeof fetch };
  expect(await sendMessage({ ...intent, dependencies })).toEqual({ ok: false, error: {
    code: "unavailable", message: "Twilio delivery unavailable", retryable: false,
  } });
  expect(setup.ledger.get(intent.deliveryId)).toBeUndefined();
  expect(await sendMessage({ ...intent, dependencies })).toEqual(accepted);
  expect(setup.ledger.get(intent.deliveryId)?.outcome).toEqual(accepted);
});

it("preserves an uncertain SMS outcome after the POST deadline and does not resend the same key", async () => {
  const setup = broadcastFixture();
  const deadline = new AbortController();
  let enter!: () => void;
  const started = new Promise<void>(resolve => { enter = resolve; });
  let first = true;
  const dependencies = { ...setup.dependencies,
    deadlineSignal({ timeoutMs }: { timeoutMs: number }) {
      expect(timeoutMs).toBe(10000);
      return first ? deadline.signal : new AbortController().signal;
    },
    fetch: (async (url, init) => {
      const requestUrl = String(url);
      if (init?.method === "GET") {
        expect(["https://lookups.twilio.com/v2/PhoneNumbers/%2B15555550100", "https://pricing.twilio.com/v1/Messaging/Countries/US"]).toContain(requestUrl);
        return setup.dependencies.fetch(url, init);
      }
      expect(first).toBe(true);
      expect(requestUrl).toBe("https://api.twilio.com/2010-04-01/Accounts/" + binding.accountId + "/Messages.json");
      expect(new URLSearchParams(String(init?.body)).get("Body")).toBe(intent.message.content);
      first = false;
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
        enter();
      });
    }) as typeof fetch,
  };
  const submit = () => sendMessage({ ...intent, dependencies });
  const pending = submit();
  expect(await Promise.race([started.then(() => "submitted"), pending.then(() => "finished")])).toBe("submitted");
  deadline.abort(new DOMException("Fixture SMS deadline", "TimeoutError"));
  const unknown = { ok: true, value: { status: "unknown", deliveryId: intent.deliveryId } };
  expect(await pending).toEqual(unknown);
  expect(await submit()).toEqual(unknown);
  expect(setup.ledger.get(intent.deliveryId)?.outcome).toEqual(unknown);
});

it("sends Basic auth only to the bound endpoint and drops a redirect carrying the credential", async () => {
  const payload = Buffer.from(credential.apiKeySid + ":" + credential.apiKeySecret).toString("base64");
  const setup = fixture({ response: () => new Response(payload, {
    status: 302, headers: { Location: "https://redirect.example.test/" },
  }) });
  expect(await setup.adapter.invoke(invocation)).toEqual({ ok: false, error: {
    code: "unavailable", message: "Twilio read unavailable", retryable: false,
  } });
  expect(setup.fetch).toHaveBeenCalledTimes(1);
  const [url, init] = setup.fetch.mock.calls[0]!;
  expect(String(url)).toBe("https://api.twilio.com/2010-04-01/Accounts/" + binding.accountId + ".json");
  expect(init?.redirect).toBe("error");
  expect(new Headers(init?.headers).get("authorization")).toBe("Basic " + payload);
  expect(JSON.stringify(setup.events)).not.toContain(payload);
});

it("attributes caller cancellation during a read even when fetch returns a response", async () => {
  const setup = fixture();
  const controller = new AbortController();
  let cancelled = false;
  const body = new ReadableStream({
    start(stream) { stream.enqueue(Buffer.from(JSON.stringify({ ...accountBody, auth_token: credential.apiKeySecret }))); },
    cancel() { cancelled = true; },
  });
  setup.fetch.mockImplementationOnce(async () => {
    controller.abort(new DOMException("Operator cancelled", "AbortError"));
    return new Response(body);
  });
  expect(await setup.adapter.invoke(invocation, { signal: controller.signal })).toEqual({ ok: false, error: {
    code: "cancelled", message: "Twilio read cancelled", retryable: false,
  } });
  expect(setup.fetch.mock.calls[0]?.[1]?.signal?.reason).toBe(controller.signal.reason);
  expect(cancelled).toBe(true);
  expect(JSON.stringify(setup.events)).not.toContain(credential.apiKeySecret);
});
