import { useEffect, useRef, useState } from 'react';
import type { StudioApiPort, StudioRuntime } from '../../shared/api/index.js';

export function useUsageSharingSettings({ api, runtime }: { api: Pick<StudioApiPort, 'usageSharing'>; runtime: Pick<StudioRuntime, 'abort'> }) {
  const sharing = api.usageSharing;
  const [enabled, setEnabled] = useState<boolean>();
  const saving = useRef(false);
  const [busy, setBusy] = useState(false);
  const [unavailable, setUnavailable] = useState(!sharing);
  const [failed, setFailed] = useState(false);
  const [reading, setReading] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const retry = sharing ? () => { setReading(true); setAttempt(value => value + 1); } : undefined;

  useEffect(() => {
    if (!sharing) return;
    const controller = runtime.abort();
    void sharing.read({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setReading(false);
      setUnavailable(!result.ok);
      if (result.ok) setEnabled(result.value.enabled);
    }, () => { if (!controller.signal.aborted) { setReading(false); setUnavailable(true); } });
    return () => controller.abort();
  }, [sharing, runtime, attempt]);

  async function toggle() {
    if (!sharing || saving.current || enabled === undefined) return;
    saving.current = true;
    setBusy(true);
    setFailed(false);
    try {
      const result = await sharing.write({ enabled: !enabled });
      if (result.ok) setEnabled(result.value.enabled);
      else setFailed(true);
    } catch { setFailed(true); }
    finally { saving.current = false; setBusy(false); }
  }

  return { enabled, busy, reading, unavailable: !sharing || unavailable, failed, toggle, retry };
}
