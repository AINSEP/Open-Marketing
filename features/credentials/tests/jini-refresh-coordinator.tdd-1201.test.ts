import { describe, expect, it } from "vitest";
import { createCredentialBroker, createJiniCredentialRefresh, createMemoryCredentialAudit, createMemoryCredentialLock, createMemoryCredentialRepo, createMemorySecretSealer } from "../index.js";
import type { CredentialLockPort, CredentialRecord, CredentialRepoPort, Outcome, SealedSecret } from "../index.js";
import { coordinateCredentialRefresh } from "../src/jini-refresh-coordinator.js";
import { clock, context, hostContext, reference, value } from "./fixtures.js";
import { createJiniFixture, expiredTokens, oauthProvider } from "./jini-fixture.js";

const next = { ...reference, version: 2 };
const leaseReference = { ...next, connectionId: "refresh." + reference.connectionId };
const lookup = { context: hostContext, connectionId: reference.connectionId };
const failure = { ok: false, error: { code: "unavailable", message: "secret-provider-body", retryable: true } } as const;
const terminal = { ok: false, error: { code: "unauthenticated", message: "secret-provider-body", retryable: false } } as const;
const conflict = { ok: false, error: { code: "conflict", message: "Credential version changed; resolve current connection", retryable: false } } as const;
const rotated = { ...expiredTokens, accessToken: "coordinator-rotated-access", refreshToken: "coordinator-rotated-refresh", expiresAt: "2030-01-01T00:00:00.000Z" };
const tagged = (tokens: typeof expiredTokens) => "om.oauth.v1:" + JSON.stringify(tokens);

async function setup(required: { initial?: string; connectionId?: string } = {}) {
  const repo = createMemoryCredentialRepo({});
  const leases = createMemoryCredentialLock({});
  const sealer = createMemorySecretSealer({});
  const binding = { ...reference, connectionId: required.connectionId ?? reference.connectionId };
  const secret = value({ outcome: await sealer.seal({ reference: binding, plaintext: required.initial ?? tagged(expiredTokens) }) });
  const summary = value({ outcome: await repo.store({ context, reference: binding, secret, pluginId: "plugin" }) });
  const record: CredentialRecord = { reference: binding, summary, secret };
  const rotatedEnvelope = value({ outcome: await sealer.seal({ reference: { ...binding, version: 2 }, plaintext: tagged(rotated) }) });
  const successful = { ok: true, value: rotatedEnvelope } as const;
  return { context: hostContext, record, repo, leases, sealer, now: () => clock.now({}), successful, async run() { return successful; } };
}

describe("Jini credential refresh coordination", () => {
  it("persists a single sealed rotation before releasing concurrent broker callers", async () => {
    const entered = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const h = await setup();
    let providerRefreshToken: string | undefined = expiredTokens.refreshToken;
    const fixture = createJiniFixture({ fetchFn: async (request, init) => {
      const form = new URLSearchParams(String(init?.body));
      expect(request.url).toBe(oauthProvider.provider.tokenEndpoint);
      expect(init?.method).toBe("POST");
      expect(form.get("grant_type")).toBe("refresh_token");
      expect(form.get("refresh_token")).toBe(providerRefreshToken);
      providerRefreshToken = undefined;
      entered.resolve();
      await finish.promise;
      return Response.json({ access_token: rotated.accessToken, refresh_token: rotated.refreshToken, token_type: "Bearer", scope: "ads.read", expires_in: 7200 });
    } });
    let durableAtRelease: Outcome<CredentialRecord | null> | undefined;
    const leases: CredentialLockPort = { ...h.leases, async release(input) {
      durableAtRelease = await h.repo.getSecret(lookup);
      return h.leases.release(input);
    } };
    const refresh = createJiniCredentialRefresh({ ...fixture.dependencies, sealer: h.sealer, refreshStorage: { repo: h.repo, leases } });
    const broker = createCredentialBroker({ ...h, refresh, locks: createMemoryCredentialLock({}), audit: createMemoryCredentialAudit({}) });
    const request = { context: hostContext, reference, operationId: "dispatch" };
    const first = broker.use(request);
    await entered.promise;
    const second = broker.use(request);
    finish.resolve();
    const envelope = value({ outcome: await first });
    expect(await second).toEqual(conflict);
    expect(durableAtRelease).toEqual({ ok: true, value: { ...h.record, reference: next, secret: envelope } });
    expect(JSON.stringify(envelope)).not.toContain(rotated.refreshToken);
    expect(await broker.use({ ...request, reference: next })).toEqual({ ok: true, value: envelope });
    const expectedTokens = { ...rotated, expiresAt: new Date(clock.now({}) + 7200000).toISOString() };
    expect(await h.sealer.open({ reference: next, secret: envelope })).toEqual({ ok: true, value: tagged(expectedTokens) });
  }, 1500);

  // Regression: a queued coordinator rechecks the stored version under the lease and fails closed on a stale snapshot, so it cannot invalidate a completed rotation.
  it("preserves a completed rotation when an independent stale coordinator was already queued", async () => {
    const h = await setup();
    const entered = Promise.withResolvers<void>();
    const queued = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<void>();
    const first = coordinateCredentialRefresh({ ...h, async run() {
      entered.resolve();
      await finish.promise;
      return h.successful;
    } });
    await entered.promise;
    const leases: CredentialLockPort = { ...h.leases, async acquire(input, options) {
      expect(input.reference).toEqual(leaseReference);
      queued.resolve();
      return h.leases.acquire(input, options);
    } };
    const second = coordinateCredentialRefresh({ ...h, leases, async run() { return terminal; } });
    const outcomes = Promise.allSettled([first, second]);
    await queued.promise;
    finish.resolve();
    const [winner] = await outcomes;
    expect(winner).toEqual({ status: "fulfilled", value: h.successful });
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: { ...h.record, reference: next, secret: h.successful.value } });
  }, 1500);

  it("allows retry on the same lease after a redacted transient provider failure", async () => {
    const h = await setup();
    const leases = createMemoryCredentialLock({ maxWaiters: 0 });
    await expect(coordinateCredentialRefresh({ ...h, leases, async run() { return failure; } })).rejects.toMatchObject({
      code: "OAUTH_PROVIDER_UNREACHABLE", message: "Credential refresh unavailable",
    });
    expect(await coordinateCredentialRefresh({ ...h, leases })).toEqual(h.successful);
  }, 1000);

  it("durably marks the credential reconnect-required after a terminal provider rejection", async () => {
    const h = await setup();
    await expect(coordinateCredentialRefresh({ ...h, async run() { return terminal; } })).rejects.toHaveProperty("code", "OAUTH_INVALID_GRANT");
    expect(await h.repo.get(lookup)).toEqual({ ok: true, value: { ...h.record.summary, status: "reconnect_required" } });
  });

  it("denies authenticated but untagged storage as an unavailable OAuth credential", async () => {
    const h = await setup({ initial: "ordinary-pasted-secret" });
    await expect(coordinateCredentialRefresh(h)).rejects.toHaveProperty("code", "OAUTH_PROVIDER_UNREACHABLE");
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("refuses an initial envelope that cannot be opened by the configured sealer", async () => {
    const h = await setup();
    const record = { ...h.record, secret: { ...h.record.secret, ciphertext: "unknown-envelope" } };
    await expect(coordinateCredentialRefresh({ ...h, record })).rejects.toHaveProperty("code", "OAUTH_PROVIDER_UNREACHABLE");
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("refuses to return an envelope when fresh tokens need no rotation", async () => {
    const h = await setup({ initial: tagged(rotated) });
    await expect(coordinateCredentialRefresh(h)).rejects.toHaveProperty("code", "OAUTH_PROVIDER_UNREACHABLE");
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("refuses to persist a rotation that does not contain valid tagged OAuth tokens", async () => {
    const h = await setup();
    const secret = value({ outcome: await h.sealer.seal({ reference: next, plaintext: "om.oauth.v1:invalid-json" }) });
    const run = async (): Promise<Outcome<SealedSecret>> => ({ ok: true, value: secret });
    await expect(coordinateCredentialRefresh({ ...h, run })).rejects.toHaveProperty("code", "OAUTH_PROVIDER_UNREACHABLE");
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("does not persist a rotation when its credential lease cannot be acquired", async () => {
    const h = await setup();
    const leases = createMemoryCredentialLock({ maxConnections: 0 });
    await expect(coordinateCredentialRefresh({ ...h, leases })).rejects.toHaveProperty("code", "OAUTH_PROVIDER_UNREACHABLE");
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  // Regression: a maximum-length connection ID gets a bounded digest refresh lease reference instead of an invalid prefixed one.
  it("rotates credentials whose connection IDs are at the allowed length limit", async () => {
    const connectionId = "r".repeat(256);
    const h = await setup({ connectionId });
    expect(await coordinateCredentialRefresh(h)).toEqual(h.successful);
  });

  it("withholds the rotation when the repository cannot persist it", async () => {
    const h = await setup();
    const repo: CredentialRepoPort = { ...h.repo, async store(input) {
      expect(input).toEqual({ context: hostContext, reference: next, secret: h.successful.value, pluginId: "plugin" });
      return failure;
    } };
    await expect(coordinateCredentialRefresh({ ...h, repo })).rejects.toHaveProperty("code", "OAUTH_PROVIDER_UNREACHABLE");
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: h.record });
  });

  it("keeps the terminal grant classification when the reconnect write fails", async () => {
    const h = await setup();
    const repo: CredentialRepoPort = { ...h.repo, async requireReconnect(input) {
      expect(input).toEqual(lookup);
      return failure;
    } };
    await expect(coordinateCredentialRefresh({ ...h, repo, async run() { return terminal; } })).rejects.toMatchObject({
      code: "OAUTH_INVALID_GRANT", cause: { code: "OAUTH_PROVIDER_UNREACHABLE", message: "Credential refresh unavailable" },
    });
  });

  it("withholds a committed envelope when releasing its lease reports failure", async () => {
    const h = await setup();
    const leases: CredentialLockPort = { ...h.leases, async release(input) {
      await h.leases.release(input);
      return failure;
    } };
    await expect(coordinateCredentialRefresh({ ...h, leases })).rejects.toHaveProperty("code", "OAUTH_PROVIDER_UNREACHABLE");
    expect(await h.repo.getSecret(lookup)).toEqual({ ok: true, value: { ...h.record, reference: next, secret: h.successful.value } });
  });
});
