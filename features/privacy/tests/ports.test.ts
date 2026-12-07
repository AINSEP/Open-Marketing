import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UnitOfWork } from "@open-marketing/contracts";
import { createErasureParticipantRegistry, createMemoryPrivacyRepo, createSqlPrivacyRepo } from "../index.js";
import { privacyRepoSuite } from "@open-marketing/privacy/testing";
import { context, digest, initialRequest, memoryParticipant, sqliteFixture, valueOf } from "./fixtures.js";

privacyRepoSuite({ name: "memory repository", create: () => ({ repo: createMemoryPrivacyRepo({}), close() {} }) });
privacyRepoSuite({ name: "SQLite repository", create: () => { const fixture = sqliteFixture({}); return { repo: createSqlPrivacyRepo(fixture), close: fixture.close }; } });

describe("participant registry", () => {
  it("isolates instances, snapshots registrations and supports unregister/reset/dispose", () => {
    const registry = createErasureParticipantRegistry({});
    const other = createErasureParticipantRegistry({});
    const member = memoryParticipant({ id: "contacts" });
    expect(registry.register({ participant: member.participant })).toEqual({ ok: true, value: undefined });
    expect(other.list({})).toEqual({ ok: true, value: [] });
    (valueOf({ outcome: registry.list({}) }) as unknown as unknown[]).pop();
    expect(valueOf({ outcome: registry.list({}) }).map(participant => participant.id)).toEqual(["contacts"]);
    expect(registry.register({ participant: member.participant })).toMatchObject({ ok: false, error: { code: "conflict" } });
    registry.unregister({ id: "contacts" });
    expect(registry.list({})).toEqual({ ok: true, value: [] });
    registry.register({ participant: member.participant });
    registry.reset({});
    expect(registry.list({})).toEqual({ ok: true, value: [] });
    registry.dispose({});
    expect(registry.dispose({})).toEqual({ ok: true, value: undefined });
    for (const outcome of [registry.list({}), registry.reset({}), registry.unregister({ id: "contacts" }), registry.register({ participant: member.participant })]) expect(outcome).toMatchObject({ ok: false, error: { code: "unavailable" } });
  });
  it("admits exactly 100 participants and rejects invalid IDs", () => {
    const registry = createErasureParticipantRegistry({});
    expect(registry.register({ participant: memoryParticipant({ id: "" }).participant })).toMatchObject({ ok: false, error: { code: "invalid_input" } });
    for (let index = 0; index < 100; index += 1) expect(registry.register({ participant: memoryParticipant({ id: `participant-${index}` }).participant })).toEqual({ ok: true, value: undefined });
    expect(registry.register({ participant: memoryParticipant({ id: "overflow" }).participant })).toMatchObject({ ok: false, error: { code: "limit_exceeded" } });
    registry.unregister({ id: "participant-0" });
    expect(registry.register({ participant: memoryParticipant({ id: "replacement" }).participant })).toEqual({ ok: true, value: undefined });
  });
});

describe("SQL persistence protections", () => {
  let fixture: ReturnType<typeof sqliteFixture>;
  beforeEach(() => { fixture = sqliteFixture({}); });
  afterEach(() => fixture.close());
  it("does not update the version for identical saves and reads through a new adapter", async () => {
    const repo = createSqlPrivacyRepo(fixture);
    const request = initialRequest({});
    await repo.create({ context, request });
    await repo.save({ context, request });
    expect(fixture.db.prepare("SELECT version FROM privacy_request").get()).toEqual({ version: 1 });
    const changed = { ...request, retainedSuppression: [digest] };
    await repo.save({ context, request: changed });
    expect(fixture.db.prepare("SELECT version FROM privacy_request").get()).toEqual({ version: 2 });
    expect(await createSqlPrivacyRepo(fixture).get({ context, requestId: "request" })).toEqual({ ok: true, value: changed });
  });
  it("returns unavailable for corrupted JSON, wrong request IDs and metadata drift", async () => {
    const repo = createSqlPrivacyRepo(fixture);
    await repo.create({ context, request: initialRequest({}) });
    for (const payload of ["{", JSON.stringify(initialRequest({ requestId: "wrong" })), JSON.stringify(initialRequest({ subjectId: "wrong" })), JSON.stringify(initialRequest({ requestedAt: 124 }))]) {
      fixture.db.prepare("UPDATE privacy_request SET payload=?").run(payload);
      expect(await repo.get({ context, requestId: "request" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    }
  });
  it("stops on driver failure and leaves the last committed state intact", async () => {
    const repo = createSqlPrivacyRepo(fixture);
    const request = initialRequest({});
    await repo.create({ context, request });
    fixture.db.exec("CREATE TRIGGER fail_update BEFORE UPDATE ON privacy_request BEGIN SELECT RAISE(ABORT, 'fixture'); END");
    expect(await repo.save({ context, request: { ...request, retainedSuppression: [digest] } })).toMatchObject({ ok: false, error: { code: "unavailable" } });
    expect(await repo.get({ context, requestId: "request" })).toEqual({ ok: true, value: request });
  });
  it("fails the optimistic update when the expected version no longer matches", async () => {
    const request = initialRequest({});
    await createSqlPrivacyRepo(fixture).create({ context, request });
    // Force the competing version at the real UPDATE boundary; SQLite must affect zero rows.
    const unitOfWork: UnitOfWork = { transaction({ work }) {
      return fixture.unitOfWork.transaction({ work: ({ session }) => work({ session: {
        ...session,
        async query<Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) {
          if (!input.text.startsWith("UPDATE privacy_request")) return session.query<Row>(input);
          const values = [...input.values!];
          values[values.length - 1] = Number(values.at(-1)) + 1;
          return session.query<Row>({ ...input, values });
        },
      } }) });
    } };
    expect(await createSqlPrivacyRepo({ unitOfWork }).save({ context, request: { ...request, retainedSuppression: [digest] } })).toMatchObject({ ok: false, error: { code: "conflict" } });
    expect(await createSqlPrivacyRepo(fixture).get({ context, requestId: "request" })).toEqual({ ok: true, value: request });
    expect(fixture.db.prepare("SELECT version FROM privacy_request").get()).toEqual({ version: 1 });
  });
  it("rolls back SQL writes if cancellation arrives before the root transaction returns", async () => {
    const controller = new AbortController();
    const unitOfWork: UnitOfWork = { transaction({ work }) {
      return fixture.unitOfWork.transaction({ work: ({ session }) => work({ session: {
        ...session,
        async query<Row extends Record<string, unknown>>(input: { text: string; values?: unknown[] }) {
          const result = await session.query<Row>(input);
          if (input.text.startsWith("INSERT INTO privacy_request")) controller.abort();
          return result;
        },
      } }) });
    } };
    expect(await createSqlPrivacyRepo({ unitOfWork }).create({ context, request: initialRequest({}) }, { signal: controller.signal })).toMatchObject({ ok: false, error: { code: "cancelled" } });
    expect(await createSqlPrivacyRepo(fixture).get({ context, requestId: "request" })).toEqual({ ok: true, value: null });
  });
});
