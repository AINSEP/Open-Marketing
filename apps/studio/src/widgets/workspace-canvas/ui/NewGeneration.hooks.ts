import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { z } from 'zod';
import { moneySchema } from '@open-marketing/contracts';
import type { StudioApiPort, StudioRuntime } from '../../../shared/api/index.js';
import { useAddonOperation } from '../../../shared/api/addon-operation.hooks.js';
import { decimalAmount } from '../../../shared/money/index.js';
import { useHashSelection } from '../../../shared/ui/hash-selection.hooks.js';

export interface NewGenerationProps { readonly api: StudioApiPort; readonly runtime: StudioRuntime; readonly sample: boolean }

/** The Dashboard tile deep link that opens this form on Creative -> Generations. */
export const newImageHref = '#creative?tab=generations&new=image';
const generationLifetimeMs = 900_000;
const receiptSchema = z.object({ generationId: z.string().min(1), status: z.string() });
const statusSchema = z.object({ generationId: z.string().min(1), state: z.string(), quotedCost: moneySchema.optional(), actualCost: moneySchema.nullable().optional() });
type Status = z.infer<typeof statusSchema>;
type Phase = 'idle' | 'working' | 'pending' | 'succeeded' | 'stopped';

/** Pending generations may be cancelled; only a finished-without-asset generation may be retried. */
function phaseOf(required: { state: string }): Phase {
  if (required.state === 'succeeded') return 'succeeded';
  return ['failed', 'cancelled', 'denied', 'expired'].includes(required.state) ? 'stopped' : 'pending';
}

export function formatQuote(required: { cost?: Status['quotedCost'] }): string | undefined {
  const cost = required.cost;
  if (!cost) return undefined;
  const amount = decimalAmount({ money: cost });
  return cost.currency === 'USD' ? '$' + amount : amount + ' ' + cost.currency;
}

/** The form calls the same server tool as chat, so the server's review card and quote apply unchanged.
 * Retry starts a new operation with the same prompt; it never re-sends a settled operation.
 */
export function useNewGeneration(props: NewGenerationProps) {
  const operation = useAddonOperation(props);
  const requested = useHashSelection({ page: 'creative', key: 'new' }) === 'image';
  const field = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (requested) field.current?.focus(); }, [requested]);
  const [prompt, setPrompt] = useState('');
  const [phase, setPhase] = useState<Phase>('idle');
  const [status, setStatus] = useState<Status>();
  const [message, setMessage] = useState('');
  const fail = (input: { message: string }): void => { setMessage(input.message); setPhase(status ? phaseOf(status) : 'idle'); };
  async function readStatus(input: { generationId: string }): Promise<void> {
    const read = await operation.run({ name: 'om_creative_status', input, schema: statusSchema, target: input.generationId });
    if (!read.ok) { fail({ message: read.error.message }); return; }
    setStatus(read.value); setPhase(phaseOf(read.value)); setMessage('');
  }
  async function generate(): Promise<void> {
    const text = prompt.trim();
    if (!text || props.sample || operation.waiting) return;
    setPhase('working'); setMessage(''); setStatus(undefined);
    const input = { prompt: text, surface: 'image', model: 'sandbox', rightsEvidenceId: 'owner-prompt-' + props.runtime.ids.next({}),
      deadlineAt: props.runtime.clock.now({}) + generationLifetimeMs };
    const created = await operation.run({ name: 'om_creative_generate', input, schema: receiptSchema });
    if (!created.ok) { fail({ message: created.error.message }); return; }
    await readStatus({ generationId: created.value.generationId });
  }
  async function cancel(): Promise<void> {
    if (!status || operation.waiting) return;
    setPhase('working');
    const cancelled = await operation.run({ name: 'om_creative_cancel', input: { generationId: status.generationId }, schema: statusSchema, target: status.generationId });
    if (!cancelled.ok) { fail({ message: cancelled.error.message }); return; }
    setStatus(cancelled.value); setPhase(phaseOf(cancelled.value));
  }
  const submit = (event: FormEvent<HTMLFormElement>): void => { event.preventDefault(); void generate(); };
  const refresh = (): void => { if (status) void readStatus({ generationId: status.generationId }); };
  return {
    field, prompt, change: ({ value }: { value: string }) => setPrompt(value), submit, phase, message, refresh,
    busy: phase === 'working' || operation.waiting, canGenerate: !props.sample && prompt.trim().length > 0 && phase !== 'working',
    generationId: status?.generationId, state: status?.state, quote: formatQuote({ cost: status?.quotedCost }),
    cancel: phase === 'pending' ? () => { void cancel(); } : undefined,
    retry: phase === 'stopped' ? () => { void generate(); } : undefined,
  };
}
