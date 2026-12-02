import { describe, expect, it } from "vitest";
import type { OAuthFetch } from "@jini-ai/oauth";
import { createJiniCredentialRefresh, readCredentialAccess } from "../index.js";
import type { CredentialRecord, CredentialReference, JiniOAuthDependencies, SealedSecret } from "../index.js";
import { clock, context, hostContext, reference, value } from "./fixtures.js";
import { createJiniFixture, expiredTokens, oauthProvider } from "./jini-fixture.js";

const unavailable = { ok: false, error: { code: "unavailable", message: "Credential operation denied", retryable: true } } as const;
const invalid = { ok: false, error: { code: "invalid_input", message: "Credential operation denied", retryable: false } } as const;
const denied = { ok: false, error: { code: "forbidden", message: "Credential operation denied", retryable: false } } as const;
const limited = { ok: false, error: { code: "limit_exceeded", message: "Credential operation denied", retryable: false } } as const;
const unauthenticated = { ok: false, error: { code: "unauthenticated", message: "Connection unavailable; reconnect required", retryable: false } } as const;
const mismatch = { ok: false, error: { code: "protocol_mismatch", message: "Credential operation denied", retryable: false } } as const;
const fresh = { ok: true, value: null } as const;
const rotatedResponse = { access_token: "fresh-access-fixture", refresh_token: "rotated-refresh-fixture", token_type: "Bearer", expires_in: 6000 };
const now = clock.now({});

type TokenFixture = Omit<typeof expiredTokens, "expiresAt" | "refreshToken"> & { expiresAt: string | null; refreshToken: string | null; refreshExpiresAt?: string };

async function recordFor(required: { sealer: JiniOAuthDependencies["sealer"]; tokens?: TokenFixture; binding?: CredentialReference; pluginId?: string }): Promise<CredentialRecord> {
  const binding = required.binding ?? reference;
  const secret = value({ outcome: await required.sealer.seal({ reference: binding, plaintext: "om.oauth.v1:" + JSON.stringify(required.tokens ?? expiredTokens) }) });
  return { summary: { connectionId: binding.connectionId, scope: binding.scope, pluginId: required.pluginId ?? "plugin", status: "connected" }, reference: binding, secret };
}

function strictRefreshEndpoint(required: { reply: OAuthFetch; consent?: string }): OAuthFetch {
  return async (input, init) => {
    expect(input.url).toBe(oauthProvider.provider.tokenEndpoint);
    expect(init?.method).toBe("POST");
    expect(init?.redirect).toBe("error");
    expect(Object.fromEntries(new URLSearchParams(String(init?.body)))).toEqual({
      grant_type: "refresh_token", refresh_token: expiredTokens.refreshToken, client_id: "test-client",
      scope: required.consent ?? "ads.read", resource: "https://api.example/ads",
    });
    return required.reply(input, init);
  };
}

function fixture() {
  return createJiniFixture({ fetchFn: strictRefreshEndpoint({ async reply() { return Response.json(rotatedResponse); } }) });
}

async function openedAccess(required: { sealer: JiniOAuthDependencies["sealer"]; secret: SealedSecret | null; binding?: CredentialReference }) {
  expect(required.secret?.version).toBe(2);
  const plaintext = value({ outcome: await required.sealer.open({ reference: required.binding ?? { ...reference, version: 2 }, secret: required.secret! }) });
  return value({ outcome: readCredentialAccess({ plaintext }) });
}

describe("Jini refresh port contracts", () => {
  it("rejects a record whose sealed and reference versions disagree", async () => {
    const h = fixture();
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context: hostContext, record: { ...record, secret: { ...record.secret, version: 2 } } })).toEqual(invalid);
  });

  it("rejects a refresh context with an invalid trace ID", async () => {
    const h = fixture();
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context: { ...hostContext, traceId: "" }, record })).toEqual(invalid);
  });

  it("rejects a revoked record even when its token can still decrypt", async () => {
    const h = fixture();
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context: hostContext, record: { ...record, summary: { ...record.summary, status: "revoked" } } })).toEqual(denied);
  });

  it("does not allow owner context to redeem a provider refresh grant", async () => {
    const h = fixture();
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context, record })).toEqual(denied);
  });

  it("rejects invalid refresh skew across the integer and range boundaries", async () => {
    const h = fixture();
    const record = await recordFor(h);
    for (const refreshSkewMs of [-1, 0.5, 3600001, Infinity]) {
      const refresh = createJiniCredentialRefresh({ ...h.dependencies, refreshSkewMs });
      expect(await refresh.refresh({ context: hostContext, record })).toEqual(invalid);
    }
  });

  it("returns the sealed-storage denial for an unknown envelope", async () => {
    const h = fixture();
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context: hostContext, record: { ...record, secret: { ...record.secret, ciphertext: "unknown-envelope" } } })).toEqual(denied);
  });

  it("refreshes at the exact threshold and waits one millisecond outside it", async () => {
    const h = fixture();
    const refresh = createJiniCredentialRefresh({ ...h.dependencies, refreshSkewMs: 125 });
    const outside = await recordFor({ ...h, tokens: { ...expiredTokens, expiresAt: new Date(now + 126).toISOString() } });
    const at = await recordFor({ ...h, tokens: { ...expiredTokens, expiresAt: new Date(now + 125).toISOString() } });
    expect(await refresh.refresh({ context: hostContext, record: outside })).toEqual(fresh);
    const secret = value({ outcome: await refresh.refresh({ context: hostContext, record: at }) });
    expect(await openedAccess({ ...h, secret })).toEqual({
      accessToken: rotatedResponse.access_token, expiresAt: now + 6000000, scopes: ["ads.read"],
    });
  });

  it("refuses refresh exactly at the known refresh-token expiry", async () => {
    const h = fixture();
    const record = await recordFor({ ...h, tokens: { ...expiredTokens, refreshExpiresAt: new Date(now).toISOString() } });
    expect(await h.refresh.refresh({ context: hostContext, record })).toEqual(unauthenticated);
  });

  it("denies rotation when advancing would exceed the record version ceiling", async () => {
    const h = fixture();
    const record = await recordFor({ ...h, binding: { ...reference, version: 2147483647 } });
    expect(await h.refresh.refresh({ context: hostContext, record })).toEqual(limited);
  });

  it("denies a due credential without registered provider configuration", async () => {
    const h = fixture();
    const record = await recordFor({ ...h, pluginId: "unregistered" });
    expect(await h.refresh.refresh({ context: hostContext, record })).toEqual(unavailable);
  });

  it("rejects an out-of-range HTTP timeout on a due credential", async () => {
    const h = fixture();
    const refresh = createJiniCredentialRefresh({ ...h.dependencies, timeoutMs: 15001 });
    const record = await recordFor(h);
    expect(await refresh.refresh({ context: hostContext, record })).toEqual(invalid);
  });

  it("redacts malformed upstream tokens as a protocol mismatch", async () => {
    const h = createJiniFixture({ fetchFn: strictRefreshEndpoint({ async reply() {
      return Response.json({ ...rotatedResponse, id_token: "x".repeat(32769) });
    } }) });
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context: hostContext, record })).toEqual(mismatch);
  });

  it("rejects an expanded consent scope even in a successful provider response", async () => {
    const h = createJiniFixture({ fetchFn: strictRefreshEndpoint({ async reply() {
      return Response.json({ ...rotatedResponse, scope: "ads.read ads.write" });
    } }) });
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context: hostContext, record })).toEqual(mismatch);
  });

  it("seals the narrower consent scope returned by the provider", async () => {
    const h = createJiniFixture({ fetchFn: strictRefreshEndpoint({ consent: "ads.read ads.write", async reply() {
      return Response.json({ ...rotatedResponse, scope: "ads.read" });
    } }) });
    const record = await recordFor({ ...h, tokens: { ...expiredTokens, scopes: ["ads.read", "ads.write"] } });
    const secret = value({ outcome: await h.refresh.refresh({ context: hostContext, record }) });
    expect(await openedAccess({ ...h, secret })).toEqual({
      accessToken: rotatedResponse.access_token, expiresAt: now + 6000000, scopes: ["ads.read"],
    });
  });

  it("aborts a pending provider response at the selected HTTP deadline", async () => {
    let abortReason: unknown;
    const h = createJiniFixture({ timeoutMs: 25, fetchFn: strictRefreshEndpoint({ async reply(_input, init) {
      const signal = init?.signal;
      if (!signal) throw new Error("Expected provider deadline");
      return new Promise<Response>((resolve, reject) => {
        const finish = setTimeout(() => resolve(Response.json(rotatedResponse)), 150);
        function abort() {
          clearTimeout(finish);
          abortReason = signal?.reason;
          reject(abortReason);
        }
        if (signal.aborted) abort();
        else signal.addEventListener("abort", abort, { once: true });
      });
    } }) });
    const record = await recordFor(h);
    expect(await h.refresh.refresh({ context: hostContext, record })).toEqual(unavailable);
    expect(abortReason).toHaveProperty("name", "TimeoutError");
  });

  it("seals rotation for the original reference when input changes during HTTP", async () => {
    const entered = Promise.withResolvers<void>();
    const respond = Promise.withResolvers<Response>();
    const h = createJiniFixture({ fetchFn: strictRefreshEndpoint({ async reply() {
      entered.resolve();
      return respond.promise;
    } }) });
    const record = await recordFor(h);
    const input = { context: hostContext, record };
    const pending = h.refresh.refresh(input);
    await entered.promise;
    input.record = { ...record, reference: { ...record.reference, version: 71 } };
    respond.resolve(Response.json(rotatedResponse));
    const secret = value({ outcome: await pending });
    expect(await openedAccess({ ...h, secret })).toEqual({
      accessToken: rotatedResponse.access_token, expiresAt: now + 6000000, scopes: ["ads.read"],
    });
  }, 1500);

  it("seals an acknowledged rotation even if its caller was aborted before storage", async () => {
    const controller = new AbortController();
    const h = createJiniFixture({ fetchFn: strictRefreshEndpoint({ async reply() {
      controller.abort();
      return Response.json(rotatedResponse);
    } }) });
    const record = await recordFor(h);
    const secret = value({ outcome: await h.refresh.refresh({ context: hostContext, record }, { signal: controller.signal }) });
    expect(await openedAccess({ ...h, secret })).toEqual({
      accessToken: rotatedResponse.access_token, expiresAt: now + 6000000, scopes: ["ads.read"],
    });
  });
});
