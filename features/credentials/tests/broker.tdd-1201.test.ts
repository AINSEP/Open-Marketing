import { describe, expect, it } from "vitest";
import { createCredentialBroker, createMemoryCredentialAudit, createMemoryCredentialLock, createMemoryCredentialRepo, createMemoryCredentialRefresh, createMemorySecretSealer } from "../index.js";
import type { CredentialRecord, CredentialRefreshPort, SealedSecret } from "../index.js";
import { context, hostContext, reference, value } from "./fixtures.js";

const input = { context: hostContext, reference, operationId: "dispatch" };
const next = { ...reference, version: 2 };
const plaintext = "broker-confidential-fixture";
const invalid = { ok: false, error: { code: "invalid_input", message: "Credential operation denied", retryable: false } } as const;
const denied = { ok: false, error: { code: "forbidden", message: "Credential operation denied", retryable: false } } as const;
const unavailable = { ok: false, error: { code: "unavailable", message: "Credential operation denied", retryable: true } } as const;
const terminal = { ok: false, error: { code: "unauthenticated", message: "Connection unavailable; reconnect required", retryable: false } } as const;
const mismatch = { ok: false, error: { code: "protocol_mismatch", message: "Credential operation denied", retryable: false } } as const;
const conflict = { ok: false, error: { code: "conflict", message: "Credential version changed; resolve current connection", retryable: false } } as const;
const lookup = { context: hostContext, connectionId: reference.connectionId };

async function setup(required: { connectionId?: string } = {}) {
  const repo = createMemoryCredentialRepo({});
  const sealer = createMemorySecretSealer({});
  const audit = createMemoryCredentialAudit({});
  const locks = createMemoryCredentialLock({});
  const binding = { ...reference, connectionId: required.connectionId ?? reference.connectionId };
  const secret = value({ outcome: await sealer.seal({ reference: binding, plaintext }) });
  const summary = value({ outcome: await repo.store({ context, reference: binding, secret, pluginId: "plugin" }) });
  const record: CredentialRecord = { summary, reference: binding, secret };
  return { repo, sealer, audit, locks, record, broker: createCredentialBroker({ repo, sealer, audit, locks }) };
}

describe("sealed credential broker", () => {
  it("records only scoped metadata when dispatching opaque ciphertext", async () => {
    const h = await setup();
    expect(await h.broker.use(input)).toEqual({ ok: true, value: h.record.secret });
    expect(h.audit.entries({})).toEqual([{ context: hostContext, connectionId: reference.connectionId, operation: "credentials.use" }]);
  });

  it("rejects an invalid operation ID even when a matching credential exists", async () => {
    const h = await setup();
    expect(await h.broker.use({ ...input, operationId: "" })).toEqual(invalid);
  });

  it("denies a service request borrowing a reference from another workspace", async () => {
    const h = await setup();
    expect(await h.broker.use({ ...input, reference: { ...reference, scope: { ...reference.scope, workspaceId: "foreign" } } })).toEqual(denied);
  });

  it("redacts a repository failure instead of converting it to a missing connection", async () => {
    const h = await setup();
    const repo = { ...h.repo, async getSecret() { return { ...unavailable, error: { ...unavailable.error, message: plaintext } }; } };
    expect(await createCredentialBroker({ ...h, repo }).use(input)).toEqual(unavailable);
  });

  it("refuses a typed repository record belonging to another connection", async () => {
    const h = await setup();
    const binding = { ...reference, connectionId: "other-connection" };
    const secret = value({ outcome: await h.sealer.seal({ reference: binding, plaintext }) });
    const summary = value({ outcome: await h.repo.store({ context, reference: binding, secret, pluginId: "plugin" }) });
    const foreign = { summary, reference: binding, secret };
    const repo = { ...h.repo, async getSecret(request: typeof lookup) {
      if (request.connectionId === lookup.connectionId) {
        expect(request).toEqual(lookup);
        return { ok: true as const, value: foreign };
      }
      return h.repo.getSecret(request);
    } };
    expect(await createCredentialBroker({ ...h, repo }).use(input)).toEqual(denied);
  });

  it("refuses a typed repository record whose authority is revoked", async () => {
    const h = await setup();
    const revoked = { ...h.record, summary: { ...h.record.summary, status: "revoked" as const } };
    const repo = { ...h.repo, async getSecret(request: typeof lookup) {
      expect(request).toEqual(lookup);
      return { ok: true as const, value: revoked };
    } };
    expect(await createCredentialBroker({ ...h, repo }).use(input)).toEqual(denied);
  });

  it("refuses a foreign-scope repository record even when its ciphertext authenticates", async () => {
    const h = await setup();
    const scope = { ...reference.scope, workspaceId: "foreign" };
    const binding = { ...reference, scope };
    const secret = value({ outcome: await h.sealer.seal({ reference: binding, plaintext }) });
    const foreign = { summary: { ...h.record.summary, scope }, reference: binding, secret };
    const repo = { ...h.repo, async getSecret(request: typeof lookup) {
      expect(request).toEqual(lookup);
      return { ok: true as const, value: foreign };
    } };
    expect(await createCredentialBroker({ ...h, repo }).use(input)).toEqual(denied);
  });

  it("leaves reserved client credentials unchanged even when the provider denies refresh", async () => {
    const h = await setup({ connectionId: "oauth-client.plugin" });
    const refresh = createMemoryCredentialRefresh({ sealer: h.sealer, revoked: true });
    const result = await createCredentialBroker({ ...h, refresh }).use({ ...input, reference: h.record.reference });
    expect(result).toEqual({ ok: true, value: h.record.secret });
  });

  it("allows a second dispatch after a transient refresh failure without reconnecting", async () => {
    const h = await setup();
    let healthy = false;
    const live = createMemoryCredentialRefresh({ sealer: h.sealer });
    const refresh: CredentialRefreshPort = { async refresh(request, options) {
      return healthy ? live.refresh(request, options) : unavailable;
    } };
    const broker = createCredentialBroker({ ...h, refresh });
    expect(await broker.use(input)).toEqual(unavailable);
    healthy = true;
    expect(await broker.use(input)).toEqual({ ok: true, value: h.record.secret });
  });

  it("marks a provider's forbidden grant reconnect-required", async () => {
    const h = await setup();
    const refresh: CredentialRefreshPort = { async refresh() { return denied; } };
    expect(await createCredentialBroker({ ...h, refresh }).use(input)).toEqual(denied);
    expect(await h.repo.get(lookup)).toEqual({ ok: true, value: { ...h.record.summary, status: "reconnect_required" } });
  });

  it("returns the repository failure when reconnect state cannot be saved", async () => {
    const h = await setup();
    const refresh = createMemoryCredentialRefresh({ sealer: h.sealer, revoked: true });
    const repo = { ...h.repo, async requireReconnect() { return unavailable; } };
    expect(await createCredentialBroker({ ...h, refresh, repo }).use(input)).toEqual(unavailable);
  });

  it("rejects a malformed rotation envelope as a provider protocol mismatch", async () => {
    const h = await setup();
    const refresh: CredentialRefreshPort = { async refresh(request) {
      expect(request).toEqual({ context: hostContext, record: h.record });
      return { ok: true, value: { ...h.record.secret, version: 2, aadDigest: "bad" } };
    } };
    expect(await createCredentialBroker({ ...h, refresh }).use(input)).toEqual(mismatch);
  });

  it("refuses a rotation whose well-formed ciphertext is bound to another connection", async () => {
    const h = await setup();
    const secret = value({ outcome: await h.sealer.seal({ reference: { ...next, connectionId: "other" }, plaintext }) });
    const refresh: CredentialRefreshPort = { async refresh(request) {
      expect(request).toEqual({ context: hostContext, record: h.record });
      return { ok: true, value: secret };
    } };
    expect(await createCredentialBroker({ ...h, refresh }).use(input)).toEqual(denied);
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("retains the prior sealed record when persisting a rotation fails", async () => {
    const h = await setup();
    const refresh = createMemoryCredentialRefresh({ sealer: h.sealer, dueVersions: [1] });
    const repo = { ...h.repo, async store() { return unavailable; } };
    expect(await createCredentialBroker({ ...h, refresh, repo }).use(input)).toEqual(unavailable);
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("keeps the prior credential if the post-refresh repository read fails", async () => {
    const h = await setup();
    let refreshCompleted = false;
    const live = createMemoryCredentialRefresh({ sealer: h.sealer, dueVersions: [1] });
    const refresh: CredentialRefreshPort = { async refresh(request, options) {
      const rotation = await live.refresh(request, options);
      refreshCompleted = true;
      return rotation;
    } };
    const repo = { ...h.repo, async getSecret(request: typeof lookup) {
      if (refreshCompleted) return unavailable;
      return h.repo.getSecret(request);
    } };
    expect(await createCredentialBroker({ ...h, refresh, repo }).use(input)).toEqual(unavailable);
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("refuses a stored envelope that does not authenticate", async () => {
    const h = await setup();
    const secret = { ...h.record.secret, ciphertext: "unknown-envelope" };
    const repo = { ...h.repo, async getSecret(request: typeof lookup) {
      expect(request).toEqual(lookup);
      return { ok: true as const, value: { ...h.record, secret } };
    } };
    expect(await createCredentialBroker({ ...h, repo }).use(input)).toEqual(denied);
  });

  it("refuses dispatch if authority is revoked while ciphertext is authenticating", async () => {
    const h = await setup();
    const sealer = { ...h.sealer, async open(request: { reference: typeof reference; secret: SealedSecret }) {
      await h.repo.revoke(lookup);
      return h.sealer.open(request);
    } };
    expect(await createCredentialBroker({ ...h, sealer }).use(input)).toEqual(terminal);
  });

  it("refuses ciphertext that changed while the original envelope was authenticating", async () => {
    const h = await setup();
    const replacement = value({ outcome: await h.sealer.seal({ reference, plaintext: "other-material" }) });
    let current = h.record.secret;
    const repo = { ...h.repo, async getSecret(request: typeof lookup) {
      expect(request).toEqual(lookup);
      return { ok: true as const, value: { ...h.record, secret: current } };
    } };
    const sealer = { ...h.sealer, async open(request: { reference: typeof reference; secret: SealedSecret }) {
      current = replacement;
      return h.sealer.open(request);
    } };
    expect(await createCredentialBroker({ ...h, repo, sealer }).use(input)).toEqual(conflict);
  });

  it("uses the original reference when the caller changes a queued request", async () => {
    const h = await setup();
    const holder = value({ outcome: await h.locks.acquire({ reference }) });
    const request = structuredClone(input);
    const pending = h.broker.use(request);
    request.reference = next;
    await h.locks.release(holder);
    expect(await pending).toEqual({ ok: true, value: h.record.secret });
  });

  // Regression: a terminal response for an obsolete refresh is fenced to its version and cannot mark a concurrently installed version reconnect_required.
  it("preserves a newer credential when an obsolete refresh is rejected", async () => {
    const h = await setup();
    const settled = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const refresh: CredentialRefreshPort = { async refresh() {
      entered.resolve();
      await settled.promise;
      return terminal;
    } };
    const pending = createCredentialBroker({ ...h, refresh }).use(input);
    await entered.promise;
    const secret = value({ outcome: await h.sealer.seal({ reference: next, plaintext: "new-material" }) });
    value({ outcome: await h.repo.store({ context, reference: next, secret, pluginId: "plugin" }) });
    settled.resolve();
    await pending;
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: { ...h.record, reference: next, secret } });
  }, 1000);
});
