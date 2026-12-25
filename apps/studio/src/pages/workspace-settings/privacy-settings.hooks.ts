import { idSchema } from '@open-marketing/contracts';
import { useEffect, useState } from 'react';
import { z } from 'zod';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

const requestSchema = z.object({
  requestId: idSchema, status: z.enum(['pending', 'complete', 'failed']),
  phase: z.enum(['plan', 'externalRemoval', 'purgeLocal', 'attest']),
  summary: z.object({ state: z.string().max(4096), note: z.string().max(4096) }),
});
type Request = z.infer<typeof requestSchema>;
const phaseLabel: Record<Request['phase'], string> = {
  plan: 'Planning', externalRemoval: 'Removing from connected accounts', purgeLocal: 'Deleting here', attest: 'Finishing up',
};

export function erasurePhase({ request }: { request: Request }) {
  if (request.status === 'complete') return 'Done';
  if (request.status === 'failed') return 'Could not finish';
  return phaseLabel[request.phase];
}

export function usePrivacySettings({ api, runtime }: { api: StudioApiPort; runtime: StudioRuntime }) {
  const [input, setInput] = useState('');
  const [request, setRequest] = useState<Request>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [controller, setController] = useState<AbortController>();
  useEffect(() => () => controller?.abort(), [controller]);

  function change({ value }: { value: string }) {
    setInput(value);
    setRequest(undefined);
    setError(false);
  }

  async function read({ requestId, signal }: { requestId: string; signal: AbortSignal }) {
    try {
      const result = await api.tool?.({ call: { name: 'om_privacy_status', input: { requestId }, operationId: runtime.ids.next({}) }, signal });
      if (signal.aborted) return;
      const parsed = requestSchema.safeParse(result?.ok && result.value.status === 'completed' ? result.value.output : undefined);
      if (parsed.success && parsed.data.requestId === requestId) setRequest(parsed.data);
      else setError(true);
    } catch {
      if (!signal.aborted) setError(true);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  function check() {
    const requestId = idSchema.safeParse(input.trim());
    if (busy || !requestId.success) return;
    const active = runtime.abort();
    setController(active);
    setBusy(true);
    setRequest(undefined);
    setError(false);
    void read({ requestId: requestId.data, signal: active.signal });
  }

  return { input, change, request, error, busy, check, valid: idSchema.safeParse(input.trim()).success };
}

export function requestErasurePrompt({ openPrompt, text }: { openPrompt(input: { text: string }): void; text: string }) {
  return () => openPrompt({ text });
}
