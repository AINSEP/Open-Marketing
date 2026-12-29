import { afterEach, expect, it } from "vitest";
import { SafetyRepoPortSuite, ConfirmationExchangePortSuite } from "@open-marketing/safety/testing";
import { approver, context, createHarness, generationRequest, unwrap, sqliteFixture, timing, spendRequest } from "../fixtures.js";
import { createSqlSafetyRepo, createSqlConfirmationExchange } from "../../index.js";
SafetyRepoPortSuite({ create: () => createHarness({ backend: "sql" }) });
it('balance reads do not insert state, change versions, or append financial journal entries', async () => {
 const harness = createHarness({ backend: 'sql' });
 try {
  unwrap({ outcome: await harness.repo.getGenerationAllowanceView({ context }) });
  expect(harness.sqlite!.db.prepare('SELECT COUNT(*) AS count FROM safety_state').get()).toMatchObject({ count: 0 });
  unwrap({ outcome: await harness.repo.halt({ context, adAccountId: 'account' }) });
  const before = harness.sqlite!.db.prepare('SELECT * FROM safety_state').all();
  const journal = harness.sqlite!.db.prepare('SELECT * FROM safety_journal').all();
  harness.time.setNow({ now: harness.time.clock.now({}) + 3 * 86400000 });
  unwrap({ outcome: await harness.repo.getGenerationAllowanceView({ context }) });
  expect(harness.sqlite!.db.prepare('SELECT * FROM safety_state').all()).toEqual(before);
  expect(harness.sqlite!.db.prepare('SELECT * FROM safety_journal').all()).toEqual(journal);
  harness.sqlite!.db.prepare('UPDATE safety_state SET payload=?').run('{broken');
  expect(await harness.repo.getGenerationAllowanceView({ context })).toMatchObject({ ok: false, error: { code: 'unavailable' } });
 } finally { harness.close(); }
});
it("reads generation settings, assessments, and reservations without persisting state", async () => {
 const harness = createHarness({ backend: "sql" });
 try {
  const rows = harness.sqlite!.db.prepare("SELECT version, payload FROM safety_state");
  const input = { context, ...generationRequest().generation };
  unwrap({ outcome: await harness.repo.getGenerationAllowance({ context }) });
  unwrap({ outcome: await harness.repo.assessGeneration(input) });
  expect(rows.all()).toEqual([]);

  const reservation = unwrap({ outcome: await harness.repo.reserveGeneration({ ...input, expectedKind: "normal_write", expectedRevision: 0 }) });
  const before = rows.all();
  harness.time.setNow({ now: harness.time.clock.now({}) + 3 * 86400000 });
  unwrap({ outcome: await harness.repo.getGenerationAllowance({ context }) });
  unwrap({ outcome: await harness.repo.assessGeneration(input) });
  expect(unwrap({ outcome: await harness.repo.getGenerationReservation({ context, reservationId: reservation.reservationId }) })).toEqual(reservation);
  expect(rows.all()).toEqual(before);
 } finally { harness.close(); }
});
it("reads an existing halt without changing its state version or journal", async () => {
 const harness = createHarness({ backend: "sql" });
 try {
  const rows = harness.sqlite!.db.prepare("SELECT version, payload FROM safety_state");
  const journal = harness.sqlite!.db.prepare("SELECT kind, payload FROM safety_journal");
  const accountId = "account";
  expect(await harness.repo.getHalt({ context, accountId })).toMatchObject({ ok: false });
  expect(rows.all()).toEqual([]);
  const halt = unwrap({ outcome: await harness.repo.halt({ context, adAccountId: accountId }) });
  const before = rows.all();
  const events = journal.all();
  expect(unwrap({ outcome: await harness.repo.getHalt({ context, accountId }) })).toEqual(halt);
  expect(rows.all()).toEqual(before);
  expect(journal.all()).toEqual(events);
 } finally { harness.close(); }
});
it("rolls back state and financial journal together on SQLite append failure", async () => {
 const harness = createHarness({ backend: "sql" });
 harness.sqlite!.setJournalFailure({ fail: true });
 expect(await harness.repo.halt({ context, adAccountId: "account" })).toMatchObject({ ok: false, error: { code: "unavailable" } });
 harness.sqlite!.setJournalFailure({ fail: false });
 expect(await harness.repo.snapshot({ context, accountId: "account" })).toMatchObject({ ok: true, value: { halted: false } });
 expect(harness.sqlite!.db.prepare("SELECT COUNT(*) AS count FROM safety_journal").get()).toMatchObject({ count: 0 });
 harness.close();
});
it("reopening the SQL adapter preserves defaults, setting history and halt", async () => {
 const harness = createHarness({ backend: "sql" });
 unwrap({ outcome: await harness.repo.halt({ context, adAccountId: "account" }) });
 const settings = unwrap({ outcome: await harness.repo.getGenerationAllowance({ context }) });
 unwrap({ outcome: await harness.repo.setGenerationAllowance({ context, settings: { ...settings, amount: { minorUnits: 750, currency: "USD" } } }) });
 const reopened = createSqlSafetyRepo({ ...harness.time, db: harness.sqlite!.port, observer: { observe() {} } });
 expect(await reopened.snapshot({ context, accountId: "account" })).toMatchObject({ ok: true, value: { halted: true } });
 expect(await reopened.getGenerationAllowance({ context })).toMatchObject({ ok: true, value: { amount: { minorUnits: 750 }, revision: 1 } });
 expect(harness.sqlite!.db.prepare("SELECT kind FROM safety_journal ORDER BY sequence").all()).toEqual([{ kind: "account_halted" }, { kind: "allowance_setting_changed" }]);
 harness.close();
});
it("corrupt durable financial state fails closed rather than resetting allowance", async () => {
 const harness = createHarness({ backend: "sql" });
 unwrap({ outcome: await harness.repo.halt({ context, adAccountId: "account" }) });
 harness.sqlite!.db.prepare("UPDATE safety_state SET payload = ?").run('{"settings":{}}');
 expect(await harness.repo.getGenerationAllowance({ context })).toMatchObject({ ok: false, error: { code: "unavailable" } });
 harness.close();
});
it("deduplicates repeated settlement evidence in the append-only financial journal", async () => {
 const harness = createHarness({ backend: "sql" });
 const request = generationRequest().generation;
 const reservation = unwrap({ outcome: await harness.repo.reserveGeneration({ context, ...request, expectedKind: "normal_write", expectedRevision: 0 }) });
 const settlement = { reservationId: reservation.reservationId, observationId: "charge", actual: { minorUnits: 500, currency: "USD" } };
 unwrap({ outcome: await harness.repo.settleGeneration({ context, settlement }) });
 unwrap({ outcome: await harness.repo.settleGeneration({ context, settlement }) });
 expect(harness.sqlite!.db.prepare("SELECT COUNT(*) AS count FROM safety_journal WHERE kind = 'generation_cost_observed'").get()).toMatchObject({ count: 1 });
 harness.close();
});
it("a failed SQL observer still returns a typed boundary error", async () => {
 const harness = createHarness({ backend: "sql" });
 const repo = createSqlSafetyRepo({ ...harness.time, db: harness.sqlite!.port, observer: { observe() { throw new Error("observer unavailable"); } } });
 await expect(repo.getGenerationAllowance({ context })).resolves.toMatchObject({ ok: false, error: { code: "unavailable" } });
 harness.close();
});

const confirmationFixtures: ReturnType<typeof sqliteFixture>[] = [];
const reopeners = new WeakMap<object, () => ReturnType<typeof createSqlConfirmationExchange>>();
afterEach(() => { for (const fixture of confirmationFixtures.splice(0)) fixture.close(); });
it.each(["SQLITE_BUSY", "query_failed", "23505"])("preserves the storage error code %s without exposing driver messages", async code => {
 const time = timing();
 const port = createSqlConfirmationExchange({ ...time, db: { async transaction() {
  throw Object.assign(new Error("secret SQL parameters"), { code });
 } } });
 const result = await port.present({ context, request: spendRequest() });
 expect(result).toMatchObject({ ok: false, error: { code: "unavailable", message: `Confirmation storage unavailable (${code}); no authority granted`, retryable: false } });
 expect(JSON.stringify(result)).not.toContain("secret SQL parameters");
});
it("preserves the wrapped SQLite error code and rolls back a failed card insert", async () => {
 const sqlite = sqliteFixture(); confirmationFixtures.push(sqlite);
 sqlite.db.exec("CREATE TRIGGER card_fault BEFORE INSERT ON safety_confirmations BEGIN SELECT RAISE(ABORT, 'secret SQL parameters'); END");
 const time = timing();
 const port = createSqlConfirmationExchange({ ...time, db: sqlite.port });
 const result = await port.present({ context, request: spendRequest() });
 expect(result).toMatchObject({ ok: false, error: { code: "unavailable", message: "Confirmation storage unavailable (query_failed/SQLITE_CONSTRAINT_TRIGGER); no authority granted", retryable: false } });
 expect(JSON.stringify(result)).not.toContain("secret SQL parameters");
 expect(sqlite.db.prepare("SELECT COUNT(*) AS count FROM safety_confirmations").get()).toEqual({ count: 0 });
});
ConfirmationExchangePortSuite({
 create(input) {
  const sqlite = sqliteFixture(); confirmationFixtures.push(sqlite);
  const time = timing();
  function open() {
   const port = createSqlConfirmationExchange({ ...time, db: sqlite.port, ...input });
   reopeners.set(port, open); return port;
  }
  return open();
 },
 reopen({ port }) { return reopeners.get(port)!(); },
});
it("does not reoffer broad choices from a stored paid-generation card", async () => {
 const sqlite = sqliteFixture(); confirmationFixtures.push(sqlite);
 const port = createSqlConfirmationExchange({ ...timing(), db: sqlite.port });
 const request = generationRequest({ amount: 80 });
 const card = unwrap({ outcome: await port.present({ context, request }) });
 sqlite.db.prepare("UPDATE safety_confirmations SET payload=json_set(payload,'$.card.allowedChoices',json(?)) WHERE card_id=?")
  .run(JSON.stringify(["allow", "allow_chat", "always_allow", "cancel"]), card.cardId);
 const expected = { ...card, allowedChoices: ["allow", "cancel"] };
 expect(await port.get({ context, cardId: card.cardId })).toEqual({ ok: true, value: expected });
 expect(await port.list({ context, query: { limit: 1 } })).toEqual({ ok: true, value: { items: [expected], cursor: null } });
 expect(await port.confirm({ context, approver, response: { cardId: card.cardId, operationId: card.operationId,
  argumentsDigest: card.argumentsDigest, choice: "always_allow" } })).toMatchObject({ ok: false, error: { code: "forbidden" } });
});
it("SQL confirmation expiry and corrupt storage fail closed after reopening", async () => {
 const sqlite = sqliteFixture(); confirmationFixtures.push(sqlite);
 const time = timing();
 const original = createSqlConfirmationExchange({ ...time, db: sqlite.port, ttlMs: 10 });
 const card = unwrap({ outcome: await original.present({ context, request: spendRequest() }) });
 const reopened = createSqlConfirmationExchange({ ...time, db: sqlite.port });
 time.setNow({ now: time.clock.now({}) + 10 });
 expect(await reopened.list({ context, query: { limit: 100 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
 expect(await reopened.confirm({ context, approver, response: { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: "allow" } })).toMatchObject({ ok: false, error: { code: "expired" } });
 sqlite.db.prepare("UPDATE safety_confirmations SET payload=?").run("{broken");
 expect(await reopened.get({ context, cardId: card.cardId })).toMatchObject({ ok: false, error: { code: "unavailable", retryable: false } });
});

it("SQL revoke keeps an expired unanswered card readable and drops a waiting one", async () => {
 const sqlite = sqliteFixture(); confirmationFixtures.push(sqlite);
 const time = timing();
 const port = createSqlConfirmationExchange({ ...time, db: sqlite.port, ttlMs: 10 });
 const waiting = unwrap({ outcome: await port.present({ context, request: spendRequest({ operationId: "waiting" }) }) });
 const expired = unwrap({ outcome: await port.present({ context, request: spendRequest({ operationId: "expired" }) }) });
 unwrap({ outcome: await port.revoke({ context, cardId: waiting.cardId, retainDecision: true }) });
 expect(await port.get({ context, cardId: waiting.cardId })).toEqual({ ok: true, value: null });
 time.setNow({ now: expired.expiresAt });
 unwrap({ outcome: await port.revoke({ context, cardId: expired.cardId, retainDecision: true }) });
 expect(await port.get({ context, cardId: expired.cardId, includeDecision: true })).toEqual({ ok: true, value: expired });
 expect(await port.confirm({ context, approver, response: { cardId: expired.cardId, operationId: expired.operationId,
  argumentsDigest: expired.argumentsDigest, choice: "allow" } })).toMatchObject({ ok: false, error: { code: "expired" } });
});

it("persists identity and answer time across reopen and rejects old or malformed identity", async () => {
 const sqlite = sqliteFixture(); confirmationFixtures.push(sqlite);
 const time = timing();
 const port = createSqlConfirmationExchange({ ...time, db: sqlite.port });
 const request = spendRequest();
 const card = unwrap({ outcome: await port.present({ context, request }) });
 const response = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: "allow" as const };
 unwrap({ outcome: await port.confirm({ context, response, approver }) });
 const stored = JSON.parse((sqlite.db.prepare("SELECT payload FROM safety_confirmations").get() as { payload: string }).payload);
 expect(stored.answer).toEqual({ response, approver, answeredAt: time.clock.now({}) });
 expect(stored.choice).toBeUndefined();
 const reopened = createSqlConfirmationExchange({ ...time, db: sqlite.port });
 const dispatch = { context, request: { ...request, approvalId: card.cardId, policyRevision: 0 }, classification: "spend" as const };
 expect(await reopened.verify(dispatch)).toEqual({ ok: true, value: undefined });
 for (const bad of [{ reference: undefined, code: "unavailable" }, { reference: { kind: "local_token", ownerId: "owner" }, code: "unavailable" }, { reference: { ...approver, ownerId: "other" }, code: "forbidden" }]) {
  sqlite.db.prepare("UPDATE safety_confirmations SET payload=?").run(JSON.stringify({ ...stored, answer: { ...stored.answer, approver: bad.reference } }));
  expect(await reopened.verify(dispatch)).toMatchObject({ ok: false, error: { code: bad.code } });
 }
 const { answer: _answer, ...old } = stored;
 sqlite.db.prepare("UPDATE safety_confirmations SET payload=?").run(JSON.stringify({ ...old, choice: "allow" }));
 expect(await reopened.verify(dispatch)).toMatchObject({ ok: false, error: { code: "unavailable" } });
});

it("rolls answer and append back together on failed Outcomes and thrown audit/update faults", async () => {
 const sqlite = sqliteFixture(); confirmationFixtures.push(sqlite);
 sqlite.db.exec("CREATE TABLE approval_evidence (payload TEXT NOT NULL)");
 const time = timing();
 let fault: "outcome" | "throw" | "none" = "outcome";
 const port = createSqlConfirmationExchange({ ...time, db: sqlite.port, async recordAnswer({ session, answer }) {
  await session.query({ text: "INSERT INTO approval_evidence (payload) VALUES ($1)", values: [JSON.stringify(answer)] });
  if (fault === "throw") throw new Error("fixture audit fault");
  if (fault === "outcome") return { ok: false, error: { code: "unavailable", message: "Audit unavailable", retryable: false } };
  return { ok: true, value: undefined };
 } });
 const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
 const response = { cardId: card.cardId, operationId: card.operationId, argumentsDigest: card.argumentsDigest, choice: "allow" as const };
 for (const mode of ["outcome", "throw"] as const) {
  fault = mode;
  expect(await port.confirm({ context, response, approver })).toMatchObject({ ok: false, error: { code: "unavailable" } });
  expect(sqlite.db.prepare("SELECT status FROM safety_confirmations").get()).toEqual({ status: "pending" });
  expect(sqlite.db.prepare("SELECT COUNT(*) AS count FROM approval_evidence").get()).toEqual({ count: 0 });
 }
 fault = "none";
 sqlite.db.exec("CREATE TRIGGER answer_fault BEFORE UPDATE ON safety_confirmations BEGIN SELECT RAISE(IGNORE); END");
 expect(await port.confirm({ context, response, approver })).toMatchObject({ ok: false, error: { code: "unavailable", message: "Approval answer update failed" } });
 expect(sqlite.db.prepare("SELECT COUNT(*) AS count FROM approval_evidence").get()).toEqual({ count: 0 });
 sqlite.db.exec("DROP TRIGGER answer_fault");
 unwrap({ outcome: await port.confirm({ context, response, approver }) });
 expect(sqlite.db.prepare("SELECT COUNT(*) AS count FROM approval_evidence").get()).toEqual({ count: 1 });
});
