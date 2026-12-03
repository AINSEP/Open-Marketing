import { useEffect, useRef, useState } from 'react';
import type { z } from 'zod';
import { confirmationCardSchema, parseBoundary, toolCallSchema, toolOperationSchema } from '@open-marketing/contracts';
import type { ConfirmationCard, Outcome, ToolCall, ToolOperation } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from './types.js';

type Dependencies = { api: StudioApiPort; runtime: StudioRuntime };
export interface AddonOperation extends Dependencies {
  card: ConfirmationCard | null;
  waiting: boolean;
  run<T>(input: { name: string; input: unknown; schema: z.ZodType<T> }): Promise<Outcome<T>>;
}
type Pending = { operationId: string; cardId?: string; signal: AbortSignal; show(input: { card: ConfirmationCard | null }): void };

/** One write, followed by scoped receipt reads. A lost response keeps the original operation locked. */
export function useAddonOperation(required: Dependencies): AddonOperation {
  const [card, setCard] = useState<ConfirmationCard | null>(null);
  const [waiting, setWaiting] = useState(false);
  const active = useRef<AbortController | null>(null);
  useEffect(() => { setCard(null); setWaiting(false); return () => active.current?.abort(); }, [required.api, required.runtime]);
  const run = async <T>(input: { name: string; input: unknown; schema: z.ZodType<T> }): Promise<Outcome<T>> => {
    if (active.current || !required.api.tool) return actionFailure({ message: 'Operation unavailable.' });
    const operationId = required.runtime.ids.next({});
    const call = parseBoundary({ schema: toolCallSchema, input: { name: input.name, input: input.input, operationId } });
    if (!call.ok) return call;
    const controller = required.runtime.abort();
    active.current = controller; setWaiting(true);
    try {
      const result = await submitAddon({ ...required, call: call.value, signal: controller.signal, show: ({ card: next }) => setCard(next) });
      return result.ok ? parseBoundary({ schema: input.schema, input: result.value }) : result;
    } finally {
      active.current = null;
      if (!controller.signal.aborted) { setCard(null); setWaiting(false); }
    }
  };
  return { run, card, waiting, api: required.api, runtime: required.runtime };
}

async function submitAddon(required: Dependencies & Omit<Pending, 'operationId' | 'cardId'> & { call: ToolCall }): Promise<Outcome<unknown>> {
  const { api, call, signal } = required;
  const reply = await api.tool?.({ call, signal }).catch(() => undefined);
  if (reply?.ok && reply.value.status === 'completed') return { ok: true, value: reply.value.output };
  if (reply && !reply.ok && ['invalid_input', 'unauthenticated', 'forbidden', 'cancelled', 'expired', 'conflict', 'limit_exceeded', 'not_implemented'].includes(reply.error.code)) return reply;
  const cardId = reply?.ok && reply.value.status === 'pending' && reply.value.operationId === call.operationId ? reply.value.cardId : undefined;
  return pollAddon({ ...required, operationId: call.operationId, cardId });
}

async function pollAddon(required: Dependencies & Pending): Promise<Outcome<unknown>> {
  const { api, operationId, signal } = required;
  let shown = await showAddonCard(required);
  while (!signal.aborted) {
    const receipt = await scopedReceipt({ api, operationId, signal });
    const settled = receipt && addonResult({ receipt });
    if (settled) return settled;
    const cardId = receipt?.status === 'pending' ? receipt.cardId : undefined;
    if (receipt && cardId !== shown) shown = await showAddonCard({ ...required, cardId });
    await required.runtime.timers.wait({ delayMs: 1000, signal });
  }
  return actionFailure({ message: 'Operation cancelled.' });
}

async function scopedReceipt(required: { api: StudioApiPort; operationId: string; signal: AbortSignal }): Promise<ToolOperation | undefined> {
  const { api, operationId, signal } = required;
  const result = await api.operation?.({ operationId, signal }).catch(() => undefined);
  const receipt = result?.ok ? toolOperationSchema.safeParse(result.value) : undefined;
  if (receipt?.success && receipt.data.operationId === operationId) return receipt.data;
}

function addonResult(required: { receipt: ToolOperation }): Outcome<unknown> | undefined {
  const { receipt } = required;
  switch (receipt.status) {
    case 'completed': return { ok: true, value: receipt.output };
    case 'failed': return { ok: false, error: receipt.error };
    case 'cancelled': case 'interrupted': return actionFailure({ message: 'Operation cancelled.' });
    case 'unknown': case 'pending': return;
  }
}

async function showAddonCard(required: Dependencies & Pending): Promise<string | undefined> {
  if (required.signal.aborted) return;
  required.show({ card: null });
  if (!required.cardId) return;
  const result = await required.api.approvalCard?.({ cardId: required.cardId, signal: required.signal }).catch(() => undefined);
  const parsed = result?.ok ? confirmationCardSchema.safeParse(result.value) : undefined;
  if (required.signal.aborted || !parsed?.success || parsed.data.cardId !== required.cardId || parsed.data.operationId !== required.operationId) return;
  required.show({ card: parsed.data });
  return parsed.data.cardId;
}

function actionFailure(required: { message: string }): Outcome<never> {
  return { ok: false, error: { code: 'unavailable', message: required.message, retryable: false } };
}
