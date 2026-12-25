import { useEffect, useRef, useState } from 'react';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';
import { savedText, type savedTextInput } from '../../features/saved-text/model.js';

export function useSaveReply({ api, runtime, input }: { api: StudioApiPort; runtime: StudioRuntime; input: ReturnType<typeof savedTextInput.parse> }) {
  const [status, setStatus] = useState<'saving' | 'saved' | 'failed'>();
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  async function save() {
    if (active.current) return;
    const controller = runtime.abort();
    const { signal } = controller;
    active.current = controller;
    setStatus('saving');
    try {
      const response = await api.tool?.({ call: { name: 'om_copy_save', input, operationId: runtime.ids.next({}) }, signal });
      if (signal.aborted) return;
      const saved = savedText.safeParse(response?.ok && response.value.status === 'completed' ? response.value.output : undefined);
      setStatus(saved.data?.id === input.id ? 'saved' : 'failed');
    } catch {
      if (!signal.aborted) setStatus('failed');
    } finally { active.current = null; }
  }
  return { status, save };
}
