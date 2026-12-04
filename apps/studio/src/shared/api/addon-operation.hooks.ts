import { useEffect, useMemo, useRef, useState } from 'react';
import type { z } from 'zod';
import { createStudioToolOperations } from './tool-operation.js';
import type { StudioApiPort, StudioRuntime } from './types.js';

/** Add-on forms share the shell's operation lifecycle and cancel their observation on unmount. */
export function useAddonOperation(required: { api: StudioApiPort; runtime: StudioRuntime }) {
  const source = required.api.toolOperations;
  const operations = useMemo(() => source ?? createStudioToolOperations(), [source]);
  const [waiting, setWaiting] = useState(false);
  const current = useRef<AbortController | null>(null);
  useEffect(() => { setWaiting(false); return () => { current.current?.abort(); current.current = null; }; }, [required.api, required.runtime]);
  async function run<T>(input: { name: string; input: unknown; schema: z.ZodType<T>; target?: string; settleUnknown?: true }) {
    if (current.current) return { ok: false as const, error: { code: 'conflict' as const, message: 'Operation already pending.', retryable: false } };
    const controller = required.runtime.abort();
    current.current = controller;
    setWaiting(true);
    try { return await operations.run({ ...required, ...input, signal: controller.signal }); }
    finally { if (current.current === controller) { current.current = null; setWaiting(false); } }
  }
  return { run, waiting };
}
