import { useEffect, useState, type FormEvent } from 'react';
import { z } from 'zod';
import { capabilityCatalog, resultsProviderSchema, type TimeWindow } from '@open-marketing/contracts';
import type { MeasureProps } from './measure.hooks.js';

const inputSchema = capabilityCatalog['traffic.summary.v1'].input;
const overviewSchema = z.object({
  window: inputSchema.shape.window,
  rows: z.array(z.object({ channel: z.string(), visitors: z.number().int().nonnegative() })).max(50),
  newLeads: z.number().int().nonnegative().nullable(),
  notices: z.array(z.string()).max(3),
  providers: z.array(resultsProviderSchema).max(8).optional(),
  providersLimited: z.boolean().optional(),
});
type Overview = z.infer<typeof overviewSchema>;
type State = { kind: 'idle' | 'loading' | 'failed' | 'invalid' } | { kind: 'loaded'; overview: Overview };

function isoDay({ epoch }: { epoch: number }) {
  return new Date(epoch).toISOString().slice(0, 10);
}

export function formatWindow({ window }: { window: TimeWindow }) {
  return isoDay({ epoch: window.start }) + ' – ' + isoDay({ epoch: window.end - 1 });
}

export function useResultsOverview({ api, runtime }: Pick<MeasureProps, 'api' | 'runtime'>) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [period] = useState(() => {
    const end = Math.floor(runtime.clock.now({}) / 86_400_000) * 86_400_000;
    return { end: isoDay({ epoch: end }), start: isoDay({ epoch: Math.max(0, end - 30 * 86_400_000) }) };
  });
  const [controller, setController] = useState<AbortController>();
  useEffect(() => () => controller?.abort(), [controller]);

  async function load({ input, signal }: { input: z.infer<typeof inputSchema>; signal: AbortSignal }) {
    try {
      const response = await api.tool?.({ call: { name: 'om_results_overview', input, operationId: runtime.ids.next({}) }, signal });
      if (signal.aborted) return;
      const parsed = overviewSchema.safeParse(response?.ok && response.value.status === 'completed' ? response.value.output : undefined);
      const overview = parsed.data;
      const sameWindow = overview?.window.start === input.window.start && overview.window.end === input.window.end;
      setState(sameWindow ? { kind: 'loaded', overview } : { kind: 'failed' });
    } catch { /* Only the current window can receive a failed overview state. */
      if (!signal.aborted) setState({ kind: 'failed' });
    }
  }

  // Form events use React's callback signature.
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (state.kind === 'loading') return;
    const form = new FormData(event.currentTarget);
    const input = inputSchema.safeParse({ window: { start: Date.parse(String(form.get('start'))), end: Date.parse(String(form.get('end'))) } });
    if (!input.success) { setState({ kind: 'invalid' }); return; }
    const active = runtime.abort();
    setController(active);
    setState({ kind: 'loading' });
    void load({ input: input.data, signal: active.signal });
  }

  return { state, period, submit };
}
