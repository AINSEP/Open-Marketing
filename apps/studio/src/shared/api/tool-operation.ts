import { canonicalizeArguments, confirmationCardSchema, parseBoundary, toolCallSchema, toolOperationSchema, toolResultSchema } from '@open-marketing/contracts';
import type { ConfirmationCard, Outcome, ToolCall, ToolOperation, ToolResult } from '@open-marketing/contracts';
import type { z } from 'zod';
import { readOnlyTools } from './read-tools.js';
import type { StudioToolOperationInput, StudioToolOperations, StudioTrace } from './types.js';

type Dependencies = Pick<StudioToolOperationInput<unknown>, 'api' | 'runtime'>;
type Attempt = { call: ToolCall; controller: AbortController; trace: StudioTrace; expiresAt: number; busy: boolean; report?: boolean; cardId?: string };
type Poll = Dependencies & { settleUnknown?: true; attempt: Attempt; trace: StudioTrace; show(card: { value: ConfirmationCard | null }): void };
type Settlement = { settled: boolean; result: Outcome<unknown> };
export const emptyOperationReview: ReturnType<StudioToolOperations['getSnapshot']> = { card: null, unconfirmedId: null };
const operationLifetimeMs = 3_600_000;
const refusals = new Set(['invalid_input', 'unauthenticated', 'forbidden', 'cancelled', 'expired', 'conflict', 'not_implemented']);

/** One review queue and bounded reconciliation state for this Studio instance. */
export function createStudioToolOperations(): StudioToolOperations {
  const attempts = new Map<string, Attempt>();
  const cards = new Map<Attempt, ConfirmationCard | null>();
  const listeners = new Set<() => void>();
  let current = emptyOperationReview;
  function publish(): void {
    const queue = [...cards.values()];
    const card = current.card && queue.includes(current.card) ? current.card : queue.find(entry => entry !== null) ?? null;
    const unconfirmedId = [...attempts.values()].findLast(attempt => attempt.report)?.call.operationId ?? null;
    if (card === current.card && unconfirmedId === current.unconfirmedId) return;
    current = { card, unconfirmedId };
    for (const listener of listeners) listener();
  }
  async function run<T>(input: StudioToolOperationInput<T>): Promise<Outcome<T>> {
    if (!input.api.tool) return failure({ code: 'unavailable', message: 'Operation unavailable.' });
    if (input.signal?.aborted) return failure({ code: 'cancelled', message: 'Operation cancelled.' });
    const key = JSON.stringify([input.name, input.target]);
    const previous = attempts.get(key);
    if (previous?.busy) return failure({ code: 'conflict', message: 'Operation already pending: ' + previous.call.operationId });
    if (!previous && attempts.size >= 100) return failure({ code: 'unavailable', message: 'Reconcile unconfirmed operations before starting another.' });
    const call = parseBoundary({ schema: toolCallSchema, input: { name: input.name, input: input.input, operationId: previous?.call.operationId ?? input.runtime.ids.next({}) } });
    if (!call.ok) return call;
    const controller = input.runtime.abort();
    const trace = previous?.trace ?? input.trace ?? { correlationId: call.value.operationId, traceId: input.runtime.ids.next({}) };
    const attempt: Attempt = { call: previous?.call ?? call.value, controller, trace, busy: true,
      expiresAt: previous?.expiresAt ?? input.runtime.clock.now({}) + operationLifetimeMs, cardId: previous?.cardId };
    attempts.set(key, attempt);
    cards.set(attempt, null);
    publish();
    const result = await execute({ ...input, trace, attempt, reconcile: !!previous, show: ({ value }) => { cards.set(attempt, value); publish(); } })
      .catch(() => /* A lost response leaves the original operation unconfirmed. */ unconfirmed({ operationId: attempt.call.operationId }));
    cards.delete(attempt);
    attempt.busy = false;
    // A read leaves nothing to reconcile, so the next run sends it again.
    const open = !result.settled && !readOnlyTools.has(input.name);
    attempt.report = open && !input.signal?.aborted;
    if (!open) attempts.delete(key);
    publish();
    return parseSettlement({ call: call.value, attempt, result, schema: input.schema });
  }
  return { run, getSnapshot: () => current,
    subscribe({ listener }: { listener: () => void }) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    dispose() { for (const attempt of attempts.values()) attempt.controller.abort(); attempts.clear(); cards.clear(); publish(); },
  };
}

function parseSettlement<T>({ call, attempt, result, schema }: { call: ToolCall; attempt: Attempt; result: Settlement; schema: z.ZodType<T> }): Outcome<T> {
  if (result.settled && !sameInput({ expected: attempt.call.input, actual: call.input }))
    return failure({ code: 'conflict', message: 'Previous operation settled: ' + call.operationId + '. Refresh before submitting the changed request.' });
  return result.result.ok ? parseBoundary({ schema, input: result.result.value }) : result.result;
}

function sameInput({ expected, actual }: { expected: unknown; actual: unknown }): boolean {
  const left = canonicalizeArguments({ arguments: expected });
  const right = canonicalizeArguments({ arguments: actual });
  return left.ok && right.ok && left.value === right.value;
}

async function execute(input: Poll & { signal?: AbortSignal; reconcile: boolean }): Promise<Settlement> {
  const { attempt, runtime, api, trace } = input;
  const abort = () => attempt.controller.abort();
  const signal = attempt.controller.signal;
  input.signal?.addEventListener('abort', abort, { once: true });
  const remaining = Math.max(0, attempt.expiresAt - runtime.clock.now({}));
  const timer = runtime.timers.schedule({ delayMs: remaining || 15000, callback: abort });
  try {
    let reply: Outcome<ToolResult> | undefined;
    if (!input.reconcile) {
      reply = await api.tool?.({ call: attempt.call, signal, trace }).catch(() => { /* A lost reply can follow acceptance. Reconcile by operation ID before any other action. */ return undefined; });
      const settled = reply && posted({ reply, attempt });
      if (settled && !signal.aborted) return settled;
    }
    const receipt = await poll(input).catch(() => { /* A failed poll preserves the unconfirmed receipt and the attempt identity. */ return undefined; });
    return receipt ?? unconfirmed({ operationId: attempt.call.operationId, reply });
  } finally {
    input.signal?.removeEventListener('abort', abort);
    runtime.timers.cancel({ handle: timer });
  }
}

function posted({ reply, attempt }: { reply: Outcome<ToolResult>; attempt: Attempt }): Settlement | undefined {
  // A read the server could not answer has no receipt to wait for; its own error is the answer.
  if (!reply.ok) return refusals.has(reply.error.code) || readOnlyTools.has(attempt.call.name) ? { settled: true, result: reply } : undefined;
  const result = toolResultSchema.safeParse(reply.value);
  if (!result.success) return;
  if (result.data.status === 'completed') return { settled: true, result: { ok: true, value: result.data.output } };
  if (result.data.operationId === attempt.call.operationId) attempt.cardId = result.data.cardId;
}

async function poll(input: Poll): Promise<Settlement | undefined> {
  const { api, runtime, attempt, trace } = input;
  const { operationId } = attempt.call;
  const { signal } = attempt.controller;
  let shown: ConfirmationCard | null = null;
  while (!signal.aborted) {
    const receipt = await scopedReceipt({ api, operationId, signal, trace });
    if (!receipt) break;
    const result = terminal({ receipt, settleUnknown: input.settleUnknown });
    if (result) return result;
    const review = await pendingCard({ ...input, receipt, shown });
    if (!review.ok || signal.aborted) break;
    shown = review.value;
    input.show({ value: shown });
    const until = Math.min(attempt.expiresAt, shown?.expiresAt ?? attempt.expiresAt);
    if (until <= runtime.clock.now({})) break;
    await runtime.timers.wait({ delayMs: Math.min(1000, until - runtime.clock.now({})), signal });
  }
}

async function scopedReceipt({ api, operationId, signal, trace }: Pick<Dependencies, 'api'> & { operationId: string; signal: AbortSignal; trace: StudioTrace }): Promise<ToolOperation | undefined> {
  const read = await api.operation?.({ operationId, signal, trace }).catch(() => { /* Missing readback leaves the operation unsettled. */ return undefined; });
  const receipt = toolOperationSchema.safeParse(read?.ok ? read.value : undefined);
  if (!signal.aborted && receipt.success && receipt.data.operationId === operationId) return receipt.data;
}

async function pendingCard(input: Poll & { receipt: ToolOperation; shown: ConfirmationCard | null }): Promise<Outcome<ConfirmationCard | null>> {
  if (input.receipt.status !== 'pending') return failure({ code: 'unavailable', message: 'Pending receipt unavailable.' });
  const { cardId } = input.receipt;
  if (!cardId) return { ok: true, value: null };
  if (cardId === input.shown?.cardId) return { ok: true, value: input.shown };
  const card = input.attempt.cardId && input.attempt.cardId !== cardId ? null : await readCard({ ...input, cardId });
  return card ? { ok: true, value: card } : failure({ code: 'unavailable', message: 'Approval card unavailable.' });
}

function terminal({ receipt, settleUnknown }: { receipt: ToolOperation; settleUnknown?: true }): Settlement | undefined {
  switch (receipt.status) {
    case 'completed': return { settled: true, result: { ok: true, value: receipt.output } };
    case 'unknown': return settleUnknown ? { settled: false, result: { ok: false, error: receipt.error } } : undefined;
    case 'failed': return { settled: true, result: { ok: false, error: receipt.error } };
    case 'cancelled': case 'interrupted': return { settled: true, result: failure({ code: 'cancelled', message: 'Operation cancelled.' }) };
    default: return undefined;
  }
}

async function readCard({ api, attempt, runtime, trace, cardId }: Poll & { cardId?: string }): Promise<ConfirmationCard | null> {
  if (!cardId) return null;
  const found = await api.approvalCard?.({ cardId, signal: attempt.controller.signal, trace }).catch(() => { /* A card read failure must never invent a substitute card. */ return undefined; });
  const parsed = confirmationCardSchema.safeParse(found?.ok ? found.value : undefined);
  if (!parsed.success) return null;
  const card = parsed.data;
  if (card.cardId !== cardId || card.operationId !== attempt.call.operationId || card.arguments.tool !== attempt.call.name || card.expiresAt <= runtime.clock.now({})) return null;
  if (!sameInput({ expected: attempt.call.input, actual: card.arguments.input })) return null;
  attempt.cardId = cardId;
  return card;
}

function failure({ code, message }: { code: 'cancelled' | 'conflict' | 'unavailable'; message: string }): Outcome<never> {
  return { ok: false, error: { code, message, retryable: false } };
}

function unconfirmed({ operationId, reply }: { operationId: string; reply?: Outcome<ToolResult> }): Settlement {
  const diagnostic = reply?.ok === false ? reply.error : undefined;
  const message = 'Operation outcome unconfirmed: ' + operationId + '. Reconcile before submitting again.';
  const result = diagnostic ? { ok: false as const, error: { ...diagnostic, message: diagnostic.message + ' ' + message } }
    : failure({ code: 'unavailable', message });
  return { settled: false, result };
}
