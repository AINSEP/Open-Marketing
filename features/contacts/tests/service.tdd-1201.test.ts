import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { createContactService, createMemoryContactRepo } from "../index.js";
import type { ContactRepoPort, ContactSuppressionPort, IdentifierInput } from "../index.js";
import { context, value } from "./contract/port-suites.js";

const email: IdentifierInput = { kind: "email", raw: "pat@example.test" };
const secondary: IdentifierInput = { kind: "phone", raw: "+12133734253" };
const scope = context.scope;
const destination = "ads:account";
const purpose = "conversion_measurement";
const timedOut = { ok: false, error: { code: "unavailable", message: "Scoped digest lookup timed out", retryable: true } } as const;

const authority: ContactSuppressionPort = { async assess(input) {
  return { ok: true, value: { allowed: input.context.scope.ownerId === scope.ownerId &&
    input.context.scope.workspaceId === scope.workspaceId && input.destination === destination && input.purpose === purpose } };
} };

function setup(repo: ContactRepoPort) {
  let sequence = 0;
  return createContactService({
    repo, suppression: authority, clock: { now: () => 200 }, ids: { next: () => "id-" + ++sequence },
    digest: { activeKeyVersion: "v1", keys: { v1: Uint8Array.of(5, 8, 13) } },
  });
}

it("refuses an upsert that joins independently owned email and phone identities", async () => {
  const repo = createMemoryContactRepo({});
  const service = setup(repo);
  const first = value({ outcome: await service.upsert({ context, identifiers: [email] }) });
  const second = value({ outcome: await service.upsert({ context, identifiers: [secondary] }) });
  expect(await service.upsert({ context, identifiers: [email, secondary] })).toEqual({
    ok: false, error: { code: "conflict", message: "Identifiers match multiple subjects", retryable: false },
  });
  expect(await service.resolve({ context, identifier: email })).toEqual({ ok: true, value: first });
  expect(await service.resolve({ context, identifier: secondary })).toEqual({ ok: true, value: second });
});

it("rejects identifiers loaded for another subject before projecting them", async () => {
  const memory = createMemoryContactRepo({});
  let substitute: string | undefined;
  const repo: ContactRepoPort = { ...memory, identifiersFor(input, options) {
    return memory.identifiersFor({ ...input, subjectId: substitute ?? input.subjectId }, options);
  } };
  const service = setup(repo);
  const first = value({ outcome: await service.upsert({ context, identifiers: [email] }) });
  const second = value({ outcome: await service.upsert({ context, identifiers: [secondary] }) });
  substitute = second.subjectId;
  expect(await service.identifiersFor({ context, subjectId: first.subjectId, destination, purpose })).toEqual({
    ok: false, error: { code: "forbidden", message: "Identifier subject mismatch", retryable: false },
  });
});

it("preserves a scoped lookup timeout and lets resolve retry the same identifier", async () => {
  const memory = createMemoryContactRepo({});
  let offline = false;
  const repo: ContactRepoPort = { ...memory, async findByDigest(input, options) {
    return offline && input.kind === "email" ? timedOut : memory.findByDigest(input, options);
  } };
  const service = setup(repo);
  const subject = value({ outcome: await service.upsert({ context, identifiers: [email] }) });
  offline = true;
  const input = { context, identifier: email };
  expect(await service.resolve(input)).toEqual(timedOut);
  offline = false;
  expect(await service.resolve(input)).toEqual({ ok: true, value: subject });
});

it("keeps the parsed conversion purpose while identifier storage is in flight", async () => {
  const memory = createMemoryContactRepo({});
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const repo: ContactRepoPort = { ...memory, async identifiersFor(input, options) {
    entered.resolve();
    await resume.promise;
    return memory.identifiersFor(input, options);
  } };
  const service = setup(repo);
  const subject = value({ outcome: await service.upsert({ context, identifiers: [email] }) });
  const input = { context, subjectId: subject.subjectId, destination, purpose };
  const pending = service.identifiersFor(input);
  await entered.promise;
  input.purpose = "newsletter";
  resume.resolve();
  const [stored] = value({ outcome: await memory.identifiersFor({ context, subjectId: subject.subjectId }) });
  expect(await pending).toEqual({
    ok: true, value: { subjectId: subject.subjectId,
      identifiers: { email: createHash("sha256").update(email.raw).digest("hex") },
      identifierDigests: { email: stored.identifierDigest } },
  });
});

// Regression: merge checks the committed result against its validated scope snapshot, not the mutable caller context.
it("acknowledges the original scoped merge when caller scope changes during persistence", async () => {
  const memory = createMemoryContactRepo({});
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  const repo: ContactRepoPort = { ...memory, async merge(input, options) {
    entered.resolve();
    await resume.promise;
    return memory.merge(input, options);
  } };
  const service = setup(repo);
  const first = value({ outcome: await service.upsert({ context, identifiers: [email] }) });
  const second = value({ outcome: await service.upsert({ context, identifiers: [secondary] }) });
  const caller = structuredClone(context);
  const pending = service.merge({ context: caller, sourceSubjectId: second.subjectId, targetSubjectId: first.subjectId });
  await entered.promise;
  caller.scope.workspaceId = "another-workspace";
  resume.resolve();
  const result = await pending;
  const merged = { ok: true, value: { ...first, lineage: [{ sourceSubjectId: second.subjectId, targetSubjectId: first.subjectId, mergedAt: 200 }] } };
  expect(await service.resolve({ context, identifier: secondary })).toEqual(merged);
  expect(result).toEqual(merged);
});
