import { describe, expect, it } from "vitest";
import { connectCredentialToken, createCredentialBroker, createMemoryCredentialAudit, createMemoryCredentialLock, createMemoryCredentialRepo, createMemorySecretSealer, credentialPluginSecretStatus, readCredentialOAuthClient, readCredentialPluginSecrets, setCredentialPluginSecret } from "../index.js";
import type { CredentialBrokerPort, CredentialRepoPort } from "../index.js";
import { context, hostContext, reference, value } from "./fixtures.js";

const plaintext = "token-fixture-confidential";
const token = { context, connectionId: reference.connectionId, pluginId: "plugin", plaintext };
const pluginRef = { ...reference, connectionId: "plugin-secret.plugin" };
const clientRef = { ...reference, connectionId: "oauth-client.plugin" };
const invalid = { ok: false, error: { code: "invalid_input", message: "Credential operation denied", retryable: false } } as const;
const denied = { ok: false, error: { code: "forbidden", message: "Credential operation denied", retryable: false } } as const;
const mismatch = { ok: false, error: { code: "protocol_mismatch", message: "Credential operation denied", retryable: false } } as const;
const unavailable = { ok: false, error: { code: "unavailable", message: "Credential operation denied", retryable: true } } as const;
const conflict = { ok: false, error: { code: "conflict", message: "Credential version changed; resolve current connection", retryable: false } } as const;
const summary = { scope: reference.scope, connectionId: reference.connectionId, pluginId: "plugin", status: "connected" };
const noRecord = { ok: true, value: null } as const;

function setup() {
  const repo = createMemoryCredentialRepo({});
  const sealer = createMemorySecretSealer({});
  const locks = createMemoryCredentialLock({});
  const audit = createMemoryCredentialAudit({});
  const dependencies = { repo, sealer, locks, audit };
  const broker = createCredentialBroker(dependencies);
  return { ...dependencies, reader: { context: hostContext, pluginId: "plugin", repo, sealer, broker } };
}

async function seedTagged(required: { harness: ReturnType<typeof setup>; binding: typeof reference; payload: string }) {
  const { repo, sealer } = required.harness;
  const secret = value({ outcome: await sealer.seal({ reference: required.binding, plaintext: required.payload }) });
  value({ outcome: await repo.store({ context, reference: required.binding, secret, pluginId: "plugin" }) });
  return secret;
}

function seededFields() {
  let state = 8081;
  return Object.fromEntries(Array.from({ length: 24 }, (_, index) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return ["field" + index, "private-" + state.toString(36)];
  }));
}

describe("credential token ingress", () => {
  it("rejects an ordinary duplicate without publishing or replacing its plaintext", async () => {
    const h = setup();
    expect(await connectCredentialToken({ ...h, ...token })).toEqual({ ok: true, value: summary });
    expect(await connectCredentialToken({ ...h, ...token, plaintext: "rejected-replacement" })).toEqual(conflict);
    const record = value({ outcome: await h.repo.getSecret({ context: hostContext, connectionId: token.connectionId }) })!;
    expect(await h.sealer.open({ reference: record.reference, secret: record.secret })).toEqual({ ok: true, value: plaintext });
  });

  it("rejects a tagged client payload at ordinary token ingress", async () => {
    const h = setup();
    const result = await connectCredentialToken({ ...h, ...token, plaintext: 'om.oauth.client.v1:{"clientId":"fixture"}' });
    expect(result).toEqual(denied);
    expect(await h.repo.get({ context, connectionId: token.connectionId })).toEqual(noRecord);
  });

  it("redacts an existing-record read failure before storing", async () => {
    const h = setup();
    const repo: CredentialRepoPort = { ...h.repo, async get() {
      return { ...unavailable, error: { ...unavailable.error, message: plaintext } };
    } };
    expect(await connectCredentialToken({ ...h, ...token, repo })).toEqual(unavailable);
    expect(await h.repo.get({ context, connectionId: token.connectionId })).toEqual(noRecord);
  });

  it("returns a typed failure when reading the version for an explicit replacement", async () => {
    const h = setup();
    value({ outcome: await connectCredentialToken({ ...h, ...token }) });
    const repo: CredentialRepoPort = { ...h.repo, async getSecret() { return unavailable; } };
    expect(await connectCredentialToken({ ...h, ...token, replace: true, repo })).toEqual(unavailable);
  });

  it("redacts a sealing failure and makes the same credential ID available for retry", async () => {
    const h = setup();
    const sealer = { ...h.sealer, async seal() { return { ...denied, error: { ...denied.error, message: plaintext } }; } };
    expect(await connectCredentialToken({ ...h, ...token, sealer })).toEqual(denied);
    expect(await connectCredentialToken({ ...h, ...token })).toEqual({ ok: true, value: summary });
  });

  it("rejects a repository summary with the wrong plugin after storage", async () => {
    const h = setup();
    const repo: CredentialRepoPort = { ...h.repo, async store(input, options) {
      const stored = await h.repo.store(input, options);
      if (!stored.ok) return stored;
      return { ok: true, value: { ...stored.value, pluginId: "foreign-plugin" } };
    } };
    expect(await connectCredentialToken({ ...h, ...token, repo })).toEqual(mismatch);
  });

  it("rejects an OAuth-client purpose written under another plugin's ID", async () => {
    const h = setup();
    const result = await connectCredentialToken({ ...h, ...token, connectionId: "oauth-client.foreign", purpose: "oauth-client", plaintext: '{"clientId":"example"}' });
    expect(result).toEqual(invalid);
  });

  it("refuses client JSON that fits ingress but exceeds the byte bound after tagging", async () => {
    const h = setup();
    const fields = Object.fromEntries(Array.from({ length: 27 }, (_, index) => ["field" + index, "x".repeat(2048)]));
    const client = { ...fields, clientId: "client-fixture", clientSecret: "y".repeat(8192), pad: "" };
    client.pad = "z".repeat(65536 - Buffer.byteLength(JSON.stringify(client)));
    const result = await connectCredentialToken({
      ...h, ...token, connectionId: clientRef.connectionId, purpose: "oauth-client",
      clientFields: [...Object.keys(fields), "pad"], plaintext: JSON.stringify(client),
    });
    expect(result).toEqual(invalid);
    expect(await h.repo.get({ context, connectionId: clientRef.connectionId })).toEqual(noRecord);
  });

  it("rejects a valid-looking summary for another workspace", async () => {
    const h = setup();
    const repo: CredentialRepoPort = { ...h.repo, async store(input, options) {
      const stored = await h.repo.store(input, options);
      if (!stored.ok) return stored;
      return { ok: true, value: { ...stored.value, scope: { ...stored.value.scope, workspaceId: "foreign" } } };
    } };
    expect(await connectCredentialToken({ ...h, ...token, repo })).toEqual(mismatch);
  });

  it("uses the original parsed plaintext when input changes during lock contention", async () => {
    const h = setup();
    const holder = value({ outcome: await h.locks.acquire({ reference }) });
    const input = { ...h, ...structuredClone(token) };
    const pending = connectCredentialToken(input);
    input.plaintext = "late-replacement";
    await h.locks.release(holder);
    expect(await pending).toEqual({ ok: true, value: summary });
    const record = value({ outcome: await h.repo.getSecret({ context: hostContext, connectionId: token.connectionId }) })!;
    expect(await h.sealer.open({ reference: record.reference, secret: record.secret })).toEqual({ ok: true, value: plaintext });
  });
});

describe("host-only tagged credential reads", () => {
  it("refuses an oversized serialized map without storing its fields", async () => {
    const h = setup();
    const values = Object.fromEntries(Array.from({ length: 9 }, (_, index) => ["field" + index, "x".repeat(8192)]));
    expect(await setCredentialPluginSecret({ ...h, context, request: { pluginId: "plugin", values } })).toEqual(invalid);
    expect(await h.repo.get({ context, connectionId: pluginRef.connectionId })).toEqual(noRecord);
  });

  it("refuses names outside the plugin secret field contract", async () => {
    const h = setup();
    expect(await setCredentialPluginSecret({ ...h, context, request: { pluginId: "plugin", values: { "bad-key": plaintext } } })).toEqual(invalid);
    expect(await h.repo.get({ context, connectionId: pluginRef.connectionId })).toEqual(noRecord);
  });

  it("returns only the requested own fields from a seeded collection", async () => {
    const h = setup();
    const fields = seededFields();
    expect(await setCredentialPluginSecret({ ...h, context, request: { pluginId: "plugin", values: fields } })).toEqual({ ok: true, value: { configured: true } });
    const selected = Object.entries(fields).filter((_, index) => index % 3 === 0);
    const secretFields = [...selected.map(([name]) => name), "toString", "constructor", "notStored"];
    expect(await readCredentialPluginSecrets({ ...h.reader, secretFields })).toEqual({ ok: true, value: Object.fromEntries(selected) });
  });

  it("reports successful clearing as unconfigured on the next status read", async () => {
    const h = setup();
    value({ outcome: await setCredentialPluginSecret({ ...h, context, request: { pluginId: "plugin", values: { apiKey: plaintext } } }) });
    expect(await credentialPluginSecretStatus(h.reader)).toEqual({ ok: true, value: { configured: true } });
    expect(await setCredentialPluginSecret({ ...h, context, request: { pluginId: "plugin", values: null } })).toEqual({ ok: true, value: { configured: false } });
    expect(await credentialPluginSecretStatus(h.reader)).toEqual({ ok: true, value: { configured: false } });
  });

  it("rejects more than 32 requested plugin secret field names", async () => {
    const h = setup();
    const secretFields = Array.from({ length: 33 }, (_, index) => "field" + index);
    expect(await readCredentialPluginSecrets({ ...h.reader, secretFields })).toEqual(invalid);
  });

  it("redacts a summary read failure on the host status path", async () => {
    const h = setup();
    const repo = { ...h.repo, async get() { return { ...unavailable, error: { ...unavailable.error, message: plaintext } }; } };
    expect(await credentialPluginSecretStatus({ ...h.reader, repo })).toEqual(unavailable);
  });

  it("preserves a typed secret read failure while loading an OAuth client", async () => {
    const h = setup();
    const repo = { ...h.repo, async getSecret() { return denied; } };
    expect(await readCredentialOAuthClient({ ...h.reader, repo })).toEqual(denied);
  });

  it("preserves a broker denial even when the tagged record can decrypt", async () => {
    const h = setup();
    await seedTagged({ harness: h, binding: clientRef, payload: 'om.oauth.client.v1:{"clientId":"configuration"}' });
    const broker: CredentialBrokerPort = { async use(input) {
      expect(input).toEqual({ context: hostContext, reference: clientRef, operationId: hostContext.correlationId });
      return denied;
    } };
    expect(await readCredentialOAuthClient({ ...h.reader, broker })).toEqual(denied);
  });

  it("returns the typed denial if a broker envelope cannot be opened", async () => {
    const h = setup();
    await seedTagged({ harness: h, binding: clientRef, payload: 'om.oauth.client.v1:{"clientId":"configuration"}' });
    const sealer = { ...h.sealer, async open() { return denied; } };
    expect(await readCredentialOAuthClient({ ...h.reader, sealer })).toEqual(denied);
  });

  it("refuses a parseable client configuration with the wrong storage tag", async () => {
    const h = setup();
    await seedTagged({ harness: h, binding: clientRef, payload: 'om.wrong.client.v1:{"clientId":"configuration"}' });
    expect(await readCredentialOAuthClient(h.reader)).toEqual(mismatch);
  });

  it("rejects valid JSON with a value outside the tagged plugin secret contract", async () => {
    const h = setup();
    await seedTagged({ harness: h, binding: pluginRef, payload: 'om.plugin-secret.v1:{"apiKey":false}' });
    expect(await readCredentialPluginSecrets({ ...h.reader, secretFields: ["apiKey"] })).toEqual(mismatch);
  });

  it("redacts a JSON parse error from authenticated client storage", async () => {
    const h = setup();
    await seedTagged({ harness: h, binding: clientRef, payload: 'om.oauth.client.v1:{"clientId":' + plaintext });
    expect(await readCredentialOAuthClient(h.reader)).toEqual(unavailable);
  });

  it("opens the version returned by the broker when it differs from the initial lookup", async () => {
    const h = setup();
    await seedTagged({ harness: h, binding: clientRef, payload: 'om.oauth.client.v1:{"clientId":"before"}' });
    const updated = { ...clientRef, version: 2 };
    const broker: CredentialBrokerPort = { async use(input) {
      expect(input).toEqual({ context: hostContext, reference: clientRef, operationId: hostContext.correlationId });
      const secret = await seedTagged({ harness: h, binding: updated, payload: 'om.oauth.client.v1:{"clientId":"after"}' });
      return { ok: true, value: secret };
    } };
    expect(await readCredentialOAuthClient({ ...h.reader, broker })).toEqual({ ok: true, value: { clientId: "after" } });
  });
});
