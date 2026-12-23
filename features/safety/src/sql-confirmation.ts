/** Durable exact cards over the server's serialized transaction port; no driver or effects at import. */
import type { CallContext, CallOptions, ClockPort, IdPort, Outcome, ConfirmationCard, Page } from "@open-marketing/contracts";
import { parseBoundary } from "@open-marketing/contracts";
import type { ConfirmationExchangePort } from "./ports.js";
import type { SafetySqlDatabase, SafetySqlSession } from "./sql.js";
import { cardListSchema, cardReadSchema, cardRevokeSchema, confirmInputSchema, currentConfirmationCard, makeAnswer, makeCard, storedCardSchema, validateAnswer, testApprovalCost, validateAuthority } from "./confirmation.js";
import type { ApprovalAnswer, StoredCard } from "./confirmation.js";
import { failure, success, validContext } from "./rules.js";
import { z } from "zod";

/** Retain a bounded driver code without exposing its SQL, parameters or raw message. */
const storageErrorSchema = z.object({ code: z.string().regex(/^[A-Za-z0-9_]{1,64}$/) });

/** Bounded cause walk (<=4); keep the innermost driver code and its immediate wrapper, so a transaction
 * owner's outer body-failure wrapper cannot hide the underlying SQL error code. @complexity O(1). */
function storageCodes(required: { cause: unknown }): string[] {
 const codes: string[] = [];
 let current = required.cause;
 for (let depth = 0; depth < 4 && current !== undefined && current !== null; depth++) {
  const parsed = storageErrorSchema.safeParse(current);
  if (parsed.success) codes.push(parsed.data.code);
  current = current instanceof Error ? current.cause : undefined;
 }
 return codes.slice(-2);
}
/** Parse bounded database payloads before restoring authority. @complexity O(b), b <=256KiB. */
function readCard(required: { row: Readonly<Record<string, unknown>> }): StoredCard {
 if (typeof required.row.payload !== "string" || required.row.payload.length > 262144) throw new Error("Invalid card storage");
 return storedCardSchema.parse(JSON.parse(required.row.payload));
}
/** Scoped indexed lookup; the transaction caller owns serialization. @complexity O(b) payload parsing. */
async function loadCard(required: { session: SafetySqlSession; context: CallContext; cardId: string }): Promise<StoredCard | undefined> {
 const result = await required.session.query({ text: "SELECT payload FROM safety_confirmations WHERE owner_id=$1 AND workspace_id=$2 AND card_id=$3", values: [required.context.scope.ownerId, required.context.scope.workspaceId, required.cardId] });
 return result.rows[0] ? readCard({ row: result.rows[0] }) : undefined;
}
/** Immutable answers and scoped revocation share the memory adapter's validation.
 * The supplied db must serialize transactions; SQL/storage failures grant no authority.
 * The db must roll back returned failed Outcomes as well as thrown storage errors.
 * @example createSqlConfirmationExchange({ db: safetyDb, clock, ids, recordAnswer });
 * @complexity Reads <=101 cards/page; <=10,000 retained cards/scope, <=256KiB/card.
 */
export function createSqlConfirmationExchange(required: { db: SafetySqlDatabase; clock: ClockPort; ids: IdPort; ttlMs?: number; testSpendBudget?: number; recordAnswer(required: { session: SafetySqlSession; context: CallContext; answer: ApprovalAnswer }): Promise<Outcome<void>> }): ConfirmationExchangePort {
 /** Map driver exceptions to a typed denial; server db instrumentation retains correlation IDs. */
 async function transact<T>(input: { context: CallContext; ownerOnly?: boolean; execute(required: { session: SafetySqlSession }): Promise<Outcome<T>> }, options?: CallOptions): Promise<Outcome<T>> {
  if (!validContext(input)) return failure({ message: "Invalid confirmation scope" });
  if (options?.signal?.aborted) return failure({ code: "cancelled", message: "Confirmation cancelled" });
  try { return await required.db.transaction({ work: input.execute }); }
  catch (cause) {
   const codes = storageCodes({ cause });
   const code = codes.length ? ` (${codes.join("/")})` : "";
   return failure({ code: "unavailable", message: `Confirmation storage unavailable${code}; no authority granted` });
  }
 }
 return {
  async list(input, options) {
   const parsed = parseBoundary({ schema: cardListSchema, input });
   if (!parsed.ok) return parsed;
   const { context, query } = parsed.value;
   return transact<Page<ConfirmationCard>>({ context, ownerOnly: true, execute: async ({ session }) => {
    const result = await session.query({ text: "SELECT payload FROM safety_confirmations WHERE owner_id=$1 AND workspace_id=$2 AND status='pending' AND expires_at>$3 AND card_id>$4 ORDER BY card_id LIMIT $5", values: [context.scope.ownerId, context.scope.workspaceId, required.clock.now({}), query.cursor ?? "", query.limit + 1] });
    const cards = result.rows.map(row => currentConfirmationCard(readCard({ row })));
    const items = cards.slice(0, query.limit);
    return success({ value: { items, cursor: cards.length > query.limit ? items.at(-1)!.cardId : null } });
   } }, options);
  },
  async get(input, options) {
   const parsed = parseBoundary({ schema: cardReadSchema, input });
   if (!parsed.ok) return parsed;
   return transact<ConfirmationCard | null>({ context: input.context, ownerOnly: true, execute: async ({ session }) => {
    const stored = await loadCard({ ...input, session });
    return success({ value: stored ? currentConfirmationCard(stored, parsed.value) : null });
   } }, options);
  },
  async present(input, options) {
   const created = makeCard({ ...required, ...input });
   if (!created.ok) return created;
   const stored = created.value;
   const payload = JSON.stringify(stored);
   if (payload.length > 262144) return failure({ code: "limit_exceeded", message: "Card storage bound exceeded" });
   const context = structuredClone(input.context);
   const { ownerId, workspaceId } = context.scope;
   return transact<ConfirmationCard>({ context, execute: async ({ session }) => {
    const count = await session.query({ text: "SELECT COUNT(*) AS total FROM safety_confirmations WHERE owner_id=$1 AND workspace_id=$2", values: [ownerId, workspaceId] });
    const total = Number(count.rows[0]?.total);
    if (!Number.isSafeInteger(total) || total < 0) return failure({ code: "unavailable", message: "Invalid confirmation capacity" });
    if (total >= 10000) return failure({ code: "limit_exceeded", message: "Confirmation capacity reached" });
    await session.query({ text: "INSERT INTO safety_confirmations (owner_id, workspace_id, card_id, status, expires_at, payload) VALUES ($1,$2,$3,'pending',$4,$5)", values: [ownerId, workspaceId, stored.card.cardId, stored.card.expiresAt, payload] });
    return success({ value: stored.card });
   } }, options);
  },
  async confirm(input, options) {
   const parsed = parseBoundary({ schema: confirmInputSchema, input });
   if (!parsed.ok) return parsed;
   const { context, response, approver } = parsed.value;
   return transact<void>({ context, execute: async ({ session }) => {
    const stored = await loadCard({ context, cardId: response.cardId, session });
    const now = required.clock.now({});
    const testSpendRemaining = approver.kind === "test_agent" && required.testSpendBudget !== undefined
     ? await remainingTestSpend({ session, context, budget: required.testSpendBudget }) : undefined;
    const checked = validateAnswer({ ...parsed.value, stored, now, testSpendRemaining });
    if (!checked.ok) return checked;
    const answer = makeAnswer({ response, approver, answeredAt: now });
    if (!answer.ok) return answer;
    stored!.answer = answer.value;
    const updated = await session.query({ text: "UPDATE safety_confirmations SET status='answered', payload=$1 WHERE owner_id=$2 AND workspace_id=$3 AND card_id=$4 RETURNING card_id", values: [JSON.stringify(stored), context.scope.ownerId, context.scope.workspaceId, response.cardId] });
    if (updated.rows.length !== 1 || updated.rows[0]?.card_id !== response.cardId) return failure({ code: "unavailable", message: "Approval answer update failed" });
    return required.recordAnswer({ session, ...structuredClone({ context, answer: answer.value }) });
   } }, options);
  },
  verify: (input, options) => transact<void>({ context: input.context, execute: async ({ session }) => {
   const stored = await loadCard({ context: input.context, cardId: input.request.approvalId, session });
   return validateAuthority({ ...input, stored, now: required.clock.now({}), allowTestAnswer: required.testSpendBudget !== undefined });
  } }, options),
  revoke: (input, options) => transact<void>({ context: input.context, execute: async ({ session }) => {
   const parsed = parseBoundary({ schema: cardRevokeSchema, input });
   if (!parsed.ok) return parsed;
   const values = [input.context.scope.ownerId, input.context.scope.workspaceId, input.cardId, input.retainDecision ? 1 : 0];
   // With retainDecision, an unanswered card that already expired stays readable so the chat can say so. It cannot be answered.
   await session.query({ text: `UPDATE safety_confirmations SET expires_at=0, payload=json_set(payload,'$.card.expiresAt',0)
    WHERE owner_id=$1 AND workspace_id=$2 AND card_id=$3 AND (json_extract(payload,'$.answer.approver.kind')='test_agent'
     OR ($4=1 AND status='answered'))`, values });
   await session.query({ text: `DELETE FROM safety_confirmations WHERE owner_id=$1 AND workspace_id=$2 AND card_id=$3
    AND coalesce(json_extract(payload,'$.answer.approver.kind'),'')<>'test_agent' AND ($4=0 OR (status<>'answered' AND expires_at>$5))`, values: [...values, required.clock.now({})] });
   return success({ value: undefined });
  } }, options),
 };
}

/** Card answers and spend reservations commit in the same workspace transaction. */
async function remainingTestSpend({ session, context, budget }: { session: SafetySqlSession; context: CallContext; budget: number }): Promise<number> {
 const result = await session.query({ text: "SELECT payload FROM safety_confirmations WHERE owner_id=$1 AND workspace_id=$2 AND json_extract(payload,'$.answer.approver.kind')='test_agent'",
  values: [context.scope.ownerId, context.scope.workspaceId] });
 return result.rows.reduce((remaining, row) => remaining - (testApprovalCost(readCard({ row })) ?? budget), budget);
}
