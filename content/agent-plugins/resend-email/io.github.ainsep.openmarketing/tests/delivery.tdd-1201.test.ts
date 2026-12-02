import { createHmac } from "node:crypto";
import { expect, it } from "vitest";
import { domainCommandSchema, encodeResendCommand } from "../src/commands.js";
import { createResendEmailAdapter } from "../src/transport.js";
import type { ResendEmailAdapter } from "../src/ports.js";
import { createResendMailProvider } from "../src/mail.js";
import { domain, domainId, fixture, invocation, mailInput } from "./fixtures.js";

const now = Date.parse("2026-10-13T00:00:00Z");
const cursor = "d91cd9bd-1176-453e-8fc1-35364d380207";
const accepted = { ok: true, providerMessageId: "resend-accepted", acceptedAt: new Date(now).toISOString() };
const token = "synthetic-resend-tdd-token";
const domainError = ({ code }: { code: string }) => ({ ok: false, error: { code, message: "Resend request " + code, retryable: false } });

it("maps seeded list page sizes and an opaque UUID cursor to the exact read path", () => {
  let seed = 1201;
  const limits = [1, 100];
  for (let i = 0; i < 32; i++) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    limits.push(1 + seed % 100);
  }
  for (const limit of limits) {
    const command = domainCommandSchema.parse({ kind: "domain_status", after: cursor, limit });
    expect(encodeResendCommand({ command })).toEqual({ method: "GET", path: "/domains?limit=" + limit + "&after=" + cursor });
  }
  expect(encodeResendCommand({ command: domainCommandSchema.parse({ kind: "domain_status", domainId }) }))
    .toEqual({ method: "GET", path: "/domains/" + domainId });
});

it("refuses a domain detail and page cursor on the same command", () => {
  const result = domainCommandSchema.safeParse({ kind: "domain_status", domainId, after: cursor });
  expect(result.success ? result.data : result.error.issues.map(issue => issue.code)).toEqual(["custom"]);
});

it("refuses foreign domain evidence and projects fresh matching evidence on retry", async () => {
  const setup = fixture();
  let first = true;
  const adapter: ResendEmailAdapter = createResendEmailAdapter({ ...setup.dependencies, async fetch(url, init) {
    expect(String(url)).toBe("https://api.resend.com/domains/" + domainId);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer synthetic-secret");
    if (first) { first = false; return Response.json({ ...domain, id: cursor }); }
    return Response.json({ ...domain, unusedProviderField: "discard" });
  } });
  const input = invocation({ command: { kind: "domain_status", limit: 100, domainId } });
  expect(await adapter.invoke(input)).toEqual(domainError({ code: "protocol_mismatch" }));
  expect(await adapter.invoke({ ...input, operationId: "domain-retry" })).toEqual({ ok: true, value: {
    operationId: "domain-retry", status: "succeeded", domains: [domain], nextCursor: null,
  } });
});

it("preserves the Resend read outcome when telemetry throws after projection", async () => {
  const setup = fixture();
  const adapter: ResendEmailAdapter = createResendEmailAdapter({ ...setup.dependencies,
    observer: { observe() { throw new Error("synthetic observer outage"); } },
    async fetch(url, init) {
      expect(String(url)).toBe("https://api.resend.com/domains?limit=100");
      expect(init?.method).toBe("GET");
      return Response.json({ data: [domain], has_more: true });
    },
  });
  expect(await adapter.invoke(invocation())).toEqual({ ok: true, value: {
    operationId: "operation", status: "succeeded", domains: [domain], nextCursor: domainId,
  } });
});

type Provider = ReturnType<typeof createResendMailProvider>;
type Authority = Parameters<typeof createResendMailProvider>[0]["authority"];
type Http = Parameters<Provider["create"]>[0]["kit"]["httpClient"];
function provider({ authority = ({ execute }) => execute() }: { authority?: Authority } = {}) {
  return createResendMailProvider({ domainId, authority, clock: { now: () => now } });
}

const headers = { ...mailInput.message.headers, "List-Unsubscribe": "<https://example.com/unsubscribe/fixture>, <mailto:unsubscribe@example.com>" };
const bulk = { ...mailInput, message: { ...mailInput.message, headers, html: "<p>Café</p>", replyTo: { email: "reply@example.com" } } };
const expectedRequest = {
  method: "POST", url: "https://api.resend.com/emails", timeoutMs: 10000,
  headers: { Authorization: "Bearer " + token, "Content-Type": "application/json", "Idempotency-Key": bulk.idempotencyKey },
  body: JSON.stringify({ from: "sender@example.com", to: ["recipient@example.net"], subject: bulk.message.subject,
    reply_to: "reply@example.com", html: bulk.message.html, text: bulk.message.text, headers }),
};
function sender(options: { send: Http["send"]; authority?: Authority }) {
  return provider({ authority: options.authority }).create({ credential: { token }, kit: { httpClient: { send: options.send } } });
}

it("delivers the frozen approved Resend request when the original changes while waiting", async () => {
  let entered!: () => void;
  let resume!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const barrier = new Promise<void>(resolve => { resume = resolve; });
  const input = structuredClone(bulk);
  const mailer = sender({
    async authority({ input: prepared, execute }) {
      entered();
      await barrier;
      expect(Reflect.set(prepared.message, "subject", "unapproved subject")).toBe(false);
      expect(prepared).toEqual(bulk);
      return execute();
    },
    async send({ request }) {
      expect(request).toEqual(expectedRequest);
      return { status: 200, headers: {}, bodyText: '{"id":"resend-accepted"}' };
    },
  });
  const pending = mailer.send(input, { purpose: "bulk" });
  expect(await Promise.race([waiting.then(() => "waiting"), pending.then(() => "finished")])).toBe("waiting");
  input.message.subject = "new subject";
  input.message.headers["List-Unsubscribe"] = "<https://example.com/edited>";
  resume();
  expect(await pending).toEqual(accepted);
});

it("refuses a reserved MIME header even when the unsubscribe pair is valid", async () => {
  const mailer = sender({ async send() { throw new Error("Rejected MIME fields must never submit"); } });
  const message = { ...bulk.message, headers: { ...headers, "Content-Disposition": "inline" } };
  expect(await mailer.send({ ...bulk, message }, { purpose: "bulk" })).toEqual({
    ok: false, retryable: false, errorCode: "invalid_unsubscribe", message: "Resend mail invalid_unsubscribe",
  });
});

it("clamps provider backoff to one day and permits a new explicitly approved attempt", async () => {
  let first = true;
  const mailer = sender({ async send({ request }): ReturnType<Http["send"]> {
    expect(request).toEqual(expectedRequest);
    if (first) {
      first = false;
      return { status: 429, headers: { "Retry-After": "86401" }, bodyText: "synthetic throttling" };
    }
    return { status: 200, headers: {}, bodyText: '{"id":"resend-accepted"}' };
  } });
  expect(await mailer.send(bulk, { purpose: "bulk" })).toEqual({
    ok: false, retryable: true, errorCode: "MAIL_RATE_LIMITED", message: "Provider rate limited", retryAfterMs: 86400000,
  });
  expect(await mailer.send(bulk, { purpose: "bulk" })).toEqual(accepted);
});

it("preserves an uncertain Resend outcome when the host deadline expires after submission", async () => {
  const mailer = sender({ async send({ request }) {
    expect(request).toEqual(expectedRequest);
    throw new DOMException("Synthetic deadline", "TimeoutError");
  } });
  expect(await mailer.send(bulk, { purpose: "bulk" })).toEqual({
    ok: false, retryable: false, errorCode: "unavailable", message: "Resend mail unavailable", unknown: true,
  });
});

const secret = Buffer.from("synthetic-resend-signing-key");
function feedback({ type, offsetSeconds = 0, bounce = "Permanent" }: { type: string; offsetSeconds?: number; bounce?: string }) {
  const created_at = new Date(now).toISOString();
  const rawBody = Buffer.from(JSON.stringify({ type, created_at, data: {
    email_id: "provider-delivery", to: ["ONE@example.net", "two@example.net", "one@example.net"], bounce: { type: bounce },
  } }));
  const id = "fixture-svix-id";
  const timestamp = String(now / 1000 + offsetSeconds);
  const signature = createHmac("sha256", secret).update(id + "." + timestamp + ".").update(rawBody).digest("base64");
  return { workspaceId: "workspace", headers: { "svix-id": id, "svix-timestamp": timestamp, "svix-signature": "v1," + signature },
    rawBody, now, secrets: ["whsec_bm90LXRoZS1zaWduaW5nLWtleQ==", "whsec_" + secret.toString("base64")] };
}

it("authenticates a rotated Svix secret at both replay-window boundaries", () => {
  const parser = provider().feedback!;
  for (const offset of [-301, -300, 0, 300, 301]) {
    const callback = feedback({ type: "email.delivered", offsetSeconds: offset });
    expect(parser.verify(callback)).toBe(Math.abs(offset) <= 300);
  }
});

it("projects stable soft-bounce IDs for unique normalized recipients", () => {
  const parser = provider().feedback!;
  const callback = feedback({ type: "email.bounced", bounce: "Transient" });
  expect(parser.verify(callback)).toBe(true);
  const projected = ["one@example.net", "two@example.net"].map(recipient => ({
    workspaceId: "workspace", providerMessageId: "provider-delivery", sourceContext: { module: "unknown" }, kind: "bounced",
    eventId: "fixture-svix-id:" + recipient, recipient, occurredAt: new Date(now).toISOString(), hardBounce: false,
  }));
  expect(parser.parse(callback)).toEqual(projected);
  expect(parser.parse(callback)).toEqual(projected);
});

// Bug: the feedback event lookup treats inherited Object properties as recognized provider event types.
it.fails("ignores a signed unsupported event whose name is inherited from Object.prototype", () => {
  const parser = provider().feedback!;
  const callback = feedback({ type: "constructor" });
  expect(parser.verify(callback)).toBe(true);
  expect(parser.parse(callback)).toEqual([]);
});

it("refuses a read with an already expired host deadline and accepts a fresh domain page", async () => {
  let expired = true;
  const setup = fixture({ deadline({ timeoutMs }) {
    expect(timeoutMs).toBe(10000);
    if (expired) return AbortSignal.abort(new DOMException("Fixture Resend deadline", "TimeoutError"));
    return new AbortController().signal;
  } });
  const adapter: ResendEmailAdapter = createResendEmailAdapter({ ...setup.dependencies, async fetch(url, init) {
    expect(init?.signal?.aborted).toBe(false);
    expect(String(url)).toBe("https://api.resend.com/domains?limit=100");
    expect(init?.method).toBe("GET");
    return Response.json({ data: [domain], has_more: false });
  } });
  expect(await adapter.invoke(invocation())).toEqual(domainError({ code: "unavailable" }));
  expired = false;
  expect(await adapter.invoke({ ...invocation(), operationId: "after-timeout" })).toEqual({
    ok: true, value: { operationId: "after-timeout", status: "succeeded", domains: [domain], nextCursor: null },
  });
});

it("ignores a verified provider event whose ordinary type has no delivery mapping", () => {
  const parser = provider().feedback!;
  const callback = feedback({ type: "email.opened" });
  expect(parser.verify(callback)).toBe(true);
  expect(parser.parse(callback)).toEqual([]);
});
