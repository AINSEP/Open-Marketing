import { sign, X509Certificate } from "node:crypto";
import { expect, it } from "vitest";
import { accountSchema, configurationSchema, sesCredentialSchema } from "../src/commands.js";
import { createAmazonSesAdapter, domainReady } from "../src/transport.js";
import type { AmazonSesAdapter } from "../src/ports.js";
import { createAmazonSesMailProvider } from "../src/mail.js";
import { configuration, credential, fixture, identity, invocation, mailInput, snsCertificate, snsPrivateKey, unlimitedAccount } from "./fixtures.js";

const now = Date.parse(new X509Certificate(snsCertificate).validFrom) + 3600000;
const occurredAt = new Date(now).toISOString();
const certificateUrl = "https://sns.us-east-1.amazonaws.com/SimpleNotificationService-tdd.pem";
const mailConfiguration = { region: configuration.region, senderDomain: configuration.domainIdentity,
  snsTopicArn: "arn:aws:sns:us-east-1:123456789012:fixture", maxSendRate: 2 };

it("retains the SES unlimited quota sentinel and strips unconsumed provider fields", () => {
  expect(accountSchema.parse({ ...unlimitedAccount, accountContact: "vendor-fixture@example.net" })).toEqual(unlimitedAccount);
});

it("refuses a nonstandard SES region at both credential and configuration boundaries", () => {
  const region = "cn-north-1";
  for (const result of [sesCredentialSchema.safeParse({ ...credential, region }), configurationSchema.safeParse({ ...configuration, region })]) {
    expect(result.success ? result.data : result.error.issues.map(issue => issue.path)).toEqual([["region"]]);
  }
});

it("requires domain verification and successful enabled DKIM before readiness", () => {
  expect(domainReady({ data: identity })).toBe(true);
  for (const data of [
    { ...identity, IdentityType: "EMAIL_ADDRESS" }, { ...identity, VerifiedForSendingStatus: false },
    { ...identity, VerificationStatus: "PENDING" }, { ...identity, DkimAttributes: undefined },
    { ...identity, DkimAttributes: { ...identity.DkimAttributes, SigningEnabled: false } },
    { ...identity, DkimAttributes: { ...identity.DkimAttributes, Status: "PENDING" } },
  ]) expect(domainReady({ data })).toBe(false);
});

it("reads a fresh identity after a malformed SES identity response", async () => {
  let first = true;
  const setup = fixture();
  const adapter: AmazonSesAdapter = createAmazonSesAdapter({ ...setup.dependencies, async fetch(url, init) {
    expect(String(url)).toBe("https://email.us-east-1.amazonaws.com/v2/email/identities/example.com");
    expect(init?.method).toBe("GET");
    if (first) { first = false; return Response.json({ ...identity, VerifiedForSendingStatus: "true" }); }
    return Response.json(identity);
  } });
  const input = { ...invocation, command: { kind: "domain_identity_status" } as const };
  expect(await adapter.invoke(input)).toEqual({ ok: false, error: {
    code: "protocol_mismatch", message: "Amazon SES request protocol_mismatch", retryable: false,
  } });
  expect(await adapter.invoke({ ...input, operationId: "new-identity-read" })).toEqual({ ok: true, value: {
    operationId: "new-identity-read", status: "succeeded",
    data: { kind: "domain_identity_status", domainIdentity: "example.com", verifiedForSending: true, verificationStatus: "SUCCESS",
      dkimStatus: "SUCCESS", dkimSigningEnabled: true, dkimTokens: ["synthetictoken"], domainReady: true },
  } });
});

type ProviderOptions = Parameters<typeof createAmazonSesMailProvider>[0];
function provider(overrides: Partial<ProviderOptions> = {}) {
  return createAmazonSesMailProvider({
    clock: { now: () => now }, configuration: mailConfiguration, authority: ({ execute }) => execute(),
    deadlineSignal({ timeoutMs }) {
      expect(timeoutMs).toBe(10000);
      return new AbortController().signal;
    },
    async fetch(url, init) {
      expect(String(url)).toBe(certificateUrl);
      expect(init?.method).toBe("GET");
      expect(init?.redirect).toBe("error");
      return new Response(snsCertificate);
    },
    ...overrides,
  });
}

function signedFeedback(input: { notificationType: "Delivery" | "Complaint"; detail: unknown }) {
  const envelope = {
    Type: "Notification", MessageId: "fixture-event", Timestamp: occurredAt, TopicArn: mailConfiguration.snsTopicArn,
    Message: JSON.stringify({ notificationType: input.notificationType, mail: { messageId: "ses-accepted", source: "sender@example.com" },
      [input.notificationType.toLowerCase()]: input.detail }),
  };
  const fields = ["Message", "MessageId", "Timestamp", "TopicArn", "Type"] as const;
  const canonical = fields.map(key => key + "\n" + envelope[key] + "\n").join("");
  return { workspaceId: "workspace", headers: {}, secrets: [], now, rawBody: Buffer.from(JSON.stringify({
    ...envelope, SignatureVersion: "2", SigningCertURL: certificateUrl,
    Signature: sign("RSA-SHA256", Buffer.from(canonical), snsPrivateKey).toString("base64"),
  })) };
}

const feedback = ({ kind, recipient }: { kind: string; recipient: string }) => ({ workspaceId: "workspace", providerMessageId: "ses-accepted",
  sourceContext: { module: "unknown" }, kind, eventId: "fixture-event:" + recipient, recipient, occurredAt, hardBounce: false });

it("projects signed SES deliveries with stable IDs and normalized recipient deduplication", async () => {
  const mailer = provider();
  const event = signedFeedback({ notificationType: "Delivery", detail: {
    timestamp: occurredAt, recipients: ["ONE@example.net", "two@example.net", "one@example.net"],
  } });
  expect(await mailer.prepareFeedback(event)).toEqual({ ok: true, value: undefined });
  expect(mailer.feedback!.verify(event)).toBe(true);
  const expected = [feedback({ kind: "delivered", recipient: "one@example.net" }), feedback({ kind: "delivered", recipient: "two@example.net" })];
  expect(mailer.feedback!.parse(event)).toEqual(expected);
  expect(mailer.feedback!.parse(event)).toEqual(expected);
});

it("uses only the complaint recipients from the signed complaint notification", async () => {
  const mailer = provider();
  const event = signedFeedback({ notificationType: "Complaint", detail: {
    timestamp: occurredAt, complainedRecipients: [{ emailAddress: "REPORT@example.net" }],
  } });
  expect(await mailer.prepareFeedback(event)).toEqual({ ok: true, value: undefined });
  expect(mailer.feedback!.parse(event)).toEqual([feedback({ kind: "complained", recipient: "report@example.net" })]);
});

it("retries certificate preparation after a provider outage before accepting feedback", async () => {
  let first = true;
  const fetch: typeof globalThis.fetch = async (url, init) => {
    expect(String(url)).toBe(certificateUrl);
    expect(init?.redirect).toBe("error");
    if (first) { first = false; return new Response("fixture outage", { status: 503 }); }
    return new Response(snsCertificate);
  };
  const mailer = provider({ fetch });
  const event = signedFeedback({ notificationType: "Delivery", detail: { timestamp: occurredAt, recipients: ["one@example.net"] } });
  expect(await mailer.prepareFeedback(event)).toEqual({ ok: false, error: {
    code: "unavailable", message: "SNS certificate unavailable", retryable: true,
  } });
  expect(mailer.feedback!.parse(event)).toEqual({ error: "invalid_signature" });
  expect(await mailer.prepareFeedback(event)).toEqual({ ok: true, value: undefined });
  expect(mailer.feedback!.parse(event)).toEqual([feedback({ kind: "delivered", recipient: "one@example.net" })]);
});

type Http = Parameters<ReturnType<typeof provider>["create"]>[0]["kit"]["httpClient"];
const endpoint = "https://email.us-east-1.amazonaws.com/v2/email/outbound-emails";
const headers = { ...mailInput.message.headers, "List-Unsubscribe": "<mailto:unsubscribe@example.com>, <https://example.com/unsubscribe/fixture>" };
const message = { ...mailInput.message, headers, html: "<p>Café</p>", replyTo: { email: "reply@example.com" } };
const bulk = { ...mailInput, message };
const content = { FromEmailAddress: "sender@example.com", Destination: { ToAddresses: ["recipient@example.net"] },
  ReplyToAddresses: ["reply@example.com"], Content: { Simple: { Subject: { Data: message.subject, Charset: "UTF-8" },
    Body: { Html: { Data: message.html, Charset: "UTF-8" }, Text: { Data: message.text, Charset: "UTF-8" } },
    Headers: Object.entries(headers).map(([Name, Value]) => ({ Name, Value })) } } };

function sender(options: { authority?: ProviderOptions["authority"]; send: Http["send"] }) {
  return provider(options.authority ? { authority: options.authority } : {}).create({
    credential: { token: JSON.stringify(credential) }, kit: { httpClient: { send: options.send } },
  });
}

it("sends the exact approved SES content even when the caller edits the original while authority waits", async () => {
  let resume!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>(resolve => { entered = resolve; });
  const barrier = new Promise<void>(resolve => { resume = resolve; });
  const input = structuredClone(bulk);
  const mailer = sender({
    async authority({ input: prepared, execute }) {
      entered();
      await barrier;
      expect(prepared).toEqual(bulk);
      return execute();
    },
    async send({ request }) {
      expect(request.url).toBe(endpoint);
      expect(request.method).toBe("POST");
      expect(request.timeoutMs).toBe(10000);
      expect(JSON.parse(String(request.body))).toEqual(content);
      return { status: 200, bodyText: '{"MessageId":"ses-accepted"}', headers: {} };
    },
  });
  const pending = mailer.send(input, { purpose: "bulk" });
  expect(await Promise.race([waiting.then(() => "waiting"), pending.then(() => "finished")])).toBe("waiting");
  input.message.subject = "Edited after approval started";
  input.message.html = "<p>Edited</p>";
  resume();
  expect(await pending).toEqual({ ok: true, providerMessageId: "ses-accepted", acceptedAt: occurredAt });
});

it("refuses mailto-only bulk unsubscribe before provider submission", async () => {
  const mailer = sender({ async send() { throw new Error("Invalid unsubscribe must never submit"); } });
  const message = { ...bulk.message, headers: { ...headers, "List-Unsubscribe": "<mailto:unsubscribe@example.com>" } };
  expect(await mailer.send({ ...bulk, message }, { purpose: "bulk" })).toEqual({
    ok: false, retryable: false, errorCode: "invalid_unsubscribe", message: "Amazon SES mail invalid_unsubscribe",
  });
});

it("honors the SES HTTP-date Retry-After and accepts a later explicitly approved attempt", async () => {
  let first = true;
  const mailer = sender({ async send({ request }): ReturnType<Http["send"]> {
    expect(request.url).toBe(endpoint);
    expect(JSON.parse(String(request.body))).toEqual(content);
    if (first) {
      first = false;
      return { status: 429, headers: { "ReTrY-AfTeR": new Date(now + 17000).toUTCString() }, bodyText: "synthetic rate limit" };
    }
    return { status: 200, bodyText: '{"MessageId":"ses-after-delay"}', headers: {} };
  } });
  expect(await mailer.send(bulk, { purpose: "bulk" })).toEqual({
    ok: false, errorCode: "MAIL_RATE_LIMITED", message: "Provider rate limited", retryable: true, retryAfterMs: 17000,
  });
  expect(await mailer.send(bulk, { purpose: "bulk" })).toEqual({ ok: true, providerMessageId: "ses-after-delay", acceptedAt: occurredAt });
});

it("treats the host mail timeout after SES submission as uncertain", async () => {
  const mailer = sender({ async send({ request }) {
    expect(request.url).toBe(endpoint);
    expect(request.timeoutMs).toBe(10000);
    expect(JSON.parse(String(request.body))).toEqual(content);
    throw new DOMException("Fixture request deadline", "TimeoutError");
  } });
  expect(await mailer.send(bulk, { purpose: "bulk" })).toEqual({
    ok: false, retryable: false, errorCode: "unavailable", message: "Amazon SES mail unavailable", unknown: true,
  });
});

it("returns the caller cancellation when it interrupts an in-flight SES account read", async () => {
  const deadline = new AbortController();
  let enter!: () => void;
  const started = new Promise<void>(resolve => { enter = resolve; });
  const setup = fixture();
  const adapter: AmazonSesAdapter = createAmazonSesAdapter({ ...setup.dependencies, async fetch(url, init) {
    expect(String(url)).toBe("https://email.us-east-1.amazonaws.com/v2/email/account");
    expect(init?.method).toBe("GET");
    return new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
      enter();
    });
  } });
  const pending = adapter.invoke(invocation, { signal: deadline.signal });
  expect(await Promise.race([started.then(() => "waiting"), pending.then(() => "finished")])).toBe("waiting");
  deadline.abort(new DOMException("Fixture SES caller deadline", "TimeoutError"));
  expect(await pending).toEqual({ ok: false, error: {
    code: "cancelled", message: "Amazon SES request cancelled", retryable: false,
  } });
});
