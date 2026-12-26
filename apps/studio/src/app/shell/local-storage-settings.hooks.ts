import { useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import type { DiagnosticRetentionSettings, Outcome } from '@open-marketing/contracts';
import type { StudioRuntime } from '../../shared/api/index.js';

export function useLocalStorageSettings<T extends { enabled: boolean }, V>({ api, runtime }: {
  api: { read(input: { signal: AbortSignal }): Promise<Outcome<V>>; write(input: T): Promise<Outcome<V>> };
  runtime: StudioRuntime;
}) {
  const [view, setView] = useState<V>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = runtime.abort();
    void api.read({ signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setLoadFailed(!result.ok);
      if (result.ok) setView(result.value);
    }, () => { if (!controller.signal.aborted) setLoadFailed(true); });
    return () => controller.abort();
  }, [api, runtime, attempt]);

  async function save(settings: T) {
    setBusy(true);
    setSaveFailed(false);
    try {
      const result = await api.write(settings);
      if (result.ok) setView(result.value);
      else setSaveFailed(true);
    } catch { setSaveFailed(true); }
    finally { setBusy(false); }
  }

  function refresh() {
    setLoadFailed(false);
    setAttempt(value => value + 1);
  }

  return { view, loadFailed, saveFailed, busy, save, refresh };
}

export function useAgeSettings({ view, save }: { view: DiagnosticRetentionSettings; save(input: DiagnosticRetentionSettings): Promise<void> }) {
  const [enabled, setEnabled] = useState(view.enabled);
  const [days, setDays] = useState(String(view.days));
  return {
    enabled, days,
    changeEnabled: (event: ChangeEvent<HTMLInputElement>) => setEnabled(event.currentTarget.checked),
    changeDays: (event: ChangeEvent<HTMLInputElement>) => setDays(event.currentTarget.value),
    submit: (event: FormEvent<HTMLFormElement>) => { event.preventDefault(); void save({ enabled, days: Number(days) }); },
  };
}
