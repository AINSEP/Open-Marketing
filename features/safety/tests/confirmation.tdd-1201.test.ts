import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ApprovalResponse, CallContext, ConfirmationCard } from "@open-marketing/contracts";
import { createMemoryConfirmationExchange, mayAnswer } from "../index.js";
import type { CampaignConstituent, EffectRequest, FrozenDispatchRequest, MemoryConfirmationExchange } from "../index.js";
import { approver, context, generationRequest, NOW, spendRequest, timing, unwrap } from "./fixtures.js";

const allowed = { ok: true, value: undefined };
const authorityDenied = {
 ok: false, error: { code: "forbidden", message: "Frozen dispatch differs from confirmed authority", retryable: false },
};
const responseDenied = {
 ok: false, error: { code: "forbidden", message: "Response differs from exact card or choices", retryable: false },
};
const jiniUser = { kind: "jini_user", userId: "authenticated-user" } as const;

function responseFor(required: { card: ConfirmationCard; choice?: ApprovalResponse["choice"] }): ApprovalResponse {
 const { cardId, operationId, argumentsDigest } = required.card;
 return { cardId, operationId, argumentsDigest, choice: required.choice ?? "allow" };
}

function writeRequest(): EffectRequest {
 const seed = spendRequest();
 return { ...seed, envelope: { ...seed.envelope, effects: ["write"], moneyExposure: null, requiredLimit: null } };
}

async function answered(required: {
 port: MemoryConfirmationExchange; request?: EffectRequest; choice?: ApprovalResponse["choice"]; revision?: number;
}) {
 const request = required.request ?? spendRequest();
 const policyRevision = required.revision ?? 0;
 const card = unwrap({ outcome: await required.port.present({ context, request, policyRevision }) });
 const response = responseFor({ card, choice: required.choice });
 unwrap({ outcome: await required.port.confirm({ context, approver, response }) });
 return { context, request: { ...request, approvalId: card.cardId, policyRevision }, classification: card.classification };
}

describe("exact confirmation", () => {
 it("keeps the irreversible mark on the stored card only when asked", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const request = writeRequest();
  const marked = unwrap({ outcome: await port.present({ context, request, irreversible: true }) });
  const plain = unwrap({ outcome: await port.present({ context, request, irreversible: false }) });
  expect(unwrap({ outcome: await port.get({ context, cardId: marked.cardId }) })?.irreversible).toBe(true);
  expect(unwrap({ outcome: await port.get({ context, cardId: plain.cardId }) })).not.toHaveProperty("irreversible");
 });
 it("binds canonical object ordering and changed array values to the reviewed digest", async () => {
  const port = createMemoryConfirmationExchange(timing());
  let seed = 1201;
  for (let index = 0; index < 24; index++) {
   seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
   const a = seed % 1000;
   const z = (seed >>> 8) % 10;
   const digest = createHash("sha256").update(JSON.stringify({ a: { p: a, q: z }, z: [a, z] })).digest("hex");
   const argumentsValue = { z: [a, z], a: { q: z, p: a } };
   const request = spendRequest({ arguments: argumentsValue });
   request.envelope.argumentsDigest = digest;
   const card = unwrap({ outcome: await port.present({ context, request }) });
   expect(card.argumentsDigest).toBe(digest);
   argumentsValue.z = [a, z + 1];
   expect(await port.present({ context, request })).toEqual({
    ok: false, error: { code: "forbidden", message: "Reviewed values differ from argument digest", retryable: false },
   });
  }
 });

 it("rejects a contradictory presentation scope and accepts a valid retry", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const request = spendRequest();
  const forged = { ...context, scope: { ...context.scope, ownerId: "another-owner" } };
  expect(await port.present({ context: forged, request })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Invalid approval request", retryable: false },
  });
  expect(unwrap({ outcome: await port.present({ context, request }) }).operationId).toBe(request.envelope.operationId);
 });

 it("preserves nested reviewed values across caller and returned-card edits", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const argumentsValue = { message: { body: "Reviewed", recipients: ["alpha", "beta"] } };
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest({ arguments: argumentsValue }) }) });
  argumentsValue.message.body = "Replaced";
  card.arguments.message = { body: "Edited card", recipients: [] };
  const restored = unwrap({ outcome: await port.get({ context, cardId: card.cardId }) });
  expect(restored?.arguments).toEqual({ message: { body: "Reviewed", recipients: ["alpha", "beta"] } });
 });

 it("rejects a response for another operation and audits the corrected response", async () => {
  const time = timing();
  const port = createMemoryConfirmationExchange(time);
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const response = responseFor({ card });
  expect(await port.confirm({ context, approver, response: { ...response, operationId: "different-operation" } })).toEqual(responseDenied);
  expect(await port.confirm({ context, approver, response })).toEqual(allowed);
  expect(time.answers).toEqual([{ context, answer: { response, approver, answeredAt: NOW } }]);
 });

 it("rejects a response with a different digest and accepts the reviewed digest", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const request = spendRequest();
  const card = unwrap({ outcome: await port.present({ context, request }) });
  const response = responseFor({ card });
  expect(await port.confirm({ context, approver, response: { ...response, argumentsDigest: "d".repeat(64) } })).toEqual(responseDenied);
  expect(await port.confirm({ context, approver, response })).toEqual(allowed);
  expect(await port.verify({
   context, request: { ...request, approvalId: card.cardId, policyRevision: 0 }, classification: "spend",
  })).toEqual(allowed);
 });

 it("denies an exact dispatch after the owner cancels its card", async () => {
  const port = createMemoryConfirmationExchange(timing());
  expect(await port.verify(await answered({ port, choice: "cancel" }))).toEqual(authorityDenied);
 });

 it("denies a changed policy revision after an exact approval", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const dispatch = await answered({ port, revision: 7 });
  expect(await port.verify(dispatch)).toEqual(allowed);
  expect(await port.verify({ ...dispatch, request: { ...dispatch.request, policyRevision: 8 } })).toEqual(authorityDenied);
 });

 it("denies a changed classification after an exact approval", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const dispatch = await answered({ port });
  expect(await port.verify(dispatch)).toEqual(allowed);
  expect(await port.verify({ ...dispatch, classification: "write" })).toEqual(authorityDenied);
 });

 it("expires confirmed authority at the exact deadline", async () => {
  const time = timing();
  const port = createMemoryConfirmationExchange({ ...time, ttlMs: 10 });
  const dispatch = await answered({ port });
  time.setNow({ now: NOW + 9 });
  expect(await port.verify(dispatch)).toEqual(allowed);
  time.setNow({ now: NOW + 10 });
  expect(await port.verify(dispatch)).toEqual({
   ok: false, error: { code: "expired", message: "Authority expired", retryable: false },
  });
 });

 it("keeps a chat grant confined to the run that reviewed it", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const dispatch = await answered({ port, request: writeRequest(), choice: "allow_chat" });
  const changed = { ...dispatch.request, arguments: { name: "next draft within admitted tool" } };
  expect(await port.verify({ ...dispatch, request: changed })).toEqual(allowed);
  expect(await port.verify({ ...dispatch, context: { ...context, runId: "next-run" }, request: changed })).toEqual(authorityDenied);
 });

 const driftCases: { field: string; change(input: EffectRequest): EffectRequest }[] = [
  { field: "operation scope", change: input => ({ ...input, operationScope: "another-tool.v1" }) },
  { field: "plugin", change: input => ({ ...input, pluginDigest: "d".repeat(64) }) },
  { field: "schema", change: input => ({ ...input, schemaFingerprint: "e".repeat(64) }) },
  { field: "connection", change: input => ({ ...input, envelope: { ...input.envelope, connectionId: "different-connection" } }) },
  { field: "account", change: input => ({ ...input, envelope: { ...input.envelope, accountId: "different-account" } }) },
  { field: "effects", change: input => ({ ...input, envelope: { ...input.envelope, effects: ["read"] } }) },
 ];
 it.each(driftCases)("denies $field drift on an always-allow grant", async ({ change }) => {
  const port = createMemoryConfirmationExchange(timing());
  const dispatch = await answered({ port, request: writeRequest(), choice: "always_allow" });
  const { approvalId, policyRevision, ...request } = dispatch.request;
  expect(await port.verify(dispatch)).toEqual(allowed);
  expect(await port.verify({ ...dispatch, request: { ...change(request), approvalId, policyRevision } })).toEqual(authorityDenied);
 });

 it("denies configuration drift on a free-generation grant", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const request = generationRequest({ amount: 0 });
  const dispatch = await answered({ port, request, choice: "always_allow" });
  const configurationDigest = "d".repeat(64);
  const generation = {
   request: { ...request.generation.request, configurationDigest },
   quote: { ...request.generation.quote, modelConfigurationDigest: configurationDigest },
  };
  expect(await port.verify(dispatch)).toEqual(allowed);
  expect(await port.verify({ ...dispatch, request: { ...dispatch.request, generation } })).toEqual(authorityDenied);
 });

 it("rejects a competing answer while the first answer is being audited", async () => {
  const time = timing();
  const release = Promise.withResolvers<void>();
  const port = createMemoryConfirmationExchange({ ...time, async recordAnswer(input) {
   await release.promise;
   return time.recordAnswer(input);
  } });
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const response = responseFor({ card });
  const first = port.confirm({ context, approver, response });
  const second = port.confirm({ context, approver, response: { ...response, choice: "cancel" } });
  release.resolve();
  expect(await second).toEqual({
   ok: false, error: { code: "conflict", message: "Card answer pending", retryable: false },
  });
  expect(await first).toEqual(allowed);
  expect(time.answers).toEqual([{ context, answer: { response, approver, answeredAt: NOW } }]);
 });

 it("records a Jini owner identity with the exact reviewed response", async () => {
  const time = timing();
  const port = createMemoryConfirmationExchange(time);
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const response = responseFor({ card });
  expect(await port.confirm({ context, response, approver: jiniUser })).toEqual(allowed);
  expect(time.answers).toEqual([{ context, answer: { response, approver: jiniUser, answeredAt: NOW } }]);
 });

 it("denies a Jini identity when its authenticated owner is in another workspace", () => {
  const caller = { ...context, scope: { ...context.scope, workspaceId: "another-workspace" } };
  expect(mayAnswer({ card: { scope: context.scope }, approver: { context: caller, reference: jiniUser } })).toEqual({
   ok: false, error: { code: "forbidden", message: "Approver differs from card scope", retryable: false },
  });
 });

 it("cancels an aborted pending-card list and returns the same card on retry", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const query = { context, query: { limit: 1 } };
  expect(await port.list(query, { signal: AbortSignal.abort() })).toEqual({
   ok: false, error: { code: "cancelled", message: "Card read cancelled", retryable: false },
  });
  expect(await port.list(query)).toEqual({ ok: true, value: { items: [card], cursor: null } });
 });

 it("preserves existing reviewed values when memory presentation reaches capacity", { timeout: 60_000 }, async () => {
  const port = createMemoryConfirmationExchange(timing());
  const request = spendRequest();
  const first = unwrap({ outcome: await port.present({ context, request }) });
  for (let index = 1; index < 10_000; index++) unwrap({ outcome: await port.present({ context, request }) });
  expect(await port.present({ context, request })).toEqual({
   ok: false, error: { code: "limit_exceeded", message: "Confirmation capacity reached", retryable: false },
  });
  expect(await port.get({ context, cardId: first.cardId })).toEqual({ ok: true, value: first });
 });

 it("requires an owner even when a Jini reference has the right workspace", () => {
  const caller: CallContext = { ...context, principal: { kind: "service", serviceId: "worker" } };
  expect(mayAnswer({ card: { scope: context.scope }, approver: { context: caller, reference: jiniUser } })).toEqual({
   ok: false, error: { code: "forbidden", message: "Confirmation requires scoped owner", retryable: false },
  });
 });

 it("denies changed frozen arguments with the original envelope digest", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const dispatch = await answered({ port });
  const request = { ...dispatch.request, arguments: { ...dispatch.request.arguments, budget: 601 } };
  expect(await port.verify({ ...dispatch, request })).toEqual(authorityDenied);
 });
 it("denies dispatch when the chat grant was created without a run", async () => {
  const { runId: _runId, ...unscoped } = context;
  const port = createMemoryConfirmationExchange(timing());
  const request = writeRequest();
  const card = unwrap({ outcome: await port.present({ context: unscoped, request }) });
  const response = responseFor({ card, choice: "allow_chat" });
  unwrap({ outcome: await port.confirm({ context: unscoped, response, approver }) });
  expect(await port.verify({
   context: unscoped, request: { ...request, approvalId: card.cardId, policyRevision: 0 }, classification: "write",
  })).toEqual(authorityDenied);
 });

 const constituentCases: { field: string; change(input: {
  reference: NonNullable<FrozenDispatchRequest["campaignApproval"]>; classification: ConfirmationCard["classification"];
 }): { reference: NonNullable<FrozenDispatchRequest["campaignApproval"]>; classification: ConfirmationCard["classification"] } }[] = [
  { field: "parent operation", change: input => ({ ...input, reference: { ...input.reference, operationId: "different-parent" } }) },
  { field: "parent digest", change: input => ({ ...input, reference: { ...input.reference, argumentsDigest: "d".repeat(64) } }) },
  { field: "dispatch classification", change: input => ({ ...input, classification: "spend" }) },
 ];
 it.each(constituentCases)("denies $field drift for an otherwise exact campaign constituent", async ({ change }) => {
  const port = createMemoryConfirmationExchange(timing());
  const { operationScope: _scope, ...seed } = writeRequest();
  const child: CampaignConstituent = { ...seed, envelope: { ...seed.envelope, operationId: "non-serving-child" } };
  const args = { calls: [child] };
  const reviewed: EffectRequest = { ...spendRequest({ operationId: "parent", arguments: args }), pausedCampaignCalls: [child] };
  const parent = await answered({ port, request: reviewed });
  const reference = {
   operationId: parent.request.envelope.operationId, argumentsDigest: parent.request.envelope.argumentsDigest, index: 0,
  };
  const request = { ...child, approvalId: parent.request.approvalId, policyRevision: 0, campaignApproval: reference };
  expect(await port.verify({ context, request, classification: "write" })).toEqual(allowed);
  const drift = change({ reference, classification: "write" });
  expect(await port.verify({
   context, request: { ...request, campaignApproval: drift.reference }, classification: drift.classification,
  })).toEqual(authorityDenied);
 });
 it("restricts pending-card listings to the authenticated owner", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const caller: CallContext = { ...context, principal: { kind: "service", serviceId: "worker" } };
  const query = { limit: 1 };
  expect(await port.list({ context: caller, query })).toEqual({
   ok: false, error: { code: "forbidden", message: "Card reads require scoped owner", retryable: false },
  });
  expect(await port.list({ context, query })).toEqual({ ok: true, value: { items: [card], cursor: null } });
 });

 it("rejects an empty memory card key at the read boundary", async () => {
  const port = createMemoryConfirmationExchange(timing());
  expect(await port.get({ context, cardId: "" })).toEqual({
   ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
  });
 });

 it("restricts a known exact card to owner reads", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const caller: CallContext = { ...context, principal: { kind: "service", serviceId: "worker" } };
  expect(await port.get({ context: caller, cardId: card.cardId })).toEqual({
   ok: false, error: { code: "forbidden", message: "Card reads require scoped owner", retryable: false },
  });
  expect(await port.get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
 });

 it("rejects revocation from a caller whose owner identity contradicts scope", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const caller: CallContext = { ...context, principal: { kind: "owner", ownerId: "another-owner" } };
  expect(await port.revoke({ context: caller, cardId: card.cardId })).toEqual({
   ok: false, error: { code: "forbidden", message: "Revocation requires scoped authority", retryable: false },
  });
  expect(await port.get({ context, cardId: card.cardId })).toEqual({ ok: true, value: card });
 });

 it("paginates pending cards in lexical identifier order across digit boundaries", async () => {
  const port = createMemoryConfirmationExchange(timing());
  const cards = [];
  for (let index = 1; index <= 12; index++) {
   cards.push(unwrap({ outcome: await port.present({ context, request: spendRequest({ operationId: "approval-" + index }) }) }));
  }
  const cursor = "fixture-12";
  expect(await port.list({ context, query: { limit: 4 } })).toEqual({
   ok: true, value: { items: [cards[0], cards[9], cards[10], cards[11]], cursor },
  });
  expect(await port.list({ context, query: { limit: 8, cursor } })).toEqual({
   ok: true, value: { items: cards.slice(1, 9), cursor: null },
  });
 });

 it("rejects an invalid audit timestamp and records the exact response on retry", async () => {
  const time = timing();
  const port = createMemoryConfirmationExchange(time);
  const card = unwrap({ outcome: await port.present({ context, request: spendRequest() }) });
  const input = { context, approver, response: responseFor({ card }) };
  time.setNow({ now: -1 });
  expect(await port.confirm(input)).toEqual({
   ok: false, error: { code: "invalid_input", message: "Boundary validation failed", retryable: false },
  });
  expect(time.answers).toEqual([]);
  time.setNow({ now: NOW });
  expect(await port.confirm(input)).toEqual(allowed);
  expect(time.answers).toEqual([{ context, answer: { response: input.response, approver, answeredAt: NOW } }]);
 });
});
