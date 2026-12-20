import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ApprovalResponse, CallContext, ConfirmationCard } from "@open-marketing/contracts";
import { createSqlConfirmationExchange } from "../index.js";
import { approver, context, NOW, spendRequest, sqliteFixture, timing, unwrap } from "./fixtures.js";

function responseFor(required: { card: ConfirmationCard; choice?: ApprovalResponse["choice"] }): ApprovalResponse {
 const { cardId, operationId, argumentsDigest } = required.card;
 return { cardId, operationId, argumentsDigest, choice: required.choice ?? "allow" };
}

describe("durable confirmation", () => {
 let sqlite: ReturnType<typeof sqliteFixture>;
 let time: ReturnType<typeof timing>;

 beforeEach(() => { sqlite = sqliteFixture(); time = timing(); });
 afterEach(() => sqlite.close());

 function open() {
  return createSqlConfirmationExchange({ ...time, db: sqlite.port });
 }

 function storedRow() {
  return sqlite.db.prepare("SELECT status, payload FROM safety_confirmations").get() as { status: string; payload: string };
 }

 it("round-trips seeded nested reviewed cards across adapter reopen", async () => {
  const port = open();
  let seed = 1201;
  const reviewed = [];
  for (let index = 0; index < 12; index++) {
   seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
   const argumentsValue = { group: "batch-" + index, rows: [{ budget: seed % 500 }, { budget: seed % 1000 }] };
   const request = spendRequest({ operationId: "round-trip-" + index, arguments: argumentsValue });
   const policyRevision = index + 1;
   const card = unwrap({ outcome: await port.present({ context, request, policyRevision }) });
   reviewed.push({ card: structuredClone(card), request, policyRevision });
   card.arguments.rows = [];
  }
  const reopened = open();
  const persisted = sqlite.db.prepare("SELECT payload FROM safety_confirmations ORDER BY rowid").all() as { payload: string }[];
  const expectedPayloads = reviewed.map(({ card, request, policyRevision }) => ({
   context, request, card, revision: policyRevision, answer: null,
  }));
  expect(persisted.map(row => JSON.parse(row.payload))).toEqual(expectedPayloads);
  for (const { card } of reviewed) {
   expect(await reopened.get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
  }
 });

 it("keeps test spend charged after revocation and adapter reopen", async () => {
  const agent: CallContext = { ...context, runId: "test-run", principal: { kind: "agent", runId: "test-run", agentInstanceId: "test-instance" } };
  const testApprover = { kind: "test_agent" as const, runId: "test-run", agentInstanceId: "test-instance" };
  const request = spendRequest();
  const testSpendBudget = request.envelope.moneyExposure!.amount.minorUnits;
  const port = createSqlConfirmationExchange({ ...time, db: sqlite.port, testSpendBudget });
  const first = unwrap({ outcome: await port.present({ context: agent, request }) });
  expect(await open().confirm({ context: agent, approver: testApprover, response: responseFor({ card: first }) })).toMatchObject({ ok: false });
  expect(await port.confirm({ context: agent, approver: testApprover, response: responseFor({ card: first }) })).toMatchObject({ ok: true });
  expect(await open().verify({ context: agent, request: { ...request, approvalId: first.cardId, policyRevision: 0 }, classification: "spend" }))
   .toMatchObject({ ok: false, error: { code: "forbidden" } });
  expect(await port.revoke({ context: agent, cardId: first.cardId })).toMatchObject({ ok: true });
  const reopened = createSqlConfirmationExchange({ ...time, db: sqlite.port, testSpendBudget });
  const second = unwrap({ outcome: await reopened.present({ context: agent, request: spendRequest({ operationId: "second-test-spend" }) }) });
  expect(await reopened.confirm({ context: agent, approver: testApprover, response: responseFor({ card: second }) }))
   .toMatchObject({ ok: false, error: { code: "forbidden" } });
 });

 it("returns a null cursor when the last pending card exactly fills the page", async () => {
  const port = open();
  const first = unwrap({ outcome: await port.present({ context, request: spendRequest({ operationId: "one" }) }) });
  const second = unwrap({ outcome: await port.present({ context, request: spendRequest({ operationId: "two" }) }) });
  expect(await open().list({ context, query: { limit: 2 } })).toEqual({
   ok: true, value: { items: [first, second], cursor: null },
  });
 });

 it("rolls back a failed insert and persists the exact card on retry", async () => {
  const port = open();
  const request = spendRequest();
  sqlite.db.exec("CREATE TRIGGER reject_card BEFORE INSERT ON safety_confirmations BEGIN SELECT RAISE(ABORT,'fixture fault'); END");
  expect(await port.present({ context, request })).toEqual({
   ok: false, error: {
    code: "unavailable", message: "Confirmation storage unavailable (query_failed/SQLITE_CONSTRAINT_TRIGGER); no authority granted", retryable: false,
   },
  });
  expect(await port.list({ context, query: { limit: 1 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
  sqlite.db.exec("DROP TRIGGER reject_card");
  const card = unwrap({ outcome: await port.present({ context, request }) });
  expect(card.arguments).toEqual(request.arguments);
  expect(await open().get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
 });

 it("reports only the two innermost safe error codes from a nested transaction failure", async () => {
  const driver = Object.assign(new Error("private driver details"), { code: "SQLITE_BUSY" });
  const wrapper = Object.assign(new Error("driver wrapper", { cause: driver }), { code: "query_failed" });
  const unsafe = Object.assign(new Error("unsafe wrapper", { cause: wrapper }), { code: "sql private query" });
  const outer = Object.assign(new Error("outer transaction", { cause: unsafe }), { code: "transaction_failed" });
  const port = createSqlConfirmationExchange({ ...time, db: { async transaction() { throw outer; } } });
  expect(await port.get({ context, cardId: "requested-card" })).toEqual({
   ok: false, error: { code: "unavailable", message: "Confirmation storage unavailable (query_failed/SQLITE_BUSY); no authority granted", retryable: false },
  });
 });

 it("rejects an oversized persisted card and reads it after its payload is restored", async () => {
  const port = open();
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const { payload } = storedRow();
  sqlite.db.prepare("UPDATE safety_confirmations SET payload=?").run(" ".repeat(262_144) + payload);
  expect(await open().get({ context, cardId: card.cardId })).toEqual({
   ok: false, error: { code: "unavailable", message: "Confirmation storage unavailable (transaction_failed); no authority granted", retryable: false },
  });
  sqlite.db.prepare("UPDATE safety_confirmations SET payload=?").run(payload);
  expect(await open().get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
 });

 it("keeps a cancelled confirmation pending so the owner can retry it", async () => {
  const port = open();
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const input = { context, approver, response: responseFor({ card }) };
  expect(await port.confirm(input, { signal: AbortSignal.abort() })).toEqual({
   ok: false, error: { code: "cancelled", message: "Confirmation cancelled", retryable: false },
  });
  expect(await open().list({ context, query: { limit: 1 } })).toEqual({ ok: true, value: { items: [card], cursor: null } });
  expect(await open().confirm(input)).toEqual({ ok: true, value: undefined });
 });

 it("preserves a durable cancellation when a second response tries to allow the card", async () => {
  const port = open();
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const response = responseFor({ card, choice: "cancel" });
  unwrap({ outcome: await port.confirm({ context, approver, response }) });
  expect(await open().confirm({ context, approver, response: responseFor({ card }) })).toEqual({
   ok: false, error: { code: "conflict", message: "Card response is immutable", retryable: false },
  });
  const row = storedRow();
  expect(row.status).toBe("answered");
  expect(JSON.parse(row.payload).answer).toEqual({ response, approver, answeredAt: NOW });
 });

 // Regression: queued SQL presentation snapshots the invoking scope, so a later caller edit cannot re-home the reviewed card.
 it("persists a queued presentation in the workspace that invoked it", async () => {
  const port = open();
  const caller = structuredClone(context);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const active = sqlite.port.transaction({ async work() {
   entered.resolve();
   await release.promise;
   return { ok: true, value: undefined };
  } });
  await entered.promise;
  const presenting = port.present({ context: caller, request: spendRequest() });
  caller.scope.workspaceId = "different-workspace";
  release.resolve();
  await active;
  const card = unwrap({ outcome: await presenting });
  const reopened = open();
  expect({
   original: await reopened.get({ context, cardId: card.cardId }),
   later: await reopened.get({ context: caller, cardId: card.cardId }),
  }).toEqual({ original: { ok: true, value: card }, later: { ok: true, value: null } });
 });

 it("accepts the final card at the durable scope limit and rejects the next one", async () => {
  const port = open();
  const existing = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const { payload } = storedRow();
  sqlite.db.prepare(`
   WITH RECURSIVE card_sequence(idx) AS (VALUES(1) UNION ALL SELECT idx + 1 FROM card_sequence WHERE idx < 9998)
   INSERT INTO safety_confirmations (owner_id, workspace_id, card_id, status, expires_at, payload)
   SELECT ?, ?, 'seed-' || idx, 'pending', ?, json_set(?, '$.card.cardId', 'seed-' || idx) FROM card_sequence
  `).run(context.scope.ownerId, context.scope.workspaceId, existing.expiresAt, payload);
  const last = unwrap({ outcome: await port.present({ context, request: spendRequest({ operationId: "last-slot" }) }) });
  expect(last.operationId).toBe("last-slot");
  expect(await port.present({ context, request: spendRequest({ operationId: "over-limit" }) })).toEqual({
   ok: false, error: { code: "limit_exceeded", message: "Confirmation capacity reached", retryable: false },
  });
  expect(await open().get({ context, cardId: last.cardId })).toEqual({ ok: true, value: last });
 });

 it("denies restored authority when the stored answer digest differs from the card", async () => {
  const port = open();
  const request = spendRequest();
  const card = unwrap({ outcome: await port.present({ context, request }) });
  unwrap({ outcome: await port.confirm({ context, approver, response: responseFor({ card }) }) });
  sqlite.db.prepare("UPDATE safety_confirmations SET payload=json_set(payload, '$.answer.response.argumentsDigest', ?)").run("f".repeat(64));
  expect(await open().verify({
   context, request: { ...request, approvalId: card.cardId, policyRevision: 0 }, classification: "spend",
  })).toEqual({
   ok: false, error: { code: "forbidden", message: "Frozen dispatch differs from confirmed authority", retryable: false },
  });
 });
 it("rejects a card whose constituent payload exceeds durable storage and permits a valid retry", async () => {
  const port = open();
  const request = spendRequest({ operationId: "durable-payload" });
  const large = spendRequest({ arguments: { content: "x".repeat(18_000) } });
  const child = {
   arguments: large.arguments, pluginDigest: large.pluginDigest, schemaFingerprint: large.schemaFingerprint,
   envelope: { ...large.envelope, effects: ["write" as const], moneyExposure: null, requiredLimit: null },
  };
  expect(await port.present({ context, request: { ...request, pausedCampaignCalls: Array(16).fill(child) } })).toEqual({
   ok: false, error: { code: "limit_exceeded", message: "Card storage bound exceeded", retryable: false },
  });
  expect(await open().list({ context, query: { limit: 1 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
  const card = unwrap({ outcome: await port.present({ context, request }) });
  expect(await open().get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
 });

 it("rejects an empty card key without hiding the exact stored card", async () => {
  const port = open();
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  expect(await open().get({ context, cardId: "" })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
  });
  expect(await open().get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
 });
 it("reports an uncoded storage failure without leaking the private message", async () => {
  const port = createSqlConfirmationExchange({ ...time, db: { async transaction() { throw new Error("private SQL and values"); } } });
  expect(await port.get({ context, cardId: "requested-card" })).toEqual({
   ok: false, error: { code: "unavailable", message: "Confirmation storage unavailable; no authority granted", retryable: false },
  });
 });

 it("rejects stale reviewed values before creating durable pending authority", async () => {
  const port = open();
  const reviewed = spendRequest();
  const request = { ...reviewed, arguments: { ...reviewed.arguments, budget: 601 } };
  expect(await port.present({ context, request })).toEqual({
   ok: false, error: { code: "forbidden", message: "Reviewed values differ from argument digest", retryable: false },
  });
  expect(await open().list({ context, query: { limit: 1 } })).toEqual({ ok: true, value: { items: [], cursor: null } });
 });

 it("rejects an empty revocation key and preserves the pending card", async () => {
  const port = open();
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  expect(await port.revoke({ context, cardId: "" })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
  });
  expect(await open().get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
 });
});
